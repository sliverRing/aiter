#![allow(clippy::needless_pass_by_value)]

use tauri::State;

use crate::contracts::{GitDiffResult, GitStatusSnapshot};
use crate::error::{AppError, ErrorCode};
use crate::services::git_service;
use crate::AppState;

#[tauri::command]
pub async fn git_status(
    state: State<'_, AppState>,
    project_root: String,
) -> Result<GitStatusSnapshot, AppError> {
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path_env = env_service.get_or_probe().env_map.get("PATH").cloned();
        git_service::get_status_with_path(&project_root, path_env.as_deref())
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_diff_file(
    state: State<'_, AppState>,
    project_root: String,
    rel_path: String,
) -> Result<GitDiffResult, AppError> {
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path_env = env_service.get_or_probe().env_map.get("PATH").cloned();
        git_service::diff_file_with_path(&project_root, &rel_path, path_env.as_deref())
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_discard_file(
    state: State<'_, AppState>,
    project_root: String,
    rel_path: String,
) -> Result<(), AppError> {
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path_env = env_service.get_or_probe().env_map.get("PATH").cloned();
        git_service::discard_file_with_path(&project_root, &rel_path, path_env.as_deref())
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}
