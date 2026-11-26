pub mod claude_lock;
pub mod sensitive;
pub mod ws;

use std::collections::HashMap;
use std::fmt::Write as _;
use std::io::{self, BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use uuid::Uuid;

use crate::contracts::{IdeBridgeActionEvent, IdeContextSyncRequest, IdeDiagnosticItem};
use crate::error::{AppError, ErrorCode};
use crate::services::ide_bridge::claude_lock::ClaudeLockManager;
use crate::services::ide_bridge::sensitive::is_sensitive_path;

#[derive(Debug, Default)]
pub struct IdeBridgeState {
    pub active_context: Option<IdeContextSyncRequest>,
}

#[derive(Clone)]
pub struct IdeBridgeHandle {
    port: u16,
    token: String,
    state: Arc<Mutex<IdeBridgeState>>,
    claude_lock: Arc<ClaudeLockManager>,
    stop: Arc<AtomicBool>,
}

impl std::fmt::Debug for IdeBridgeHandle {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("IdeBridgeHandle")
            .field("port", &self.port)
            .finish_non_exhaustive()
    }
}

impl IdeBridgeHandle {
    #[must_use]
    pub fn disabled() -> Self {
        Self {
            port: 0,
            token: String::new(),
            state: Arc::new(Mutex::new(IdeBridgeState::default())),
            claude_lock: Arc::new(ClaudeLockManager::default()),
            stop: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn start(app_handle: AppHandle) -> Result<Self, AppError> {
        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
        let port = listener
            .local_addr()
            .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?
            .port();
        listener
            .set_nonblocking(true)
            .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;

        let token = Uuid::new_v4().simple().to_string();
        let state = Arc::new(Mutex::new(IdeBridgeState::default()));
        let claude_lock = Arc::new(ClaudeLockManager::new(port, token.clone()));
        let stop = Arc::new(AtomicBool::new(false));

        let loop_stop = Arc::clone(&stop);
        let loop_token = token.clone();
        let loop_state = Arc::clone(&state);

        std::thread::spawn(move || {
            while !loop_stop.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        let conn_app = app_handle.clone();
                        let conn_token = loop_token.clone();
                        let conn_state = Arc::clone(&loop_state);
                        let conn_stop = Arc::clone(&loop_stop);
                        std::thread::spawn(move || {
                            let _ = handle_client(
                                stream,
                                &conn_app,
                                &conn_token,
                                &conn_state,
                                &conn_stop,
                            );
                        });
                    }
                    Err(err) if err.kind() == io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(40));
                    }
                    Err(_) => break,
                }
            }
        });

        Ok(Self {
            port,
            token,
            state,
            claude_lock,
            stop,
        })
    }

    #[must_use]
    pub fn port(&self) -> u16 {
        self.port
    }

    #[must_use]
    pub fn base_url(&self) -> Option<String> {
        (self.port != 0).then(|| format!("http://127.0.0.1:{}", self.port))
    }

    #[must_use]
    pub fn token(&self) -> Option<&str> {
        (!self.token.is_empty()).then_some(self.token.as_str())
    }

    pub fn sync_context(&self, req: IdeContextSyncRequest) {
        let clean = sanitize_context(req);
        if let Ok(mut guard) = self.state.lock() {
            guard.active_context = Some(clean);
        }
    }

    pub fn sync_open_workspaces(&self, folders: &[String]) {
        self.claude_lock.sync_workspaces(folders);
    }

    pub fn shutdown(&self) {
        self.stop.store(true, Ordering::Release);
        self.claude_lock.remove_lock();
    }
}

#[must_use]
pub fn sanitize_context(mut req: IdeContextSyncRequest) -> IdeContextSyncRequest {
    if req.muted {
        req.active_file = None;
        req.selection = None;
        req.selected_text = None;
        req.open_tabs.clear();
        req.diagnostics.clear();
        return req;
    }

    let active_sensitive = req.active_file.as_deref().is_some_and(is_sensitive_path);
    if active_sensitive {
        req.active_file = None;
        req.selection = None;
        req.selected_text = None;
    }
    req.open_tabs.retain(|path| !is_sensitive_path(path));
    req.diagnostics
        .retain(|item: &IdeDiagnosticItem| !is_sensitive_path(&item.rel_path));
    req
}

