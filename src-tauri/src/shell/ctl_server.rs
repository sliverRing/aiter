use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use uuid::Uuid;

use crate::contracts::{CtlCommandEvent, WorkspaceKind};
use crate::error::AppError;
#[cfg(unix)]
use crate::error::ErrorCode;
use crate::AppState;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CtlRequest {
    pub token: String,
    pub window_label: Option<String>,
    pub pane_id: Option<String>,
    pub action: String,
    pub path: Option<String>,
    pub line: Option<u32>,
    pub direction: Option<String>,
    pub preset_id: Option<String>,
    pub worktree_branch: Option<String>,
    pub title: Option<String>,
    pub message: Option<String>,
    #[serde(default)]
    pub caller_cwd: Option<String>,
    #[serde(default)]
    pub caller_pids: Vec<u32>,
    #[serde(default)]
    pub mcp_request_id: Option<String>,
    #[serde(default)]
    pub params: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CtlResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Default)]
pub struct CtlServerHandle {
    socket_path: Option<PathBuf>,
    http_url: Option<String>,
    http_port: Option<u16>,
    token: String,
    stop: Arc<AtomicBool>,
}

impl CtlServerHandle {
    pub fn disabled() -> Self {
        Self::default()
    }

    #[cfg(windows)]
    pub(super) fn active(socket_path: PathBuf, token: String, stop: Arc<AtomicBool>) -> Self {
        Self {
            socket_path: Some(socket_path),
            http_url: None,
            http_port: None,
            token,
            stop,
        }
    }

    pub fn socket_path(&self) -> Option<&str> {
        self.socket_path.as_deref().and_then(|p| p.to_str())
    }

    pub fn http_url(&self) -> Option<&str> {
        self.http_url.as_deref()
    }

    pub fn token(&self) -> Option<&str> {
        (!self.token.is_empty()).then_some(self.token.as_str())
    }

    pub(super) fn stop_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.stop)
    }

    fn attach_http_and_record(&mut self, app_handle: AppHandle) {
        if let Some(http) = super::omni_http::start_omni_http_server(
            app_handle,
            self.token.clone(),
            Arc::clone(&self.stop),
        ) {
            self.http_port = Some(http.port);
            self.http_url = Some(http.url);
        }
        let rec = crate::services::omni::endpoint::OmniEndpointRecord {
            pid: std::process::id(),
            socket_path: self
                .socket_path
                .as_ref()
                .map(|p| p.to_string_lossy().to_string()),
            http_url: self.http_url.clone(),
            token: self.token.clone(),
            version: env!("CARGO_PKG_VERSION").to_string(),
        };
        let data_dir = crate::services::platform::resolve_app_data_dir();
        let _ = crate::services::omni::endpoint::write_endpoint_record(&data_dir, &rec);
    }

    pub fn shutdown(&self) {
        self.stop.store(true, Ordering::Release);
        if let Some(ref path) = self.socket_path {
            #[cfg(unix)]
            {
                let _ = std::os::unix::net::UnixStream::connect(path);
            }
            #[cfg(windows)]
            {
                super::windows_pipe::wake_pipe(path);
            }
            #[cfg(not(windows))]
            let _ = std::fs::remove_file(path);
        }
        if let Some(port) = self.http_port {
            super::omni_http::wake_http_shutdown(port);
        }
        let data_dir = crate::services::platform::resolve_app_data_dir();
        crate::services::omni::endpoint::remove_endpoint_record_if_pid(
            &data_dir,
            std::process::id(),
        );
    }
}

pub(crate) fn constant_time_str_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    let max_len = ab.len().max(bb.len());
    let mut diff = ab.len() ^ bb.len();
    for i in 0..max_len {
        let x = ab.get(i).copied().unwrap_or(0);
        let y = bb.get(i).copied().unwrap_or(0);
        diff |= usize::from(x ^ y);
    }
    diff == 0
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CtlAuthIdentity {
    External,
    Pane {
        window_label: String,
        pane_id: String,
    },
}

