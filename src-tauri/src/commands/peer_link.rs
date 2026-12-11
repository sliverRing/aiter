use std::sync::Arc;

use tauri::State;

use crate::contracts::{
    KvmPreferencesUpdate, PairingSessionView, PeerBeamSendRequest, PeerCapabilityScope,
    PeerGrantUpdateRequest, PeerKvmStatus, PeerLinkStatusSnapshot,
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
    window: tauri::Window,
    state: State<'_, AppState>,
    target: String,
    pin: String,
    scope: PeerCapabilityScope,
) -> Result<PeerLinkStatusSnapshot, AppError> {
    state
        .peer_link
        .connect_and_pair(target, pin, scope, window.label().to_owned())
        .await
}

#[tauri::command]
pub async fn peer_link_respond_pairing(
    window: tauri::Window,
    state: State<'_, AppState>,
    session_id: String,
    approve: bool,
    scope: PeerCapabilityScope,
) -> Result<PeerLinkStatusSnapshot, AppError> {
    state
        .peer_link
        .respond_inbound_pairing(&session_id, approve, scope, window.label().to_owned())
        .await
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
    state.peer_link.respond_beam(&beam_id, accept).await
}

#[tauri::command]
pub async fn peer_link_connect_peer(
    state: State<'_, AppState>,
    node_id: String,
) -> Result<PeerLinkStatusSnapshot, AppError> {
    state.peer_link.connect_trusted_peer(&node_id).await
}

#[tauri::command]
pub async fn peer_link_cancel_beam(
    state: State<'_, AppState>,
    beam_id: String,
) -> Result<(), AppError> {
    state.peer_link.cancel_beam(&beam_id)
}

#[tauri::command]
pub async fn peer_link_get_beam_text(
    state: State<'_, AppState>,
    beam_id: String,
) -> Result<String, AppError> {
    state.peer_link.get_beam_text(&beam_id).await
}

#[tauri::command]
pub async fn peer_link_check_accessibility(
    state: State<'_, AppState>,
    prompt: bool,
    open_settings: bool,
) -> Result<PeerKvmStatus, AppError> {
    let svc = Arc::clone(&state.peer_link);
    tauri::async_runtime::spawn_blocking(move || svc.check_accessibility(prompt, open_settings))
        .await
        .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn peer_link_set_protected_corner(
    state: State<'_, AppState>,
    corner: crate::contracts::KvmCorner,
    enabled: bool,
) -> Result<PeerKvmStatus, AppError> {
    let svc = Arc::clone(&state.peer_link);
    tauri::async_runtime::spawn_blocking(move || svc.set_protected_corner(corner, enabled))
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
pub async fn peer_link_update_kvm_prefs(
    state: State<'_, AppState>,
    update: KvmPreferencesUpdate,
) -> Result<PeerLinkStatusSnapshot, AppError> {
    let svc = Arc::clone(&state.peer_link);
    tauri::async_runtime::spawn_blocking(move || svc.update_kvm_prefs(update))
        .await
        .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn peer_link_open_input_monitoring_settings(
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    let svc = Arc::clone(&state.peer_link);
    tauri::async_runtime::spawn_blocking(move || svc.open_input_monitoring_settings())
        .await
        .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?
}

#[tauri::command]
pub async fn peer_link_panic_disconnect(
    state: State<'_, AppState>,
) -> Result<PeerLinkStatusSnapshot, AppError> {
    Ok(state.peer_link.panic_disconnect())
}

#[tauri::command]
pub async fn peer_link_reveal_beam(
    state: State<'_, AppState>,
    beam_id: String,
) -> Result<(), AppError> {
    let saved = state
        .peer_link
        .snapshot()
        .recent_beams
        .into_iter()
        .find(|item| item.id == beam_id)
        .and_then(|item| item.saved_path)
        .ok_or_else(|| AppError::new(ErrorCode::FsError, "Beam file path unavailable"))?;
    tauri::async_runtime::spawn_blocking(move || {
        let target = std::path::Path::new(&saved);
        if !target.exists() {
            return Err(AppError::new(ErrorCode::FsError, saved));
        }
        tauri_plugin_opener::reveal_item_in_dir(target)
            .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}