struct ParsedHttpRequest {
    method: String,
    target: String,
    headers: HashMap<String, String>,
}

fn read_http_request(stream: &mut TcpStream) -> io::Result<Option<ParsedHttpRequest>> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut first_line = String::new();
    let n = reader.read_line(&mut first_line)?;
    if n == 0 {
        return Ok(None);
    }
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let target = parts.next().unwrap_or("").to_string();

    let mut headers = HashMap::new();
    let mut total_bytes = n;
    loop {
        let mut line = String::new();
        let read = reader.read_line(&mut line)?;
        if read == 0 {
            break;
        }
        total_bytes = total_bytes.saturating_add(read);
        if total_bytes > 16 * 1024 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "header too large",
            ));
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((name, val)) = trimmed.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), val.trim().to_string());
        }
    }

    Ok(Some(ParsedHttpRequest {
        method,
        target,
        headers,
    }))
}

fn is_authorized(req: &ParsedHttpRequest, expected: &str) -> bool {
    if expected.is_empty() {
        return false;
    }
    if req
        .headers
        .get("x-aiter-ide-token")
        .is_some_and(|v| v == expected)
    {
        return true;
    }
    if req
        .headers
        .get("x-claude-code-ide-authorization")
        .is_some_and(|v| v == expected)
    {
        return true;
    }
    if req
        .headers
        .get("authorization")
        .and_then(|v| v.strip_prefix("Bearer "))
        .is_some_and(|v| v.trim() == expected)
    {
        return true;
    }
    false
}

fn handle_client(
    mut stream: TcpStream,
    app_handle: &AppHandle,
    token: &str,
    state: &Arc<Mutex<IdeBridgeState>>,
    stop: &Arc<AtomicBool>,
) -> io::Result<()> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let Some(req) = read_http_request(&mut stream)? else {
        return Ok(());
    };
    if !is_authorized(&req, token) {
        stream.write_all(
            b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        )?;
        return stream.flush();
    }

    let is_ws = req
        .headers
        .get("upgrade")
        .is_some_and(|v| v.eq_ignore_ascii_case("websocket"));
    if is_ws {
        let Some(key) = req.headers.get("sec-websocket-key") else {
            stream.write_all(
                b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            )?;
            return stream.flush();
        };
        let accept = ws::compute_websocket_accept(key);
        let mut resp = format!(
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n"
        );
        if let Some(proto) = req.headers.get("sec-websocket-protocol") {
            let chosen = proto.split(',').next().map_or("", str::trim);
            if !chosen.is_empty() {
                let _ = write!(resp, "Sec-WebSocket-Protocol: {chosen}\r\n");
            }
        }
        resp.push_str("\r\n");
        stream.write_all(resp.as_bytes())?;
        stream.flush()?;
        return run_ws_loop(&mut stream, app_handle, state, stop);
    }

    let path = req.target.split('?').next().unwrap_or("");
    if req.method == "GET" && path == "/context" {
        let ctx = state
            .lock()
            .ok()
            .and_then(|g| g.active_context.clone())
            .unwrap_or_default();
        let body = serde_json::to_string(&ctx).unwrap_or_else(|_| "{}".to_string());
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        stream.write_all(resp.as_bytes())?;
        return stream.flush();
    }

    stream
        .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")?;
    stream.flush()
}

fn run_ws_loop(
    stream: &mut TcpStream,
    app_handle: &AppHandle,
    state: &Arc<Mutex<IdeBridgeState>>,
    stop: &Arc<AtomicBool>,
) -> io::Result<()> {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(250)));
    while !stop.load(Ordering::Acquire) {
        match ws::read_ws_frame(stream) {
            Ok(Some((8, _)) | None) => {
                let _ = ws::write_ws_frame(stream, 8, &[]);
                break;
            }
            Ok(Some((9, payload))) => {
                ws::write_ws_frame(stream, 10, &payload)?;
            }
            Ok(Some((1, payload))) => {
                if let Ok(text) = std::str::from_utf8(&payload) {
                    if let Some(reply) = handle_jsonrpc_message(text, state, |event| {
                        emit_bridge_action(app_handle, event);
                    }) {
                        ws::write_ws_frame(stream, 1, reply.as_bytes())?;
                    }
                }
            }
            Ok(Some(_)) => {}
            Err(err)
                if err.kind() == io::ErrorKind::WouldBlock
                    || err.kind() == io::ErrorKind::TimedOut => {}
            Err(err) => return Err(err),
        }
    }
    Ok(())
}

