#![allow(clippy::needless_pass_by_value)]

use tauri::State;

use crate::contracts::AppSettings;
use crate::error::{AppError, ErrorCode};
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
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<(), AppError> {
    let cfg = state.config_service.clone();
    tauri::async_runtime::spawn_blocking(move || cfg.save_settings(&settings))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}
