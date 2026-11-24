#![allow(clippy::needless_pass_by_value)]

use crate::contracts::{GitDiffResult, GitStatusSnapshot};
use crate::error::{AppError, ErrorCode};
use crate::services::git_service;

#[tauri::command]
pub async fn git_status(project_root: String) -> Result<GitStatusSnapshot, AppError> {
    tauri::async_runtime::spawn_blocking(move || git_service::get_status(&project_root))
        .await
        .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_diff_file(
    project_root: String,
    rel_path: String,
) -> Result<GitDiffResult, AppError> {
    tauri::async_runtime::spawn_blocking(move || git_service::diff_file(&project_root, &rel_path))
        .await
        .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_discard_file(project_root: String, rel_path: String) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        git_service::discard_file(&project_root, &rel_path)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}