pub(super) fn authenticate_ctl_token(
    app: &AppHandle,
    expected_external_token: &str,
    provided_token: &str,
) -> Option<CtlAuthIdentity> {
    if constant_time_str_eq(provided_token, expected_external_token) {
        return Some(CtlAuthIdentity::External);
    }
    let state = app.state::<AppState>();
    state
        .omni_pane_tokens
        .resolve(provided_token)
        .map(|(window_label, pane_id)| CtlAuthIdentity::Pane {
            window_label,
            pane_id,
        })
}

pub fn handle_ctl_payload_with_auth<A, F>(raw_line: &str, authenticate: A, dispatch: F) -> String
where
    A: FnOnce(&str) -> Option<CtlAuthIdentity>,
    F: FnOnce(CtlRequest, CtlAuthIdentity) -> Result<Option<serde_json::Value>, String>,
{
    let req: CtlRequest = match serde_json::from_str(raw_line.trim()) {
        Ok(r) => r,
        Err(e) => {
            return serde_json::to_string(&CtlResponse {
                ok: false,
                data: None,
                error: Some(format!("invalid request: {e}")),
            })
            .unwrap_or_else(|_| "{\"ok\":false,\"error\":\"invalid request\"}".to_string());
        }
    };
    let Some(identity) = authenticate(&req.token) else {
        return "{\"ok\":false,\"error\":\"unauthorized\"}".to_string();
    };
    let resp = match dispatch(req, identity) {
        Ok(data) => CtlResponse {
            ok: true,
            data,
            error: None,
        },
        Err(err) => CtlResponse {
            ok: false,
            data: None,
            error: Some(err),
        },
    };
    serde_json::to_string(&resp)
        .unwrap_or_else(|_| "{\"ok\":false,\"error\":\"encode error\"}".to_string())
}

pub fn handle_ctl_payload<F>(raw_line: &str, expected_token: &str, dispatch: F) -> String
where
    F: FnOnce(CtlRequest) -> Result<Option<serde_json::Value>, String>,
{
    handle_ctl_payload_with_auth(
        raw_line,
        |tok| constant_time_str_eq(tok, expected_token).then_some(CtlAuthIdentity::External),
        |req, _| dispatch(req),
    )
}

fn resolve_target_window(app: &AppHandle, requested: Option<&str>) -> Option<String> {
    if let Some(lbl) = requested.filter(|s| !s.trim().is_empty()) {
        if app.get_webview_window(lbl).is_some() {
            return Some(lbl.to_string());
        }
    }
    let windows = app.webview_windows();
    windows
        .values()
        .find(|w| w.is_focused().unwrap_or(false) && !w.label().starts_with("peek-"))
        .map(|w| w.label().to_string())
        .or_else(|| {
            app.get_webview_window("main")
                .map(|w| w.label().to_string())
        })
        .or_else(|| {
            windows
                .keys()
                .find(|lbl| !lbl.starts_with("peek-"))
                .cloned()
        })
}

