use std::time::Duration;

use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

use crate::contracts::LocalePreference;
use crate::error::{AppError, ErrorCode};
use crate::services::platform::menu::{menu_strings, resolve_native_locale};
use crate::services::platform::quick_terminal::{
    ensure_or_show_main_window, ensure_or_show_main_window_for_open, open_scratch_window,
    toggle_quick_terminal_from_tray, QUICK_TERMINAL_LABEL,
};
use crate::AppState;

pub const TRAY_ID: &str = "aiter-tray";

const TRAY_ICON_PNG: &[u8] = include_bytes!("../../../icons/tray-template.png");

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
        if let Some(existing) = app.tray_by_id(TRAY_ID) {
            existing
                .set_visible(false)
                .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
        }
        return Ok(());
    }

    let menu = build_tray_menu(app, locale)?;

    if let Some(existing) = app.tray_by_id(TRAY_ID) {
        existing
            .set_menu(Some(menu))
            .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
        existing
            .set_visible(true)
            .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
        return Ok(());
    }

    let icon = Image::from_bytes(TRAY_ICON_PNG)
        .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;

    let builder = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .icon_as_template(cfg!(target_os = "macos"))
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
    Ok(())
}

pub fn handle_tray_menu_action(app: &AppHandle, id: &str) {
    match id {
        "tray.quick-terminal" => {
            let _ = toggle_quick_terminal_from_tray(app);
        }
        "tray.new-scratch" => {
            let _ = open_scratch_window(app, None);
        }
        "tray.new-db-workbench" => {
            let _ = crate::services::platform::quick_terminal::open_db_workbench_window(app);
        }
        "tray.new-ssh-workbench" => {
            let _ = crate::services::platform::quick_terminal::open_ssh_workbench_window(app, None);
        }
        "tray.open-project" => {
            let _ = ensure_or_show_main_window_for_open(app, "auto");
        }
        "tray.show-main" => {
            let _ = ensure_or_show_main_window(app);
        }
        "tray.quit" => {
            crate::quit_application(app);
        }
        _ => {}
    }
}
