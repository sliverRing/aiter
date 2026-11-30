use std::sync::Arc;

use tauri::State;

use crate::contracts::{
    PairingSessionView, PeerBeamSendRequest, PeerCapabilityScope, PeerGrantUpdateRequest,
    PeerKvmStatus, PeerLinkStatusSnapshot,
};
use crate::error::{AppError, ErrorCode};
use crate::AppState;

#[tauri::command]
pub async fn peer_link_get_status(
    state: State<'_, AppState>,
) -> Result<PeerLinkStatusSnapshot, AppError> {
    Ok(state.peer_link.snapshot())
}

#[tauri::command]
pub async fn peer_link_set_enabled(
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<PeerLinkStatusSnapshot, AppError> {
    state.peer_link.set_enabled(enabled).await
}

#[tauri::command]
pub async fn peer_link_open_pin(
    state: State<'_, AppState>,
) -> Result<PairingSessionView, AppError> {
    state.peer_link.open_pairing_pin().await
}

#[tauri::command]
pub async fn peer_link_connect_and_pair(
    state: State<'_, AppState>,
    target: String,
    pin: String,
    scope: PeerCapabilityScope,
) -> Result<PeerLinkStatusSnapshot, AppError> {
    state.peer_link.connect_and_pair(target, pin, scope).await
}

#[tauri::command]
pub async fn peer_link_respond_pairing(
    state: State<'_, AppState>,
    approve: bool,
    scope: PeerCapabilityScope,
) -> Result<PeerLinkStatusSnapshot, AppError> {
    Ok(state.peer_link.respond_inbound_pairing(approve, scope))
}

#[tauri::command]
pub async fn peer_link_update_grant(
    state: State<'_, AppState>,
    request: PeerGrantUpdateRequest,
) -> Result<PeerLinkStatusSnapshot, AppError> {
    state.peer_link.update_grant(&request)
}

#[tauri::command]
pub async fn peer_link_revoke_peer(
    state: State<'_, AppState>,
    node_id: String,
) -> Result<PeerLinkStatusSnapshot, AppError> {
    state.peer_link.revoke_peer(&node_id)
}

#[tauri::command]
pub async fn peer_link_send_beam(
    state: State<'_, AppState>,
    request: PeerBeamSendRequest,
) -> Result<PeerLinkStatusSnapshot, AppError> {
    state.peer_link.send_beam(request).await
}

#[tauri::command]
pub async fn peer_link_respond_beam(
    state: State<'_, AppState>,
    beam_id: String,
    accept: bool,
) -> Result<PeerLinkStatusSnapshot, AppError> {
    state.peer_link.respond_beam(&beam_id, accept)
}

#[tauri::command]
pub async fn peer_link_set_kvm_enabled(
    state: State<'_, AppState>,
    enabled: bool,
    prompt_accessibility: bool,
) -> Result<PeerKvmStatus, AppError> {
    let svc = Arc::clone(&state.peer_link);
    tauri::async_runtime::spawn_blocking(move || svc.set_kvm_enabled(enabled, prompt_accessibility))
        .await
        .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn peer_link_toggle_kvm_lock(
    state: State<'_, AppState>,
) -> Result<PeerKvmStatus, AppError> {
    Ok(state.peer_link.toggle_kvm_cursor_lock())
}

#[tauri::command]
pub async fn peer_link_panic_disconnect(
    state: State<'_, AppState>,
) -> Result<PeerLinkStatusSnapshot, AppError> {
    Ok(state.peer_link.panic_disconnect())
}
