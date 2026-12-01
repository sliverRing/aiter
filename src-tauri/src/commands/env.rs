#![allow(clippy::needless_pass_by_value)]

#[cfg(not(windows))]
use std::path::PathBuf;

use tauri::State;

use crate::contracts::{EnvSummary, PathRegisterPlan, PathRegisterResult};
use crate::error::{AppError, ErrorCode};
#[cfg(windows)]
use crate::services::path_register::{apply_path_register, plan_path_register, undo_path_register};
#[cfg(not(windows))]
use crate::services::path_register::{
    apply_path_register_with_zdotdir, plan_path_register_with_zdotdir,
    registered_dirs_with_zdotdir, resolve_user_zdotdir, undo_path_register_with_zdotdir,
};
use crate::AppState;

#[cfg(not(windows))]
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
    #[cfg(not(windows))]
    let env_service = state.env_service.clone();
    #[cfg(windows)]
    let _ = state;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        return plan_path_register(&target_dir);
        #[cfg(not(windows))]
        {
            let resolved = env_service.get_or_probe();
            let home = resolve_home_dir(&resolved.env_map)?;
            let zdotdir = resolve_user_zdotdir(&resolved.env_map);
            plan_path_register_with_zdotdir(&target_dir, &resolved.shell, &home, zdotdir.as_deref())
        }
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
        #[cfg(windows)]
        let res = apply_path_register(&target_dir)?;
        #[cfg(not(windows))]
        let res = {
            let resolved = env_service.get_or_probe();
            let home = resolve_home_dir(&resolved.env_map)?;
            let zdotdir = resolve_user_zdotdir(&resolved.env_map);
            apply_path_register_with_zdotdir(
                &target_dir,
                &resolved.shell,
                &home,
                zdotdir.as_deref(),
            )?
        };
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
    target_dir: String,
) -> Result<PathRegisterResult, AppError> {
    let env_service = state.env_service.clone();
    let cfg = state.config_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        let res = undo_path_register(&target_dir)?;
        #[cfg(not(windows))]
        let res = {
            let resolved = env_service.get_or_probe();
            let home = resolve_home_dir(&resolved.env_map)?;
            let zdotdir = resolve_user_zdotdir(&resolved.env_map);
            undo_path_register_with_zdotdir(
                &target_dir,
                &resolved.shell,
                &home,
                zdotdir.as_deref(),
            )?
        };
        let _ = env_service.refresh();
        cfg.clear_detect_cache();
        Ok(res)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn env_list_path_registrations(
    state: State<'_, AppState>,
) -> Result<Vec<String>, AppError> {
    #[cfg(windows)]
    let _ = state;
    #[cfg(not(windows))]
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        {
            crate::services::path_register::registered_dirs()
        }
        #[cfg(not(windows))]
        {
            let resolved = env_service.get_or_probe();
            let zdotdir = resolve_user_zdotdir(&resolved.env_map);
            registered_dirs_with_zdotdir(
                &resolved.shell,
                &resolve_home_dir(&resolved.env_map)?,
                zdotdir.as_deref(),
            )
        }
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}
