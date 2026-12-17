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

struct LocalControlEnv<'a> {
    window_label: &'a str,
    pane_id: Option<&'a str>,
    preset_name: &'a str,
    command: Option<&'a str>,
    local_shell: bool,
    omni_auto_mount: bool,
    ctl_socket: Option<String>,
    ctl_http_url: Option<String>,
    ctl_token: Option<String>,
    bridge_url: Option<String>,
    bridge_token: Option<String>,
    bridge_port: u16,
}

fn inject_local_control_env(
    env_map: &mut std::collections::HashMap<String, String>,
    cfg: LocalControlEnv<'_>,
) {
    if cfg.local_shell {
        if let (Some(sock), Some(tok)) = (cfg.ctl_socket, cfg.ctl_token) {
            env_map
                .entry("AITER_CTL_SOCKET".to_string())
                .or_insert(sock);
            env_map.entry("AITER_CTL_TOKEN".to_string()).or_insert(tok);
        }
        if let Some(http_url) = cfg.ctl_http_url {
            env_map
                .entry("AITER_OMNI_HTTP_URL".to_string())
                .or_insert(http_url);
        }
        let ctl_bin = crate::services::omni::runtime_shims::resolve_sidecar_binary("aiter-ctl");
        let mcp_bin = crate::services::omni::runtime_shims::resolve_sidecar_binary("aiter-mcp");
        let app_bin = std::env::current_exe().ok();
        let runtime_dir = crate::services::platform::resolve_app_data_dir().join("runtime");
        if let Ok(bin_dir) = crate::services::omni::runtime_shims::ensure_runtime_bin_shims(
            &runtime_dir,
            ctl_bin.as_deref(),
            mcp_bin.as_deref(),
            app_bin.as_deref(),
        ) {
            env_map
                .entry("AITER_OMNI_BIN_DIR".to_string())
                .or_insert_with(|| bin_dir.to_string_lossy().to_string());
        }
        if cfg.omni_auto_mount {
            env_map.insert("AITER_OMNI_AUTO_MOUNT".to_string(), "1".to_string());
        } else {
            env_map.remove("AITER_OMNI_AUTO_MOUNT");
        }
    } else {
        env_map.remove("AITER_OMNI_BIN_DIR");
        env_map.remove("AITER_OMNI_AUTO_MOUNT");
        env_map.remove("AITER_CTL_SOCKET");
        env_map.remove("AITER_CTL_TOKEN");
        env_map.remove("AITER_OMNI_HTTP_URL");
        env_map.remove("AITER_IDE_BRIDGE_URL");
        env_map.remove("AITER_IDE_BRIDGE_TOKEN");
    }
    env_map
        .entry("AITER_WINDOW_LABEL".to_string())
        .or_insert_with(|| cfg.window_label.to_string());
    if let Some(pid) = cfg.pane_id {
        env_map
            .entry("AITER_PANE_ID".to_string())
            .or_insert_with(|| pid.to_string());
    }
    let is_agy = cfg.preset_name == "agy"
        || cfg.preset_name == "antigravity"
        || crate::services::pty_launch::matches_cli_binary_name(cfg.command, "agy");
    let is_claude = cfg.preset_name == "claude"
        || crate::services::pty_launch::matches_cli_binary_name(cfg.command, "claude");
    if cfg.local_shell && !is_agy {
        if let (Some(url), Some(tok)) = (cfg.bridge_url, cfg.bridge_token) {
            env_map
                .entry("AITER_IDE_BRIDGE_URL".to_string())
                .or_insert(url);
            env_map
                .entry("AITER_IDE_BRIDGE_TOKEN".to_string())
                .or_insert(tok);
        }
        if is_claude && cfg.bridge_port != 0 {
            env_map
                .entry("CLAUDE_CODE_SSE_PORT".to_string())
                .or_insert_with(|| cfg.bridge_port.to_string());
            env_map
                .entry("ENABLE_IDE_INTEGRATION".to_string())
                .or_insert_with(|| "true".to_string());
        }
    }
}

