#![allow(clippy::needless_pass_by_value)]

use std::path::PathBuf;

use tauri::State;

use crate::contracts::{EnvSummary, PathRegisterPlan, PathRegisterResult};
use crate::error::{AppError, ErrorCode};
use crate::services::path_register::{apply_path_register, plan_path_register, undo_path_register};
use crate::AppState;

fn resolve_home_dir(
    env_map: &std::collections::HashMap<String, String>,
) -> Result<PathBuf, AppError> {
    env_map
        .get("HOME")
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(PathBuf::from))
        .ok_or_else(|| AppError::new(ErrorCode::InvalidInput, "HOME directory is not set"))
}

#[tauri::command]
pub async fn env_get_summary(state: State<'_, AppState>) -> Result<EnvSummary, AppError> {
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || env_service.summary())
        .await
        .map_err(|err| AppError::new(ErrorCode::EnvProbeFailed, err.to_string()))
}

#[tauri::command]
pub async fn env_plan_path_register(
    state: State<'_, AppState>,
    target_dir: String,
) -> Result<PathRegisterPlan, AppError> {
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let resolved = env_service.get_or_probe();
        let home = resolve_home_dir(&resolved.env_map)?;
        plan_path_register(&target_dir, &resolved.shell, &home)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn env_apply_path_register(
    state: State<'_, AppState>,
    target_dir: String,
) -> Result<PathRegisterResult, AppError> {
    let env_service = state.env_service.clone();
    let cfg = state.config_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let resolved = env_service.get_or_probe();
        let home = resolve_home_dir(&resolved.env_map)?;
        let res = apply_path_register(&target_dir, &resolved.shell, &home)?;
        let _ = env_service.refresh();
        cfg.clear_detect_cache();
        Ok(res)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn env_undo_path_register(
    state: State<'_, AppState>,
) -> Result<PathRegisterResult, AppError> {
    let env_service = state.env_service.clone();
    let cfg = state.config_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let resolved = env_service.get_or_probe();
        let home = resolve_home_dir(&resolved.env_map)?;
        let res = undo_path_register(&resolved.shell, &home)?;
        let _ = env_service.refresh();
        cfg.clear_detect_cache();
        Ok(res)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}
