use std::time::Duration;

use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

use crate::error::{AppError, ErrorCode};
use crate::services::platform::quick_terminal::{
    ensure_or_show_main_window, ensure_or_show_main_window_for_open, open_scratch_window,
    toggle_quick_terminal_from_tray, QUICK_TERMINAL_LABEL,
};
use crate::AppState;

pub const TRAY_ID: &str = "aiter-tray";

const TRAY_ICON_PNG: &[u8] = include_bytes!("../../../icons/tray-template.png");

pub fn sync_tray(app: &AppHandle, enabled: bool) -> Result<(), AppError> {
    if !enabled {
        if let Some(existing) = app.tray_by_id(TRAY_ID) {
            existing
                .set_visible(false)
                .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
        }
        return Ok(());
    }

    if let Some(existing) = app.tray_by_id(TRAY_ID) {
        existing
            .set_visible(true)
            .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
        return Ok(());
    }

    let icon = Image::from_bytes(TRAY_ICON_PNG)
        .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;

    let quick_item = MenuItem::with_id(
        app,
        "tray.quick-terminal",
        "Toggle Quick Terminal",
        true,
        None::<&str>,
    )
    .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
    let scratch_item = MenuItem::with_id(
        app,
        "tray.new-scratch",
        "New General Terminal (~)",
        true,
        None::<&str>,
    )
    .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
    let open_item = MenuItem::with_id(
        app,
        "tray.open-project",
        "Open Project...",
        true,
        None::<&str>,
    )
    .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
    let show_item = MenuItem::with_id(
        app,
        "tray.show-main",
        "Show Aiter Window",
        true,
        None::<&str>,
    )
    .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
    let quit_item = MenuItem::with_id(app, "tray.quit", "Quit Aiter", true, None::<&str>)
        .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
    let sep_top = PredefinedMenuItem::separator(app)
        .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
    let sep_bottom = PredefinedMenuItem::separator(app)
        .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;

    let menu = Menu::with_items(
        app,
        &[
            &quick_item,
            &scratch_item,
            &open_item,
            &sep_top,
            &show_item,
            &sep_bottom,
            &quit_item,
        ],
    )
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
        "tray.open-project" => {
            let _ = ensure_or_show_main_window_for_open(app, "auto");
        }
        "tray.show-main" => {
            let _ = ensure_or_show_main_window(app);
        }
        "tray.quit" => {
            app.exit(0);
        }
        _ => {}
    }
}
