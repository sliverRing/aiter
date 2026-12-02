#![allow(clippy::needless_pass_by_value)]

use std::sync::Arc;

use tauri::ipc::{Channel, InvokeResponseBody, IpcResponse};
use tauri::{AppHandle, Emitter, State, Window};

use crate::contracts::{
    PtyExitEvent, PtyOscCwdEvent, PtySpawnRequest, PtySpawnResponse, PtyStatusEvent,
    PtyTailResponse,
};
use crate::error::AppError;
use crate::services::pty_runner::{PtyEventSink, PtyOutputSink};
use crate::services::pty_service::{export_terminal_bytes, export_terminal_text};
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
    install_output: Option<Channel<InvokeResponseBody>>,
}

impl PtyEventSink for TauriEventSink {
    fn on_status(&self, event: PtyStatusEvent) {
        let _ = self.app.emit_to(&self.window_label, "pty-status", event);
    }

    fn on_osc_cwd(&self, event: PtyOscCwdEvent) {
        let _ = self.app.emit_to(&self.window_label, "pty-osc-cwd", event);
    }

    fn on_exit(&self, event: PtyExitEvent) {
        if let Some(channel) = &self.install_output {
            let _ = event.body().and_then(|body| channel.send(body));
        } else {
            let _ = self.app.emit_to(&self.window_label, "pty-exit", event);
        }
    }
}

#[tauri::command]
pub async fn pty_spawn(
    window: Window,
    app: AppHandle,
    state: State<'_, AppState>,
    mut req: PtySpawnRequest,
    on_output: Channel<InvokeResponseBody>,
) -> Result<PtySpawnResponse, AppError> {
    let caller_label = window.label().to_string();
    req.window_label.clone_from(&caller_label);
    let pty_manager = Arc::clone(&state.pty_manager);
    let ssh_service = Arc::clone(&state.ssh_service);
    let env_service = state.env_service.clone();
    let ctl_socket = state.ctl_server.socket_path().map(str::to_string);
    let ctl_token = state.ctl_server.token().map(str::to_string);
    let bridge_url = state.ide_bridge.base_url();
    let bridge_token = state.ide_bridge.token().map(str::to_string);
    let bridge_port = state.ide_bridge.port();
    let install_output = req.install_recipe_id.as_ref().map(|_| on_output.clone());
    let output_sink: Arc<dyn PtyOutputSink> = Arc::new(TauriOutputSink { channel: on_output });
    let event_sink: Arc<dyn PtyEventSink> = Arc::new(TauriEventSink {
        app,
        window_label: caller_label,
        install_output,
    });

    tauri::async_runtime::spawn_blocking(move || {
        let mut env_map = req.env.take().unwrap_or_default();
        let ssh_host_id = req.ssh_host_id.clone().filter(|s| !s.trim().is_empty());
        let local_shell = ssh_host_id.is_none() && req.install_recipe_id.is_none();
        if local_shell {
            if let (Some(sock), Some(tok)) = (ctl_socket, ctl_token) {
                env_map
                    .entry("AITER_CTL_SOCKET".to_string())
                    .or_insert(sock);
                env_map.entry("AITER_CTL_TOKEN".to_string()).or_insert(tok);
            }
        }
        env_map
            .entry("AITER_WINDOW_LABEL".to_string())
            .or_insert_with(|| req.window_label.clone());
        if let Some(ref pid) = req.pane_id {
            env_map
                .entry("AITER_PANE_ID".to_string())
                .or_insert_with(|| pid.clone());
        }
        let preset_name = req.preset_id.as_deref().unwrap_or("").trim();
        if local_shell && preset_name != "agy" && preset_name != "antigravity" {
            if let (Some(url), Some(tok)) = (bridge_url, bridge_token) {
                env_map
                    .entry("AITER_IDE_BRIDGE_URL".to_string())
                    .or_insert(url);
                env_map
                    .entry("AITER_IDE_BRIDGE_TOKEN".to_string())
                    .or_insert(tok);
            }
            if preset_name == "claude" && bridge_port != 0 {
                env_map
                    .entry("CLAUDE_CODE_SSE_PORT".to_string())
                    .or_insert_with(|| bridge_port.to_string());
                env_map
                    .entry("ENABLE_IDE_INTEGRATION".to_string())
                    .or_insert_with(|| "true".to_string());
            }
        }
        if let Some(ssh_host_id) = ssh_host_id {
            let path_env = env_service.get_or_probe().env_map.get("PATH").cloned();
            let inv = ssh_service.build_terminal_command_args(
                &ssh_host_id,
                req.ssh_remote_dir.as_deref(),
                path_env.as_deref(),
            )?;
            #[cfg(unix)]
            if inv.extra_env.is_empty() {
                req.command = Some(inv.binary_path);
                req.args = Some(inv.args);
            } else {
                let env_bin = if std::path::Path::new("/usr/bin/env").is_file() {
                    "/usr/bin/env"
                } else {
                    "env"
                };
                let mut pairs: Vec<(String, String)> = inv.extra_env.into_iter().collect();
                pairs.sort_by(|a, b| a.0.cmp(&b.0));
                let mut wrapped_args = Vec::with_capacity(pairs.len() + 1 + inv.args.len());
                for (k, v) in pairs {
                    wrapped_args.push(format!("{k}={v}"));
                }
                wrapped_args.push(inv.binary_path);
                wrapped_args.extend(inv.args);
                req.command = Some(env_bin.to_string());
                req.args = Some(wrapped_args);
            }
            #[cfg(not(unix))]
            {
                for (k, v) in inv.extra_env {
                    env_map.insert(k, v);
                }
                req.command = Some(inv.binary_path);
                req.args = Some(inv.args);
            }
        }
        req.env = Some(env_map);
        pty_manager.spawn(&req, output_sink, event_sink)
    })
    .await
    .map_err(|err| AppError::new(crate::error::ErrorCode::PtySpawnFailed, err.to_string()))?
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct PtyWriteJsonFallback {
    pty_id: String,
    data: Vec<u8>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct PtyWriteBatchJsonFallback {
    pty_ids: Vec<String>,
    data: Vec<u8>,
}

#[tauri::command]
pub fn pty_write(
    window: Window,
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), AppError> {
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => {
            let pty_id = request
                .headers()
                .get("x-pty-id")
                .and_then(|val| val.to_str().ok())
                .filter(|val| !val.is_empty())
                .ok_or_else(|| {
                    AppError::new(
                        crate::error::ErrorCode::InvalidInput,
                        "Missing x-pty-id header for raw pty_write",
                    )
                })?;
            state.pty_manager.authorize_window(pty_id, window.label())?;
            state.pty_manager.write(pty_id, bytes)
        }
        tauri::ipc::InvokeBody::Json(value) => {
            let parsed: PtyWriteJsonFallback =
                serde_json::from_value(value.clone()).map_err(|err| {
                    AppError::new(
                        crate::error::ErrorCode::InvalidInput,
                        format!("Invalid pty_write payload: {err}"),
                    )
                })?;
            state
                .pty_manager
                .authorize_window(&parsed.pty_id, window.label())?;
            state.pty_manager.write(&parsed.pty_id, &parsed.data)
        }
    }
}

#[tauri::command]
pub fn pty_write_batch(
    window: Window,
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), AppError> {
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => {
            let raw_ids = request
                .headers()
                .get("x-pty-ids")
                .and_then(|val| val.to_str().ok())
                .unwrap_or("");
            let pty_ids: Vec<String> = raw_ids
                .split(',')
                .map(str::trim)
                .filter(|val| !val.is_empty())
                .map(ToOwned::to_owned)
                .collect();
            if pty_ids.is_empty() {
                return Ok(());
            }
            for id in &pty_ids {
                state
                    .pty_manager
                    .authorize_window_if_present(id, window.label())?;
            }
            state.pty_manager.write_batch(&pty_ids, bytes)
        }
        tauri::ipc::InvokeBody::Json(value) => {
            let parsed: PtyWriteBatchJsonFallback =
                serde_json::from_value(value.clone()).map_err(|err| {
                    AppError::new(
                        crate::error::ErrorCode::InvalidInput,
                        format!("Invalid pty_write_batch payload: {err}"),
                    )
                })?;
            for id in &parsed.pty_ids {
                state
                    .pty_manager
                    .authorize_window_if_present(id, window.label())?;
            }
            state.pty_manager.write_batch(&parsed.pty_ids, &parsed.data)
        }
    }
}

