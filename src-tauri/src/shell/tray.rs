use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

use crate::contracts::LocalePreference;
use crate::error::{AppError, ErrorCode};
use crate::shell::menu::{menu_strings, resolve_native_locale};
use crate::shell::quick_terminal::{
    dispatch_window_event, ensure_or_show_main_window, ensure_or_show_main_window_for_open,
    open_db_workbench_window, open_scratch_window, open_ssh_workbench_window,
    toggle_quick_terminal_from_tray, QUICK_TERMINAL_LABEL,
};
use crate::AppState;

pub const TRAY_ID: &str = "aiter-tray";

static TRAY_ACTIVE: AtomicBool = AtomicBool::new(false);

#[must_use]
pub fn is_tray_active() -> bool {
    TRAY_ACTIVE.load(Ordering::Acquire)
}

const TRAY_ICON_PNG: &[u8] = include_bytes!("../../icons/tray-template.png");

#[cfg(target_os = "windows")]
fn is_windows_light_taskbar() -> bool {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    hkcu.open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")
        .and_then(|k| k.get_value::<u32, _>("SystemUsesLightTheme"))
        .unwrap_or(0)
        != 0
}

fn load_tray_icon() -> Result<Image<'static>, AppError> {
    let img = Image::from_bytes(TRAY_ICON_PNG)
        .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
    #[cfg(target_os = "windows")]
    let rgba = {
        let mut buf = img.rgba().to_vec();
        if !is_windows_light_taskbar() {
            for px in buf.as_chunks_mut::<4>().0 {
                if px[3] > 0 {
                    px[0] = 245;
                    px[1] = 245;
                    px[2] = 247;
                }
            }
        }
        buf
    };
    #[cfg(not(target_os = "windows"))]
    let rgba = img.rgba().to_vec();
    Ok(Image::new_owned(rgba, img.width(), img.height()))
}

fn build_tray_menu(
    app: &AppHandle,
    locale: LocalePreference,
) -> Result<Menu<tauri::Wry>, AppError> {
    let s = menu_strings(resolve_native_locale(locale));

    let quick_item = MenuItem::with_id(
        app,
        "tray.quick-terminal",
        s.tray_quick_terminal,
        true,
        None::<&str>,
    )
    .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
    let scratch_item = MenuItem::with_id(
        app,
        "tray.new-scratch",
        s.tray_new_scratch,
        true,
        None::<&str>,
    )
    .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
    let db_item = MenuItem::with_id(
        app,
        "tray.new-db-workbench",
        s.new_db_workbench,
        true,
        None::<&str>,
    )
    .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
    let ssh_item = MenuItem::with_id(
        app,
        "tray.new-ssh-workbench",
        s.new_ssh_workbench,
        true,
        None::<&str>,
    )
    .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
    let open_item = MenuItem::with_id(
        app,
        "tray.open-project",
        s.tray_open_project,
        true,
        None::<&str>,
    )
    .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
    let show_item = MenuItem::with_id(app, "tray.show-main", s.tray_show_main, true, None::<&str>)
        .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
    let quit_item = MenuItem::with_id(app, "tray.quit", s.tray_quit, true, None::<&str>)
        .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
    let sep_top = PredefinedMenuItem::separator(app)
        .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
    let sep_bottom = PredefinedMenuItem::separator(app)
        .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;

    Menu::with_items(
        app,
        &[
            &quick_item,
            &scratch_item,
            &db_item,
            &ssh_item,
            &open_item,
            &sep_top,
            &show_item,
            &sep_bottom,
            &quit_item,
        ],
    )
    .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))
}

