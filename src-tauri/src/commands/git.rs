#![allow(clippy::needless_pass_by_value)]

use tauri::{State, Window};

use crate::contracts::{
    GitBranchOverview, GitCommitResult, GitDiffResult, GitDiffScope, GitHunkAction, GitLogEntry,
    GitStashAction, GitStashItem, GitStatusSnapshot, GitSyncAction, GitSyncResult,
    GitWorktreeCreateRequest, GitWorktreeCreateResult, TurnCheckpoint, TurnCheckpointCreateResult,
    TurnCheckpointPreview,
};
use crate::error::{AppError, ErrorCode};
use crate::services::{git_checkpoint, git_ops, git_service};
use crate::AppState;

#[tauri::command]
pub async fn git_status(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
) -> Result<GitStatusSnapshot, AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &project_root)?;
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env_map = env_service.get_or_probe().env_map;
        git_service::get_status_with_env(&project_root, Some(&env_map))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_diff_file(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    rel_path: String,
    scope: Option<GitDiffScope>,
) -> Result<GitDiffResult, AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &project_root)?;
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env_map = env_service.get_or_probe().env_map;
        git_service::diff_file_with_scope_and_env(
            &project_root,
            &rel_path,
            scope.unwrap_or_default(),
            Some(&env_map),
        )
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_discard_file(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    rel_path: String,
) -> Result<(), AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &project_root)?;
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env_map = env_service.get_or_probe().env_map;
        git_service::discard_file_with_env(&project_root, &rel_path, Some(&env_map))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_stage_files(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    rel_paths: Vec<String>,
) -> Result<(), AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &project_root)?;
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env_map = env_service.get_or_probe().env_map;
        git_ops::stage_files_with_env(&project_root, &rel_paths, Some(&env_map))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_unstage_files(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    rel_paths: Vec<String>,
) -> Result<(), AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &project_root)?;
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env_map = env_service.get_or_probe().env_map;
        git_ops::unstage_files_with_env(&project_root, &rel_paths, Some(&env_map))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_apply_hunk(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    rel_path: String,
    patch: String,
    action: GitHunkAction,
) -> Result<(), AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &project_root)?;
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env_map = env_service.get_or_probe().env_map;
        git_ops::apply_hunk_with_env(&project_root, &rel_path, &patch, action, Some(&env_map))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_commit(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    message: String,
    amend: bool,
) -> Result<GitCommitResult, AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &project_root)?;
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env_map = env_service.get_or_probe().env_map;
        git_ops::commit_with_env(&project_root, &message, amend, Some(&env_map))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_sync(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    action: GitSyncAction,
) -> Result<GitSyncResult, AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &project_root)?;
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env_map = env_service.get_or_probe().env_map;
        git_ops::sync_with_env(&project_root, action, Some(&env_map))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_branches(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
) -> Result<GitBranchOverview, AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &project_root)?;
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env_map = env_service.get_or_probe().env_map;
        git_ops::list_branches_and_worktrees_with_env(&project_root, Some(&env_map))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_checkout(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    branch: String,
    create: bool,
) -> Result<(), AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &project_root)?;
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env_map = env_service.get_or_probe().env_map;
        git_ops::checkout_branch_with_env(&project_root, &branch, create, Some(&env_map))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_stash_list(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
) -> Result<Vec<GitStashItem>, AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &project_root)?;
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env_map = env_service.get_or_probe().env_map;
        git_ops::list_stashes_with_env(&project_root, Some(&env_map))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_stash_action(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    action: GitStashAction,
    reference: Option<String>,
    message: Option<String>,
    include_untracked: bool,
) -> Result<String, AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &project_root)?;
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env_map = env_service.get_or_probe().env_map;
        git_ops::stash_action_with_env(
            &project_root,
            action,
            reference.as_deref(),
            message.as_deref(),
            include_untracked,
            Some(&env_map),
        )
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_log(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    limit: Option<u32>,
) -> Result<Vec<GitLogEntry>, AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &project_root)?;
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env_map = env_service.get_or_probe().env_map;
        git_ops::list_log_with_env(&project_root, limit.unwrap_or(25), Some(&env_map))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_commit_diff(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    commit_hash: String,
    rel_path: String,
) -> Result<GitDiffResult, AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &project_root)?;
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env_map = env_service.get_or_probe().env_map;
        git_ops::commit_file_diff_with_env(&project_root, &commit_hash, &rel_path, Some(&env_map))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_checkpoint_create(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    pane_id: String,
) -> Result<TurnCheckpointCreateResult, AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &project_root)?;
    let env_service = state.env_service.clone();
    let history = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env_map = env_service.get_or_probe().env_map;
        git_checkpoint::create_checkpoint(&history, &project_root, &pane_id, Some(&env_map))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_checkpoint_list(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
) -> Result<Vec<TurnCheckpoint>, AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &project_root)?;
    let history = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || history.list_turn_checkpoints(&project_root))
        .await
        .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_checkpoint_preview(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    checkpoint_id: String,
) -> Result<TurnCheckpointPreview, AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &project_root)?;
    let env_service = state.env_service.clone();
    let history = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env_map = env_service.get_or_probe().env_map;
        git_checkpoint::preview_checkpoint_restore(
            &history,
            &project_root,
            &checkpoint_id,
            Some(&env_map),
        )
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_checkpoint_restore(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    checkpoint_id: String,
) -> Result<TurnCheckpointPreview, AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &project_root)?;
    let env_service = state.env_service.clone();
    let history = state.history_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env_map = env_service.get_or_probe().env_map;
        git_checkpoint::restore_checkpoint(&history, &project_root, &checkpoint_id, Some(&env_map))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_worktree_create(
    window: Window,
    state: State<'_, AppState>,
    req: GitWorktreeCreateRequest,
) -> Result<GitWorktreeCreateResult, AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &req.project_root)?;
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env_map = env_service.get_or_probe().env_map;
        git_ops::create_worktree_with_env(&req, Some(&env_map))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}

#[tauri::command]
pub async fn git_worktree_remove(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    worktree_path: String,
    force: Option<bool>,
) -> Result<(), AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &project_root)?;
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let env_map = env_service.get_or_probe().env_map;
        git_ops::remove_worktree_with_env(
            &project_root,
            &worktree_path,
            force.unwrap_or(false),
            Some(&env_map),
        )
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::GitError, err.to_string()))?
}
