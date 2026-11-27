#![allow(clippy::needless_pass_by_value)]

use std::sync::Arc;

use tauri::{AppHandle, Emitter, State, Window};

use crate::contracts::{LspDetectItem, LspServerId, LspStartResult};
use crate::error::AppError;
use crate::services::lsp_manager::LspEventSink;
use crate::AppState;

#[tauri::command]
pub async fn lsp_detect(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
) -> Result<Vec<LspDetectItem>, AppError> {
    state
        .window_registry
        .authorize_project_root(window.label(), &project_root)?;
    let env_service = state.env_service.clone();
    let cfg_service = state.config_service.clone();
    let lsp = Arc::clone(&state.lsp_manager);
    tauri::async_runtime::spawn_blocking(move || {
        let resolved_env = env_service.get_or_probe();
        let trusted = cfg_service.is_local_binaries_trusted(&project_root);
        lsp.detect(&project_root, &resolved_env, trusted)
    })
    .await
    .map_err(|err| AppError::new(crate::error::ErrorCode::LspError, err.to_string()))?
}

#[tauri::command]
pub async fn lsp_start(
    app: AppHandle,
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    server_id: LspServerId,
) -> Result<LspStartResult, AppError> {
    let window_label = window.label().to_string();
    state
        .window_registry
        .authorize_project_root(&window_label, &project_root)?;
    let env_service = state.env_service.clone();
    let cfg_service = state.config_service.clone();
    let lsp = Arc::clone(&state.lsp_manager);
    let sink: LspEventSink = Arc::new(move |evt, labels| {
        for lbl in labels {
            let _ = app.emit_to(&lbl, "lsp-rpc-recv", &evt);
        }
    });
    tauri::async_runtime::spawn_blocking(move || {
        let resolved_env = env_service.get_or_probe();
        let trusted = cfg_service.is_local_binaries_trusted(&project_root);
        lsp.start(
            &project_root,
            server_id,
            &window_label,
            &resolved_env,
            trusted,
            sink,
        )
    })
    .await
    .map_err(|err| AppError::new(crate::error::ErrorCode::LspError, err.to_string()))?
}

#[tauri::command]
pub async fn lsp_rpc_send(
    state: State<'_, AppState>,
    session_id: String,
    message: String,
) -> Result<(), AppError> {
    let lsp = Arc::clone(&state.lsp_manager);
    tauri::async_runtime::spawn_blocking(move || lsp.send_rpc(&session_id, &message))
        .await
        .map_err(|err| AppError::new(crate::error::ErrorCode::LspError, err.to_string()))?
}

#[tauri::command]
pub async fn lsp_stop(state: State<'_, AppState>, session_id: String) -> Result<(), AppError> {
    let lsp = Arc::clone(&state.lsp_manager);
    tauri::async_runtime::spawn_blocking(move || lsp.stop(&session_id))
        .await
        .map_err(|err| AppError::new(crate::error::ErrorCode::LspError, err.to_string()))?
}
