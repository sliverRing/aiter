#![allow(clippy::needless_pass_by_value)]

use std::collections::HashMap;

use tauri::State;

use crate::contracts::{CliPreset, DetectResult, PresetInstallRecipes};
use crate::error::{AppError, ErrorCode};
use crate::services::install_recipes::build_install_recipes;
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

#[tauri::command]
pub async fn presets_install_recipes(
    state: State<'_, AppState>,
) -> Result<Vec<PresetInstallRecipes>, AppError> {
    let env = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let resolved = env.get_or_probe();
        let expanded_path = resolved.env_map.get("PATH").map_or("", String::as_str);
        build_install_recipes(expanded_path)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::EnvProbeFailed, err.to_string()))
}

#[tauri::command]
pub async fn presets_reset_builtins(
    state: State<'_, AppState>,
) -> Result<Vec<CliPreset>, AppError> {
    let cfg = state.config_service.clone();
    tauri::async_runtime::spawn_blocking(move || cfg.reset_builtin_presets())
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}