pub(super) fn dispatch_app_ctl(
    app: &AppHandle,
    mut req: CtlRequest,
    auth: CtlAuthIdentity,
) -> Result<Option<serde_json::Value>, String> {
    match req.action.as_str() {
        "status" => {
            let state = app.state::<AppState>();
            let windows: Vec<serde_json::Value> = app
                .webview_windows()
                .keys()
                .filter(|lbl| !lbl.starts_with("peek-"))
                .map(|lbl| {
                    let (kind, root, _) = state.window_registry.window_remote_snapshot(lbl);
                    let kind_label = match kind {
                        WorkspaceKind::Welcome => "welcome",
                        WorkspaceKind::LocalProject => "project",
                        WorkspaceKind::ScratchHome => "scratch",
                        WorkspaceKind::RemoteSftp => "remote-sftp",
                        WorkspaceKind::DatabaseWorkbench => "database-workbench",
                        WorkspaceKind::SshWorkbench => "ssh-workbench",
                    };
                    serde_json::json!({
                        "windowLabel": lbl,
                        "kind": kind_label,
                        "projectRoot": root,
                    })
                })
                .collect();
            Ok(Some(serde_json::json!({ "windows": windows })))
        }
        "peek" | "diff" | "split" | "notify" => {
            if let CtlAuthIdentity::Pane {
                window_label,
                pane_id,
            } = auth
            {
                req.window_label = Some(window_label);
                if req.pane_id.as_deref().is_none_or(|s| s.trim().is_empty()) {
                    req.pane_id = Some(pane_id);
                }
            }
            let target = resolve_target_window(app, req.window_label.as_deref())
                .ok_or_else(|| "no open workspace window".to_string())?;
            let event = CtlCommandEvent {
                action: req.action,
                path: req.path,
                line: req.line,
                direction: req.direction,
                preset_id: req.preset_id,
                worktree_branch: req.worktree_branch,
                title: req.title,
                message: req.message,
                pane_id: req.pane_id,
            };
            app.emit_to(&target, "ctl-command", event)
                .map_err(|e| e.to_string())?;
            Ok(Some(serde_json::json!({ "windowLabel": target })))
        }
        other if other.starts_with("omni_") => super::omni_host::dispatch_omni_ctl(app, req, auth),
        other => Err(format!("unsupported ctl action: {other}")),
    }
}

#[cfg(unix)]
pub fn start_ctl_server(app_handle: AppHandle) -> Result<CtlServerHandle, AppError> {
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::UnixListener;
    use std::sync::atomic::AtomicUsize;
    use std::time::Duration;

    const MAX_CONCURRENT_CTL_CLIENTS: usize = 64;
    const MAX_CTL_REQUEST_BYTES: usize = 256 * 1024;
    struct ActiveWorkerGuard(Arc<AtomicUsize>);
    impl Drop for ActiveWorkerGuard {
        fn drop(&mut self) {
            self.0.fetch_sub(1, Ordering::AcqRel);
        }
    }

    let candidate = std::env::temp_dir().join(format!("aiter-ctl-{}.sock", std::process::id()));
    let socket_path = if candidate.as_os_str().len() <= 96 {
        candidate
    } else {
        PathBuf::from(format!("/tmp/aiter-ctl-{}.sock", std::process::id()))
    };
    let _ = std::fs::remove_file(&socket_path);
    let listener = UnixListener::bind(&socket_path)
        .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?;
    std::fs::set_permissions(&socket_path, std::fs::Permissions::from_mode(0o600))
        .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?;

    let token = Uuid::new_v4().simple().to_string();
    let stop = Arc::new(AtomicBool::new(false));
    let thread_stop = Arc::clone(&stop);
    let thread_token = Arc::new(token.clone());
    let thread_app = app_handle.clone();
    let active_workers = Arc::new(AtomicUsize::new(0));

    std::thread::spawn(move || {
        while !thread_stop.load(Ordering::Acquire) {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    if thread_stop.load(Ordering::Acquire) {
                        break;
                    }
                    let prev = active_workers.fetch_add(1, Ordering::AcqRel);
                    if prev >= MAX_CONCURRENT_CTL_CLIENTS {
                        active_workers.fetch_sub(1, Ordering::AcqRel);
                        let _ = stream.write_all(b"{\"ok\":false,\"error\":\"busy\"}\n");
                        continue;
                    }
                    let worker_guard = ActiveWorkerGuard(Arc::clone(&active_workers));
                    let app_clone = thread_app.clone();
                    let tok_clone = Arc::clone(&thread_token);
                    let _ = std::thread::Builder::new()
                        .name("aiter-ctl-worker".to_string())
                        .spawn(move || {
                            use std::io::Read;
                            let _guard = worker_guard;
                            let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                            let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
                            let mut line = String::new();
                            let read_res = {
                                let reader = BufReader::new(&stream);
                                let mut limited = reader.take((MAX_CTL_REQUEST_BYTES + 1) as u64);
                                limited.read_line(&mut line)
                            };
                            if read_res.is_ok() && line.len() > MAX_CTL_REQUEST_BYTES {
                                let _ = stream
                                    .write_all(b"{\"ok\":false,\"error\":\"payload too large\"}\n");
                                let _ = stream.flush();
                            } else if read_res.is_ok() && !line.trim().is_empty() {
                                let _ = stream.set_write_timeout(Some(
                                    crate::services::omni::OMNI_CALL_TIMEOUT,
                                ));
                                let out = handle_ctl_payload_with_auth(
                                    &line,
                                    |tok| authenticate_ctl_token(&app_clone, &tok_clone, tok),
                                    |req, auth| dispatch_app_ctl(&app_clone, req, auth),
                                );
                                let _ = stream.write_all(out.as_bytes());
                                let _ = stream.write_all(b"\n");
                                let _ = stream.flush();
                            }
                        });
                }
                Err(err) if err.kind() == std::io::ErrorKind::Interrupted => {}
                Err(_) => break,
            }
        }
    });

    let mut handle = CtlServerHandle {
        socket_path: Some(socket_path),
        http_url: None,
        http_port: None,
        token,
        stop,
    };
    handle.attach_http_and_record(app_handle);
    Ok(handle)
}

