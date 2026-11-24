#![allow(clippy::needless_pass_by_value)]

use crate::contracts::{DirEntryNode, FileReadResult, FsEntryKind, FuzzyFileMatch};
use crate::error::{AppError, ErrorCode};
use crate::services::fs_service;

#[tauri::command]
pub async fn fs_read_dir(
    project_root: String,
    rel_dir: String,
    show_ignored: bool,
) -> Result<Vec<DirEntryNode>, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        fs_service::read_dir(&project_root, &rel_dir, show_ignored)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_fuzzy_search(
    project_root: String,
    query: String,
    limit: u32,
) -> Result<Vec<FuzzyFileMatch>, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        fs_service::fuzzy_search(&project_root, &query, limit)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_create_entry(
    project_root: String,
    rel_path: String,
    kind: FsEntryKind,
) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        fs_service::create_entry(&project_root, &rel_path, kind)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_rename_entry(
    project_root: String,
    old_rel_path: String,
    new_rel_path: String,
) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        fs_service::rename_entry(&project_root, &old_rel_path, &new_rel_path)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_trash_entry(project_root: String, rel_path: String) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || fs_service::trash_entry(&project_root, &rel_path))
        .await
        .map_err(|err| AppError::new(ErrorCode::TrashFailed, err.to_string()))?
}

#[tauri::command]
pub async fn fs_reveal_in_os(project_root: String, rel_path: String) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        let (_, target) = fs_service::resolve_safe_path(&project_root, &rel_path, true)?;
        tauri_plugin_opener::reveal_item_in_dir(&target)
            .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_read_file(
    project_root: String,
    rel_path: String,
) -> Result<FileReadResult, AppError> {
    tauri::async_runtime::spawn_blocking(move || fs_service::read_file(&project_root, &rel_path))
        .await
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_write_file(
    project_root: String,
    rel_path: String,
    content: String,
) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        fs_service::write_file(&project_root, &rel_path, &content)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}