fn mount_project_root(
    registry: &crate::services::window_registry::WindowRegistry,
    caller: &str,
) -> Option<String> {
    match registry.window_snapshot(caller) {
        (crate::contracts::WorkspaceKind::LocalProject, Some(root))
            if std::path::Path::new(&root).is_absolute() =>
        {
            Some(root)
        }
        _ => None,
    }
}

#[test]
fn cli_mount_only_uses_registered_local_project_roots() -> std::io::Result<()> {
    let registry = crate::services::window_registry::WindowRegistry::new_with_main();
    let dir = tempfile::tempdir()?;
    let root = dir.path().to_string_lossy();
    registry.register_local_project("project", &root);
    registry.register_local_project("invalid", "relative");
    registry.set_kind("db", crate::contracts::WorkspaceKind::DatabaseWorkbench);
    assert_eq!(
        mount_project_root(&registry, "project").as_deref(),
        Some(root.as_ref())
    );
    for label in ["db", "main", "invalid", "missing"] {
        assert_eq!(mount_project_root(&registry, label), None);
    }
    Ok(())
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
    let ctl_http_url = state.ctl_server.http_url().map(str::to_string);
    let ssh_host_id_present = req
        .ssh_host_id
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty());
    let local_shell = !ssh_host_id_present && req.install_recipe_id.is_none();
    let ctl_token = if local_shell {
        req.pane_id
            .as_deref()
            .map(str::trim)
            .filter(|pid| !pid.is_empty())
            .map(|pid| state.omni_pane_tokens.issue_token(&caller_label, pid))
            .or_else(|| state.ctl_server.token().map(str::to_string))
    } else {
        None
    };
    let omni_auto_mount = state.platform.omni_auto_mount_enabled();
    let project_root = mount_project_root(&state.window_registry, &caller_label);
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
        let preset_name = req.preset_id.as_deref().unwrap_or("").trim();
        inject_local_control_env(
            &mut env_map,
            LocalControlEnv {
                window_label: &req.window_label,
                pane_id: req.pane_id.as_deref(),
                preset_name,
                command: req.command.as_deref(),
                local_shell,
                omni_auto_mount,
                ctl_socket,
                ctl_http_url,
                ctl_token,
                bridge_url,
                bridge_token,
                bridge_port,
            },
        );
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
        pty_manager.spawn(&req, project_root.as_deref(), output_sink, event_sink)
    })
    .await
    .map_err(|err| AppError::new(crate::error::ErrorCode::PtySpawnFailed, err.to_string()))?
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct PtyWritePayload {
    pty_id: String,
    data: Vec<u8>,
}

#[tauri::command]
pub async fn pty_write(
    window: Window,
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), AppError> {
    let payload = match request.body() {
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
            PtyWritePayload {
                pty_id: pty_id.to_owned(),
                data: bytes.clone(),
            }
        }
        tauri::ipc::InvokeBody::Json(value) => {
            serde_json::from_value(value.clone()).map_err(|err| {
                AppError::new(
                    crate::error::ErrorCode::InvalidInput,
                    format!("Invalid pty_write payload: {err}"),
                )
            })?
        }
    };
    state
        .pty_manager
        .authorize_window(&payload.pty_id, window.label())?;
    let manager = Arc::clone(&state.pty_manager);
    tauri::async_runtime::spawn_blocking(move || manager.write(&payload.pty_id, &payload.data))
        .await
        .map_err(|err| AppError::new(crate::error::ErrorCode::PtyWriteFailed, err.to_string()))?
}

#[tauri::command]
pub async fn pty_resize(
    window: Window,
    state: State<'_, AppState>,
    pty_id: String,
    cols: u16,
    rows: u16,
    pixel_width: Option<u16>,
    pixel_height: Option<u16>,
) -> Result<(), AppError> {
    let manager = Arc::clone(&state.pty_manager);
    let label = window.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        manager.authorize_window(&pty_id, &label)?;
        manager.resize(
            &pty_id,
            cols,
            rows,
            pixel_width.unwrap_or(0),
            pixel_height.unwrap_or(0),
        )
    })
    .await
    .map_err(|err| AppError::new(crate::error::ErrorCode::PtyResizeFailed, err.to_string()))?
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