#[cfg(windows)]
pub fn start_ctl_server(app_handle: AppHandle) -> Result<CtlServerHandle, AppError> {
    let token = Uuid::new_v4().simple().to_string();
    let stop = Arc::new(AtomicBool::new(false));
    let mut handle =
        super::windows_pipe::start_windows_ctl_server(app_handle.clone(), token, stop)?;
    handle.attach_http_and_record(app_handle);
    Ok(handle)
}

#[cfg(not(any(unix, windows)))]
pub fn start_ctl_server(_app_handle: AppHandle) -> Result<CtlServerHandle, AppError> {
    Ok(CtlServerHandle::disabled())
}

#[cfg(all(test, unix))]
mod tests {
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::{UnixListener, UnixStream};

    use super::handle_ctl_payload;

    #[test]
    fn enforces_0o600_socket_permissions_rejects_bad_token_and_dispatches_primitives(
    ) -> std::io::Result<()> {
        let short_id = &uuid::Uuid::new_v4().simple().to_string()[..8];
        let sock_path = std::path::PathBuf::from(format!("/tmp/ac-{short_id}.sock"));
        let _ = std::fs::remove_file(&sock_path);
        let listener = UnixListener::bind(&sock_path)?;
        std::fs::set_permissions(&sock_path, std::fs::Permissions::from_mode(0o600))?;

        let mode = std::fs::metadata(&sock_path).map_or(0, |m| m.permissions().mode() & 0o777);
        assert_eq!(mode, 0o600);

        let server = std::thread::spawn(move || {
            for mut stream in listener.incoming().take(2).flatten() {
                let mut line = String::new();
                let _ = BufReader::new(&stream).read_line(&mut line);
                let resp = handle_ctl_payload(&line, "secret-tok", |req| {
                    Ok(Some(serde_json::json!({
                        "action": req.action,
                        "path": req.path,
                        "line": req.line,
                    })))
                });
                let _ = stream.write_all(resp.as_bytes());
                let _ = stream.write_all(b"\n");
            }
        });

        let send = |payload: &str| -> std::io::Result<String> {
            let mut client = UnixStream::connect(&sock_path)?;
            client.write_all(payload.as_bytes())?;
            client.write_all(b"\n")?;
            client.flush()?;
            let mut reply = String::new();
            BufReader::new(&client).read_line(&mut reply)?;
            Ok(reply)
        };

        let unauthorized = send(r#"{"token":"wrong","action":"peek","path":"src/main.rs"}"#)?;
        assert!(unauthorized.contains("\"ok\":false"));
        assert!(unauthorized.contains("unauthorized"));

        let authorized =
            send(r#"{"token":"secret-tok","action":"peek","path":"src/main.rs","line":42}"#)?;
        assert!(authorized.contains("\"ok\":true"));
        assert!(authorized.contains("\"action\":\"peek\""));
        assert!(authorized.contains("\"line\":42"));

        let _ = server.join();
        let _ = std::fs::remove_file(&sock_path);
        Ok(())
    }
}
