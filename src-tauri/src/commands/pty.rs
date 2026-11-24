#![allow(clippy::needless_pass_by_value)]

use std::sync::Arc;

use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, State};

use crate::contracts::{
    PtyExitEvent, PtyOscCwdEvent, PtySpawnRequest, PtySpawnResponse, PtyStatusEvent,
    PtyTailResponse,
};
use crate::error::AppError;
use crate::services::pty_runner::{PtyEventSink, PtyOutputSink};
use crate::services::pty_service::export_terminal_text;
use crate::AppState;

struct TauriOutputSink {
    channel: Channel<InvokeResponseBody>,
}

impl PtyOutputSink for TauriOutputSink {
    fn send(&self, chunk: Vec<u8>) -> bool {
        self.channel.send(InvokeResponseBody::Raw(chunk)).is_ok()
    }
}

struct TauriEventSink {
    app: AppHandle,
    window_label: String,
}

impl PtyEventSink for TauriEventSink {
    fn on_status(&self, event: PtyStatusEvent) {
        let _ = self.app.emit_to(&self.window_label, "pty-status", event);
    }

    fn on_osc_cwd(&self, event: PtyOscCwdEvent) {
        let _ = self.app.emit_to(&self.window_label, "pty-osc-cwd", event);
    }

    fn on_exit(&self, event: PtyExitEvent) {
        let _ = self.app.emit_to(&self.window_label, "pty-exit", event);
    }
}

#[tauri::command]
pub async fn pty_spawn(
    app: AppHandle,
    state: State<'_, AppState>,
    req: PtySpawnRequest,
    on_output: Channel<InvokeResponseBody>,
) -> Result<PtySpawnResponse, AppError> {
    let pty_manager = Arc::clone(&state.pty_manager);
    let output_sink: Arc<dyn PtyOutputSink> = Arc::new(TauriOutputSink { channel: on_output });
    let event_sink: Arc<dyn PtyEventSink> = Arc::new(TauriEventSink {
        app,
        window_label: req.window_label.clone(),
    });

    tauri::async_runtime::spawn_blocking(move || pty_manager.spawn(&req, output_sink, event_sink))
        .await
        .map_err(|err| AppError::new(crate::error::ErrorCode::PtySpawnFailed, err.to_string()))?
}

#[tauri::command]
pub fn pty_write(
    state: State<'_, AppState>,
    pty_id: String,
    data: Vec<u8>,
) -> Result<(), AppError> {
    state.pty_manager.write(&pty_id, &data)
}

#[tauri::command]
pub fn pty_write_batch(
    state: State<'_, AppState>,
    pty_ids: Vec<String>,
    data: Vec<u8>,
) -> Result<(), AppError> {
    state.pty_manager.write_batch(&pty_ids, &data)
}

#[tauri::command]
pub fn pty_resize(
    state: State<'_, AppState>,
    pty_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), AppError> {
    state.pty_manager.resize(&pty_id, cols, rows)
}

#[tauri::command]
pub async fn pty_kill(state: State<'_, AppState>, pty_id: String) -> Result<(), AppError> {
    let pty_manager = Arc::clone(&state.pty_manager);
    tauri::async_runtime::spawn_blocking(move || pty_manager.kill(&pty_id))
        .await
        .map_err(|err| AppError::new(crate::error::ErrorCode::PtyKillFailed, err.to_string()))?
}

#[tauri::command]
pub fn pty_read_tail(
    state: State<'_, AppState>,
    pty_id: String,
    lines: usize,
) -> Result<PtyTailResponse, AppError> {
    state.pty_manager.read_tail(&pty_id, lines)
}

#[tauri::command]
pub async fn pty_export_text(path: String, content: String) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || export_terminal_text(&path, &content))
        .await
        .map_err(|err| AppError::new(crate::error::ErrorCode::FsError, err.to_string()))?
}
