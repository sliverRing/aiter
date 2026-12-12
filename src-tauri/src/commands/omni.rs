use tauri::State;

use crate::contracts::{
    OmniDialogueReplyRequest, OmniLspQueryReplyRequest, OmniReviewReplyRequest,
    OmniWindowMirrorSyncRequest, OmniWorkspaceSnapshot,
};
use crate::error::{AppError, ErrorCode};
use crate::AppState;

#[tauri::command]
pub async fn omni_mirror_sync(
    window: tauri::Window,
    state: State<'_, AppState>,
    req: OmniWindowMirrorSyncRequest,
) -> Result<(), AppError> {
    if req.window_label != window.label() {
        return Err(AppError::new(
            ErrorCode::PathOutOfBounds,
            format!(
                "Mirror sync window '{}' does not match caller '{}'",
                req.window_label,
                window.label()
            ),
        ));
    }
    for removed_pane_id in state.omni_mirror.sync_window(req) {
        state.omni_bus.remove_pane(&removed_pane_id);
        state.omni_pane_tokens.revoke_pane(&removed_pane_id);
    }
    Ok(())
}

#[tauri::command]
pub async fn omni_reject_spawn(
    window: tauri::Window,
    state: State<'_, AppState>,
    pane_id: String,
) -> Result<(), AppError> {
    if state.omni_mirror.find_pane_owner(&pane_id).is_some() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Pane already exists",
        ));
    }
    state
        .omni_mirror
        .unregister_ai_spawned_pane(window.label(), &pane_id);
    Ok(())
}

#[tauri::command]
pub async fn omni_workspace_snapshot(
    state: State<'_, AppState>,
    window_label: Option<String>,
    include_all_windows: Option<bool>,
) -> Result<OmniWorkspaceSnapshot, AppError> {
    Ok(state.omni_mirror.build_workspace_snapshot(
        state.pty_manager.as_ref(),
        Some(state.ssh_service.as_ref()),
        window_label.as_deref(),
        include_all_windows.unwrap_or(true),
    ))
}

#[tauri::command]
pub async fn omni_dialogue_reply(
    window: tauri::Window,
    state: State<'_, AppState>,
    reply: OmniDialogueReplyRequest,
) -> Result<(), AppError> {
    state
        .omni_dialogue
        .resolve_ask_from_window(window.label(), reply)
}

#[tauri::command]
pub async fn omni_review_reply(
    window: tauri::Window,
    state: State<'_, AppState>,
    reply: OmniReviewReplyRequest,
) -> Result<(), AppError> {
    state
        .omni_dialogue
        .resolve_review_from_window(window.label(), reply)
}

#[tauri::command]
pub async fn omni_lsp_reply(
    window: tauri::Window,
    state: State<'_, AppState>,
    reply: OmniLspQueryReplyRequest,
) -> Result<(), AppError> {
    state
        .omni_dialogue
        .resolve_lsp_query_from_window(window.label(), reply)
}