pub fn sync_tray(app: &AppHandle, enabled: bool, locale: LocalePreference) -> Result<(), AppError> {
    if !enabled {
        TRAY_ACTIVE.store(false, Ordering::Release);
        if let Some(existing) = app.tray_by_id(TRAY_ID) {
            existing
                .set_visible(false)
                .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
        }
        return Ok(());
    }

    let menu = build_tray_menu(app, locale)?;

    if let Some(existing) = app.tray_by_id(TRAY_ID) {
        #[cfg(target_os = "windows")]
        let _ = existing.set_icon(load_tray_icon().ok());
        existing
            .set_menu(Some(menu))
            .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
        existing
            .set_visible(true)
            .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
        TRAY_ACTIVE.store(true, Ordering::Release);
        return Ok(());
    }

    let icon = load_tray_icon()?;

    let builder = if cfg!(target_os = "macos") {
        TrayIconBuilder::with_id(TRAY_ID).icon_templated(icon)
    } else {
        TrayIconBuilder::with_id(TRAY_ID).icon(icon)
    }
    .tooltip("Aiter")
    .menu(&menu)
    .show_menu_on_left_click(true)
    .on_tray_icon_event(|tray, event| {
        if let TrayIconEvent::Click {
            button_state: MouseButtonState::Down,
            ..
        } = event
        {
            let app = tray.app_handle();
            let platform = &app.state::<AppState>().platform;
            let qt_visible = app
                .get_webview_window(QUICK_TERMINAL_LABEL)
                .and_then(|win| win.is_visible().ok())
                .unwrap_or(false);
            let recently_hidden = platform.was_blur_hidden_within(Duration::from_millis(450));
            platform.set_tray_opened_while_qt_visible(qt_visible || recently_hidden);
        }
    })
    .on_menu_event(|app, event| {
        handle_tray_menu_action(app, event.id().as_ref());
    });

    builder
        .build(app)
        .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
    TRAY_ACTIVE.store(true, Ordering::Release);
    Ok(())
}

#[must_use]
pub fn capture_window_geometry(
    win: &tauri::WebviewWindow,
) -> (Option<i32>, Option<i32>, Option<u32>, Option<u32>, bool) {
    let maximized = win.is_maximized().unwrap_or(false);
    if win.is_minimized().unwrap_or(false) {
        return (None, None, None, None, maximized);
    }
    let scale = win.scale_factor().unwrap_or(1.0);
    let pos = win
        .outer_position()
        .ok()
        .map(|p| p.to_logical::<i32>(scale))
        .filter(|p| (-10_000..=20_000).contains(&p.x) && (-10_000..=20_000).contains(&p.y));
    let size = win
        .inner_size()
        .ok()
        .map(|s| s.to_logical::<u32>(scale))
        .filter(|s| s.width >= 520 && s.height >= 360);
    (
        pos.map(|p| p.x),
        pos.map(|p| p.y),
        size.map(|s| s.width),
        size.map(|s| s.height),
        maximized,
    )
}

#[must_use]
pub fn should_prevent_exit_to_tray(app: &AppHandle, exit_code: Option<i32>) -> bool {
    if cfg!(target_os = "macos") || exit_code.is_some() || !is_tray_active() {
        return false;
    }
    !app.state::<AppState>().app_quitting.load(Ordering::SeqCst)
}

pub fn handle_tray_menu_action(app: &AppHandle, id: &str) {
    match id {
        "tray.quick-terminal" => {
            dispatch_window_event(app, toggle_quick_terminal_from_tray);
        }
        "tray.new-scratch" => {
            dispatch_window_event(app, |app| open_scratch_window(app, None));
        }
        "tray.new-db-workbench" => {
            dispatch_window_event(app, open_db_workbench_window);
        }
        "tray.new-ssh-workbench" => {
            dispatch_window_event(app, |app| open_ssh_workbench_window(app, None));
        }
        "tray.open-project" => {
            dispatch_window_event(app, |app| ensure_or_show_main_window_for_open(app, "auto"));
        }
        "tray.show-main" => {
            dispatch_window_event(app, ensure_or_show_main_window);
        }
        "tray.quit" => {
            crate::quit_application(app);
        }
        _ => {}
    }
}