fn emit_bridge_action(app_handle: &AppHandle, event: IdeBridgeActionEvent) {
    let target = app_handle
        .webview_windows()
        .values()
        .find(|w| w.is_focused().unwrap_or(false) && !w.label().starts_with("peek-"))
        .map(|w| w.label().to_string())
        .or_else(|| {
            app_handle
                .get_webview_window("main")
                .map(|w| w.label().to_string())
        });
    if let Some(lbl) = target {
        let _ = app_handle.emit_to(&lbl, "ide-bridge-action", event);
    }
}

pub fn handle_jsonrpc_message<F>(
    raw: &str,
    state: &Arc<Mutex<IdeBridgeState>>,
    emit_action: F,
) -> Option<String>
where
    F: FnOnce(IdeBridgeActionEvent),
{
    let msg: Value = serde_json::from_str(raw.trim()).ok()?;
    let id = msg.get("id").cloned();
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
    let params = msg.get("params").cloned().unwrap_or(Value::Null);

    let result = match method {
        "initialize" => json!({
            "protocolVersion": "2024-11-05",
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "aiter-ide-bridge", "version": "1.0.0" }
        }),
        "notifications/initialized" => return None,
        "tools/list" => json!({
            "tools": [
                { "name": "getCurrentSelection", "description": "Get active editor file and selection", "inputSchema": { "type": "object", "properties": {} } },
                { "name": "getLatestSelection", "description": "Get latest editor selection", "inputSchema": { "type": "object", "properties": {} } },
                { "name": "getOpenEditors", "description": "List open editor tabs", "inputSchema": { "type": "object", "properties": {} } },
                { "name": "getDiagnostics", "description": "Get current diagnostics", "inputSchema": { "type": "object", "properties": {} } },
                { "name": "openFile", "description": "Open a file in Aiter Peek", "inputSchema": { "type": "object", "properties": { "filePath": { "type": "string" }, "line": { "type": "number" } }, "required": ["filePath"] } },
                { "name": "openDiff", "description": "Open git diff in Aiter Peek", "inputSchema": { "type": "object", "properties": { "old_file_path": { "type": "string" }, "new_file_path": { "type": "string" } } } }
            ]
        }),
        "tools/call" => dispatch_tool_call(&params, state, emit_action),
        _ => return id.map(|req_id| json!({ "jsonrpc": "2.0", "id": req_id, "error": { "code": -32601, "message": "Method not found" } }).to_string()),
    };

    id.map(|req_id| {
        json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": result
        })
        .to_string()
    })
}

