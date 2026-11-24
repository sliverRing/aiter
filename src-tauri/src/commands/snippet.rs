#![allow(clippy::needless_pass_by_value)]

use tauri::State;

use crate::contracts::PromptSnippet;
use crate::error::{AppError, ErrorCode};
use crate::AppState;

#[tauri::command]
pub async fn snippets_list(state: State<'_, AppState>) -> Result<Vec<PromptSnippet>, AppError> {
    let cfg = state.config_service.clone();
    tauri::async_runtime::spawn_blocking(move || cfg.list_snippets())
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn snippets_save(
    state: State<'_, AppState>,
    snippets: Vec<PromptSnippet>,
) -> Result<(), AppError> {
    let cfg = state.config_service.clone();
    tauri::async_runtime::spawn_blocking(move || cfg.save_snippets(&snippets))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}