#[tauri::command]
pub fn pty_resize(
    window: Window,
    state: State<'_, AppState>,
    pty_id: String,
    cols: u16,
    rows: u16,
    pixel_width: Option<u16>,
    pixel_height: Option<u16>,
) -> Result<(), AppError> {
    state
        .pty_manager
        .authorize_window(&pty_id, window.label())?;
    state.pty_manager.resize(
        &pty_id,
        cols,
        rows,
        pixel_width.unwrap_or(0),
        pixel_height.unwrap_or(0),
    )
}

#[tauri::command]
pub async fn pty_kill(
    window: Window,
    state: State<'_, AppState>,
    pty_id: String,
) -> Result<(), AppError> {
    state
        .pty_manager
        .authorize_window_if_present(&pty_id, window.label())?;
    let pty_manager = Arc::clone(&state.pty_manager);
    tauri::async_runtime::spawn_blocking(move || pty_manager.kill(&pty_id))
        .await
        .map_err(|err| AppError::new(crate::error::ErrorCode::PtyKillFailed, err.to_string()))?
}

#[tauri::command]
pub fn pty_ack(
    window: Window,
    state: State<'_, AppState>,
    pty_id: String,
    bytes: usize,
) -> Result<(), AppError> {
    state
        .pty_manager
        .authorize_window_if_present(&pty_id, window.label())?;
    state.pty_manager.ack(&pty_id, bytes)
}

#[tauri::command]
pub fn pty_read_tail(
    window: Window,
    state: State<'_, AppState>,
    pty_id: String,
    lines: usize,
) -> Result<PtyTailResponse, AppError> {
    state
        .pty_manager
        .authorize_window(&pty_id, window.label())?;
    state.pty_manager.read_tail(&pty_id, lines)
}

#[tauri::command]
pub async fn pty_export_text(path: String, content: String) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || export_terminal_text(&path, &content))
        .await
        .map_err(|err| AppError::new(crate::error::ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn pty_export_bytes(path: String, bytes: Vec<u8>) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || export_terminal_bytes(&path, &bytes))
        .await
        .map_err(|err| AppError::new(crate::error::ErrorCode::FsError, err.to_string()))?
}
