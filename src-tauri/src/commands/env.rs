#![allow(clippy::needless_pass_by_value)]

use tauri::State;

use crate::contracts::EnvSummary;
use crate::error::{AppError, ErrorCode};
use crate::AppState;

#[tauri::command]
pub async fn env_get_summary(state: State<'_, AppState>) -> Result<EnvSummary, AppError> {
    let env_service = state.env_service.clone();
    tauri::async_runtime::spawn_blocking(move || env_service.summary())
        .await
        .map_err(|err| AppError::new(ErrorCode::EnvProbeFailed, err.to_string()))
}