fn dispatch_tool_call<F>(
    params: &Value,
    state: &Arc<Mutex<IdeBridgeState>>,
    emit_action: F,
) -> Value
where
    F: FnOnce(IdeBridgeActionEvent),
{
    let name = params.get("name").and_then(Value::as_str).unwrap_or("");
    let args = params.get("arguments").cloned().unwrap_or(Value::Null);
    let ctx = state
        .lock()
        .ok()
        .and_then(|g| g.active_context.clone())
        .unwrap_or_default();

    let payload = match name {
        "getCurrentSelection" | "getLatestSelection" => json!({
            "filePath": ctx.active_file,
            "selection": ctx.selection,
            "text": ctx.selected_text,
            "muted": ctx.muted,
        }),
        "getOpenEditors" => json!({
            "tabs": ctx.open_tabs.iter().map(|path| json!({ "path": path })).collect::<Vec<_>>(),
            "activeFile": ctx.active_file,
        }),
        "getDiagnostics" => json!({ "diagnostics": ctx.diagnostics }),
        "openFile" => {
            let path = args
                .get("filePath")
                .or_else(|| args.get("path"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let line = args
                .get("line")
                .and_then(Value::as_u64)
                .and_then(|v| u32::try_from(v).ok());
            if path.is_empty() || path.contains("..") || is_sensitive_path(&path) {
                json!({ "ok": false, "error": "rejected path" })
            } else {
                emit_action(IdeBridgeActionEvent {
                    action: "openFile".to_string(),
                    path: path.clone(),
                    line,
                });
                json!({ "ok": true, "path": path, "line": line })
            }
        }
        "openDiff" => {
            let path = args
                .get("new_file_path")
                .or_else(|| args.get("old_file_path"))
                .or_else(|| args.get("filePath"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if path.is_empty() || path.contains("..") || is_sensitive_path(&path) {
                json!({ "ok": false, "error": "rejected path" })
            } else {
                emit_action(IdeBridgeActionEvent {
                    action: "openDiff".to_string(),
                    path: path.clone(),
                    line: None,
                });
                json!({ "ok": true, "path": path })
            }
        }
        _ => json!({ "error": format!("unknown tool: {name}") }),
    };

    json!({
        "content": [{ "type": "text", "text": payload.to_string() }]
    })
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use serde_json::Value;

    use crate::contracts::{IdeContextSyncRequest, IdeDiagnosticItem, IdeSelectionRange};

    use super::{handle_jsonrpc_message, sanitize_context, IdeBridgeState};

    #[test]
    fn redacts_sensitive_paths_and_clears_when_muted() {
        let req = IdeContextSyncRequest {
            window_label: "main".to_string(),
            project_root: Some("/tmp/repo".to_string()),
            active_file: Some(".env.production".to_string()),
            selection: Some(IdeSelectionRange {
                start_line: 1,
                start_col: 0,
                end_line: 1,
                end_col: 12,
            }),
            selected_text: Some("API_KEY=secret".to_string()),
            open_tabs: vec![
                "src/main.rs".to_string(),
                ".npmrc".to_string(),
                "config/secret_key.pem".to_string(),
            ],
            diagnostics: vec![IdeDiagnosticItem {
                rel_path: ".env".to_string(),
                line: 1,
                severity: "error".to_string(),
                message: "bad".to_string(),
            }],
            muted: false,
        };
        let clean = sanitize_context(req);
        assert!(clean.active_file.is_none());
        assert!(clean.selected_text.is_none());
        assert_eq!(clean.open_tabs, vec!["src/main.rs".to_string()]);
        assert!(clean.diagnostics.is_empty());

        let muted = sanitize_context(IdeContextSyncRequest {
            active_file: Some("src/App.tsx".to_string()),
            selected_text: Some("const x = 1;".to_string()),
            open_tabs: vec!["src/App.tsx".to_string()],
            muted: true,
            ..IdeContextSyncRequest::default()
        });
        assert!(muted.active_file.is_none());
        assert!(muted.open_tabs.is_empty());
    }

    #[test]
    fn responds_to_mcp_initialize_and_open_editors_via_jsonrpc(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let state = Arc::new(Mutex::new(IdeBridgeState {
            active_context: Some(IdeContextSyncRequest {
                window_label: "main".to_string(),
                active_file: Some("src/lib.rs".to_string()),
                open_tabs: vec!["src/lib.rs".to_string()],
                ..IdeContextSyncRequest::default()
            }),
        }));

        let init = handle_jsonrpc_message(
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize"}"#,
            &state,
            |_| {},
        )
        .ok_or("missing initialize reply")?;
        let init_val: Value = serde_json::from_str(&init)?;
        assert_eq!(init_val["id"], 1);
        assert_eq!(init_val["result"]["serverInfo"]["name"], "aiter-ide-bridge");

        let editors = handle_jsonrpc_message(
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"getOpenEditors"}}"#,
            &state,
            |_| {},
        )
        .ok_or("missing editors reply")?;
        assert!(editors.contains("src/lib.rs"));
        Ok(())
    }
}
