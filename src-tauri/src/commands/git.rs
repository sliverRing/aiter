#![allow(clippy::needless_pass_by_value)]

use tauri::State;

use crate::contracts::{
    GitBranchOverview, GitCommitResult, GitDiffResult, GitDiffScope, GitHunkAction, GitLogEntry,
    GitStashAction, GitStashItem, GitStatusSnapshot, GitSyncAction, GitSyncResult,
};
use crate::error::{AppError, ErrorCode};
use crate::services::{git_ops, git_service};
use crate::AppState;

fn path_from_state(state: &AppState) -> Option<String> {
    state
        .env_service
        .get_or_probe()
        .env_map
        .get("PATH")
        .cloned()
}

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
    scope: Option<GitDiffScope>,
) -> Result<GitDiffResult, AppError> {
    let path_env = path_from_state(&state);
    tauri::async_runtime::spawn_blocking(move || {
        git_service::diff_file_with_scope(
            &project_root,
            &rel_path,
            scope.unwrap_or_default(),
            path_env.as_deref(),
        )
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
    let path_env = path_from_state(&state);
    tauri::async_runtime::spawn_blocking(move || {
        git_service::discard_file_with_path(&project_root, &rel_path, path_env.as_deref())
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_stage_files(
    state: State<'_, AppState>,
    project_root: String,
    rel_paths: Vec<String>,
) -> Result<(), AppError> {
    let path_env = path_from_state(&state);
    tauri::async_runtime::spawn_blocking(move || {
        git_ops::stage_files_with_path(&project_root, &rel_paths, path_env.as_deref())
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_unstage_files(
    state: State<'_, AppState>,
    project_root: String,
    rel_paths: Vec<String>,
) -> Result<(), AppError> {
    let path_env = path_from_state(&state);
    tauri::async_runtime::spawn_blocking(move || {
        git_ops::unstage_files_with_path(&project_root, &rel_paths, path_env.as_deref())
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_apply_hunk(
    state: State<'_, AppState>,
    project_root: String,
    rel_path: String,
    patch: String,
    action: GitHunkAction,
) -> Result<(), AppError> {
    let path_env = path_from_state(&state);
    tauri::async_runtime::spawn_blocking(move || {
        git_ops::apply_hunk_with_path(
            &project_root,
            &rel_path,
            &patch,
            action,
            path_env.as_deref(),
        )
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_commit(
    state: State<'_, AppState>,
    project_root: String,
    message: String,
    amend: bool,
) -> Result<GitCommitResult, AppError> {
    let path_env = path_from_state(&state);
    tauri::async_runtime::spawn_blocking(move || {
        git_ops::commit_with_path(&project_root, &message, amend, path_env.as_deref())
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_sync(
    state: State<'_, AppState>,
    project_root: String,
    action: GitSyncAction,
) -> Result<GitSyncResult, AppError> {
    let path_env = path_from_state(&state);
    tauri::async_runtime::spawn_blocking(move || {
        git_ops::sync_with_path(&project_root, action, path_env.as_deref())
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_branches(
    state: State<'_, AppState>,
    project_root: String,
) -> Result<GitBranchOverview, AppError> {
    let path_env = path_from_state(&state);
    tauri::async_runtime::spawn_blocking(move || {
        git_ops::list_branches_and_worktrees_with_path(&project_root, path_env.as_deref())
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_checkout(
    state: State<'_, AppState>,
    project_root: String,
    branch: String,
    create: bool,
) -> Result<(), AppError> {
    let path_env = path_from_state(&state);
    tauri::async_runtime::spawn_blocking(move || {
        git_ops::checkout_branch_with_path(&project_root, &branch, create, path_env.as_deref())
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_stash_list(
    state: State<'_, AppState>,
    project_root: String,
) -> Result<Vec<GitStashItem>, AppError> {
    let path_env = path_from_state(&state);
    tauri::async_runtime::spawn_blocking(move || {
        git_ops::list_stashes_with_path(&project_root, path_env.as_deref())
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_stash_action(
    state: State<'_, AppState>,
    project_root: String,
    action: GitStashAction,
    reference: Option<String>,
    message: Option<String>,
    include_untracked: bool,
) -> Result<String, AppError> {
    let path_env = path_from_state(&state);
    tauri::async_runtime::spawn_blocking(move || {
        git_ops::stash_action_with_path(
            &project_root,
            action,
            reference.as_deref(),
            message.as_deref(),
            include_untracked,
            path_env.as_deref(),
        )
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_log(
    state: State<'_, AppState>,
    project_root: String,
    limit: Option<u32>,
) -> Result<Vec<GitLogEntry>, AppError> {
    let path_env = path_from_state(&state);
    tauri::async_runtime::spawn_blocking(move || {
        git_ops::list_log_with_path(&project_root, limit.unwrap_or(25), path_env.as_deref())
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_commit_diff(
    state: State<'_, AppState>,
    project_root: String,
    commit_hash: String,
    rel_path: String,
) -> Result<GitDiffResult, AppError> {
    let path_env = path_from_state(&state);
    tauri::async_runtime::spawn_blocking(move || {
        git_ops::commit_file_diff_with_path(
            &project_root,
            &commit_hash,
            &rel_path,
            path_env.as_deref(),
        )
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}
