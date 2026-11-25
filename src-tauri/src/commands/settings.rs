#![allow(clippy::needless_pass_by_value)]

use tauri::{AppHandle, Emitter, State};

use crate::contracts::AppSettings;
use crate::error::{AppError, ErrorCode};
use crate::services::platform;
use crate::AppState;

#[tauri::command]
pub async fn settings_get(state: State<'_, AppState>) -> Result<AppSettings, AppError> {
    let cfg = state.config_service.clone();
    tauri::async_runtime::spawn_blocking(move || cfg.get_settings())
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn settings_save(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<(), AppError> {
    let cfg = state.config_service.clone();
    let to_save = settings.clone();
    tauri::async_runtime::spawn_blocking(move || cfg.save_settings(&to_save))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))??;

    let normalized = {
        let cfg_reload = state.config_service.clone();
        tauri::async_runtime::spawn_blocking(move || cfg_reload.get_settings())
            .await
            .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))??
    };

    state.platform.apply_settings_cache(&normalized);
    state
        .lsp_manager
        .set_idle_timeout_secs(normalized.lsp_idle_timeout_secs);
    let _ = platform::menu::sync_app_menu(&app, normalized.locale);
    let tray_res = platform::tray::sync_tray(&app, normalized.tray_enabled, normalized.locale);
    let hotkey_res = platform::hotkey::sync_quick_terminal_hotkey(
        &app,
        normalized.quick_terminal_enabled,
        &normalized.quick_terminal_hotkey,
    );
    if !normalized.quick_terminal_enabled {
        platform::quick_terminal::destroy_quick_terminal(&app);
    }
    let _ = app.emit("settings-changed", &normalized);
    tray_res?;
    hotkey_res
}
