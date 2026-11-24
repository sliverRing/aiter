#![allow(clippy::needless_pass_by_value)]

use std::collections::HashMap;

use tauri::State;

use crate::contracts::{CliPreset, DetectResult};
use crate::error::{AppError, ErrorCode};
use crate::AppState;

#[tauri::command]
pub async fn presets_list(state: State<'_, AppState>) -> Result<Vec<CliPreset>, AppError> {
    let cfg = state.config_service.clone();
    tauri::async_runtime::spawn_blocking(move || cfg.list_presets())
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn presets_save(
    state: State<'_, AppState>,
    presets: Vec<CliPreset>,
) -> Result<(), AppError> {
    let cfg = state.config_service.clone();
    tauri::async_runtime::spawn_blocking(move || cfg.save_presets(&presets))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn presets_detect(
    state: State<'_, AppState>,
    force_refresh: bool,
) -> Result<HashMap<String, DetectResult>, AppError> {
    let cfg = state.config_service.clone();
    let env = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || cfg.detect_presets(&env, force_refresh))
        .await
        .map_err(|err| AppError::new(ErrorCode::EnvProbeFailed, err.to_string()))?
}
