pub mod claude_lock;
pub mod sensitive;
pub mod ws;

use std::collections::HashMap;
use std::fmt::Write as _;
use std::io::{self, BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use uuid::Uuid;

use crate::contracts::{
    IdeBridgeActionEvent, IdeContextSyncRequest, IdeDiagnosticItem, WorkspaceKind,
};
use crate::error::{AppError, ErrorCode};
use crate::services::ide_bridge::claude_lock::ClaudeLockManager;
use crate::services::ide_bridge::sensitive::is_sensitive_path;
use crate::services::platform::{canonicalize_clean, is_same_or_child_path};
use crate::services::window_registry::WindowRegistry;

const MAX_IDE_BRIDGE_CLIENTS: usize = 16;

pub trait IdeBridgeEventSink: Send + Sync + 'static {
    fn emit_action(&self, target_window_label: Option<&str>, event: IdeBridgeActionEvent);
}

#[derive(Debug, Default)]
pub struct IdeBridgeState {
    pub active_context: Option<IdeContextSyncRequest>,
    pub contexts_by_window: HashMap<String, IdeContextSyncRequest>,
    pub last_active_window: Option<String>,
    next_revision: u64,
    pending: HashMap<String, u64>,
    active_revision: u64,
}

fn canonical_or_trimmed(raw: &str) -> String {
    canonicalize_clean(raw).map_or_else(
        |_| raw.trim_end_matches(['/', '\\']).to_string(),
        |p| p.to_string_lossy().to_string(),
    )
}

fn path_filter(project_root: Option<&str>) -> impl Fn(&str) -> bool + '_ {
    move |path| {
        if is_sensitive_path(path) {
            return true;
        }
        let Some(base) = project_root else {
            return false;
        };
        let Ok(target) = canonicalize_clean(std::path::Path::new(base).join(path)) else {
            return false;
        };
        let target = target.to_string_lossy();
        !is_same_or_child_path(&target, base) || is_sensitive_path(&target)
    }
}

impl IdeBridgeState {
    pub fn resolve_context(&self, workspace_hint: Option<&str>) -> Option<&IdeContextSyncRequest> {
        if let Some(hint) = workspace_hint.map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(found) = self.contexts_by_window.values().find(|ctx| {
                ctx.project_root
                    .as_deref()
                    .is_some_and(|r| is_same_or_child_path(hint, r))
            }) {
                return Some(found);
            }
        }
        if let Some(ref lbl) = self.last_active_window {
            if let Some(ctx) = self.contexts_by_window.get(lbl) {
                return Some(ctx);
            }
        }
        self.active_context.as_ref()
    }

    fn remove_window(&mut self, label: &str) {
        self.pending.remove(label);
        self.contexts_by_window.remove(label);
        if self.last_active_window.as_deref() == Some(label) {
            self.last_active_window = self.contexts_by_window.keys().next().cloned();
        }
        if self
            .active_context
            .as_ref()
            .is_some_and(|ctx| ctx.window_label == label)
        {
            self.active_context = self
                .last_active_window
                .as_ref()
                .and_then(|lbl| self.contexts_by_window.get(lbl))
                .cloned();
        }
    }

    pub fn resolve_window_label(&self, hint_or_path: Option<&str>) -> Option<String> {
        self.resolve_context(hint_or_path)
            .map(|ctx| ctx.window_label.clone())
            .filter(|lbl| !lbl.is_empty())
    }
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

    pub fn start(sink: Arc<dyn IdeBridgeEventSink>) -> Result<Self, AppError> {
        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
        let port = listener
            .local_addr()
            .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?
            .port();

        let token = Uuid::new_v4().simple().to_string();
        let state = Arc::new(Mutex::new(IdeBridgeState::default()));
        let claude_lock = Arc::new(ClaudeLockManager::new(port, token.clone()));
        let stop = Arc::new(AtomicBool::new(false));
        let active_clients = Arc::new(AtomicUsize::new(0));

        let loop_stop = Arc::clone(&stop);
        let loop_token = Arc::new(token.clone());
        let loop_state = Arc::clone(&state);

        std::thread::spawn(move || {
            while !loop_stop.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        if loop_stop.load(Ordering::Acquire) {
                            break;
                        }
                        let prev = active_clients.fetch_add(1, Ordering::AcqRel);
                        if prev >= MAX_IDE_BRIDGE_CLIENTS {
                            active_clients.fetch_sub(1, Ordering::AcqRel);
                            continue;
                        }
                        let conn_sink = Arc::clone(&sink);
                        let conn_token = Arc::clone(&loop_token);
                        let conn_state = Arc::clone(&loop_state);
                        let conn_stop = Arc::clone(&loop_stop);
                        let clients_ref = Arc::clone(&active_clients);
                        std::thread::spawn(move || {
                            let _ = handle_client(
                                stream,
                                &conn_sink,
                                &conn_token,
                                &conn_state,
                                &conn_stop,
                            );
                            clients_ref.fetch_sub(1, Ordering::AcqRel);
                        });
                    }
                    Err(err) if err.kind() == io::ErrorKind::Interrupted => {}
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

    pub(crate) fn begin_sync(&self, label: &str) -> Result<u64, AppError> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "IDE bridge lock poisoned"))?;
        state.next_revision += 1;
        let revision = state.next_revision;
        state.pending.insert(label.to_owned(), revision);
        Ok(revision)
    }

    pub(crate) fn sync_context(
        &self,
        req: IdeContextSyncRequest,
        revision: u64,
        registry: &WindowRegistry,
    ) -> Result<(), AppError> {
        let label = req.window_label.clone();
        let binding = registry.window_snapshot(&label);
        let prepared = registry
            .authorize_project_root(&label, req.project_root.as_deref().unwrap_or_default())
            .map(|()| sanitize_context(req));
        let still_bound =
            binding.0 == WorkspaceKind::LocalProject && registry.window_snapshot(&label) == binding;
        let mut state = self
            .state
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "IDE bridge lock poisoned"))?;
        // Closure and subsequent updates both invalidate in-flight filesystem work.
        if state.pending.get(&label) != Some(&revision) {
            return Ok(());
        }
        state.pending.remove(&label);
        if !still_bound || prepared.is_err() {
            state.remove_window(&label);
            return prepared.map(|_| ());
        }
        let clean = prepared?;
        if state.active_context.is_none() || revision > state.active_revision {
            state.active_revision = revision;
            state.last_active_window = Some(label.clone());
            state.active_context = Some(clean.clone());
        }
        state.contexts_by_window.insert(label, clean);
        Ok(())
    }

    pub fn remove_window(&self, window_label: &str) {
        if let Ok(mut guard) = self.state.lock() {
            guard.remove_window(window_label);
        }
    }

    pub fn sync_open_workspaces(&self, folders: &[String]) {
        self.claude_lock.sync_workspaces(folders);
    }

    pub fn shutdown(&self) {
        self.stop.store(true, Ordering::Release);
        if self.port != 0 {
            let _ = TcpStream::connect(("127.0.0.1", self.port));
        }
        self.claude_lock.remove_lock();
    }
}

#[must_use]
pub fn sanitize_context(mut req: IdeContextSyncRequest) -> IdeContextSyncRequest {
    // Canonicalize the workspace once, before taking the bridge state lock.
    // Readers can then match canonical hints without doing I/O under that lock.
    let root = req
        .project_root
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(canonical_or_trimmed);
    req.project_root.clone_from(&root);
    filter_context(req, path_filter(root.as_deref()))
}

fn filter_context(
    mut req: IdeContextSyncRequest,
    mut check: impl FnMut(&str) -> bool,
) -> IdeContextSyncRequest {
    if req.muted {
        req.active_file = None;
        req.selection = None;
        req.selected_text = None;
        req.open_tabs.clear();
        req.diagnostics.clear();
        return req;
    }

    // A file typically appears in the selection, tabs and many diagnostics.
    // Never share decisions across updates: a symlink can change between them.
    let mut decisions = HashMap::new();
    let mut blocked = |path: &str| {
        if let Some(&known) = decisions.get(path) {
            return known;
        }
        let decision = check(path);
        decisions.insert(path.to_owned(), decision);
        decision
    };
    let active_sensitive = req.active_file.as_deref().is_some_and(&mut blocked);
    if active_sensitive {
        req.active_file = None;
        req.selection = None;
        req.selected_text = None;
    }
    req.open_tabs.retain(|path| !blocked(path));
    req.diagnostics
        .retain(|item: &IdeDiagnosticItem| !blocked(&item.rel_path));
    req
}

struct ParsedHttpRequest {
    method: String,
    target: String,
    headers: HashMap<String, String>,
}

fn read_http_request(reader: &mut BufReader<TcpStream>) -> io::Result<Option<ParsedHttpRequest>> {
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

fn extract_workspace_hint(req: &ParsedHttpRequest) -> Option<String> {
    if let Some(hdr) = req
        .headers
        .get("x-aiter-project-root")
        .or_else(|| req.headers.get("x-claude-code-workspace"))
    {
        if !hdr.trim().is_empty() {
            return Some(hdr.trim().to_string());
        }
    }
    if let Some((_, qs)) = req.target.split_once('?') {
        for pair in qs.split('&') {
            if let Some(val) = pair
                .strip_prefix("workspace=")
                .or_else(|| pair.strip_prefix("project="))
            {
                let decoded = crate::services::platform::percent_decode_utf8(val);
                if !decoded.trim().is_empty() {
                    return Some(decoded.trim().to_string());
                }
            }
        }
    }
    None
}

fn handle_client(
    stream: TcpStream,
    sink: &Arc<dyn IdeBridgeEventSink>,
    token: &str,
    state: &Arc<Mutex<IdeBridgeState>>,
    stop: &Arc<AtomicBool>,
) -> io::Result<()> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let mut reader = BufReader::new(stream);
    let Some(req) = read_http_request(&mut reader)? else {
        return Ok(());
    };
    if !is_authorized(&req, token) {
        reader.get_mut().write_all(
            b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        )?;
        return reader.get_mut().flush();
    }
    let workspace_hint = extract_workspace_hint(&req);

    let is_ws = req
        .headers
        .get("upgrade")
        .is_some_and(|v| v.eq_ignore_ascii_case("websocket"));
    if is_ws {
        let Some(key) = req.headers.get("sec-websocket-key") else {
            reader.get_mut().write_all(
                b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            )?;
            return reader.get_mut().flush();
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
        reader.get_mut().write_all(resp.as_bytes())?;
        reader.get_mut().flush()?;
        return run_ws_loop(&mut reader, workspace_hint.as_deref(), sink, state, stop);
    }

    let path = req.target.split('?').next().unwrap_or("");
    if req.method == "GET" && path == "/context" {
        let workspace_hint = workspace_hint.as_deref().map(canonical_or_trimmed);
        let ctx = state
            .lock()
            .ok()
            .and_then(|g| g.resolve_context(workspace_hint.as_deref()).cloned())
            .unwrap_or_default();
        let body = serde_json::to_string(&ctx).unwrap_or_else(|_| "{}".to_string());
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        reader.get_mut().write_all(resp.as_bytes())?;
        return reader.get_mut().flush();
    }

    reader
        .get_mut()
        .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")?;
    reader.get_mut().flush()
}

fn run_ws_loop(
    reader: &mut BufReader<TcpStream>,
    workspace_hint: Option<&str>,
    sink: &Arc<dyn IdeBridgeEventSink>,
    state: &Arc<Mutex<IdeBridgeState>>,
    stop: &Arc<AtomicBool>,
) -> io::Result<()> {
    let idle = Duration::from_millis(250);
    let frame_timeout = Duration::from_secs(5);
    while !stop.load(Ordering::Acquire) {
        match ws::read_ws_frame(reader, idle, frame_timeout) {
            Ok(Some((8, _)) | None) => {
                let _ = ws::write_ws_frame(reader.get_mut(), 8, &[]);
                break;
            }
            Ok(Some((9, payload))) => {
                ws::write_ws_frame(reader.get_mut(), 10, &payload)?;
            }
            Ok(Some((1, payload))) => {
                if let Ok(text) = std::str::from_utf8(&payload) {
                    if let Some(reply) = handle_jsonrpc_message_scoped(
                        text,
                        workspace_hint,
                        state,
                        |target_lbl, event| {
                            sink.emit_action(target_lbl, event);
                        },
                    ) {
                        ws::write_ws_frame(reader.get_mut(), 1, reply.as_bytes())?;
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

pub fn handle_jsonrpc_message<F>(
    raw: &str,
    state: &Arc<Mutex<IdeBridgeState>>,
    mut emit_action: F,
) -> Option<String>
where
    F: FnMut(IdeBridgeActionEvent),
{
    handle_jsonrpc_message_scoped(raw, None, state, |_lbl, ev| emit_action(ev))
}

pub fn handle_jsonrpc_message_scoped<F>(
    raw: &str,
    workspace_hint: Option<&str>,
    state: &Arc<Mutex<IdeBridgeState>>,
    emit_action: F,
) -> Option<String>
where
    F: FnOnce(Option<&str>, IdeBridgeActionEvent),
{
    let msg: Value = serde_json::from_str(raw.trim()).ok()?;
    let id = msg.get("id").cloned();
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
    let params = msg.get("params").cloned().unwrap_or(Value::Null);

    let result = match method {
        "initialize" => json!({
            "protocolVersion": "2024-11-05",
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "aiter-ide-bridge", "version": env!("CARGO_PKG_VERSION") }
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
        "tools/call" => dispatch_tool_call(&params, workspace_hint, state, emit_action),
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
    workspace_hint: Option<&str>,
    state: &Arc<Mutex<IdeBridgeState>>,
    emit_action: F,
) -> Value
where
    F: FnOnce(Option<&str>, IdeBridgeActionEvent),
{
    let name = params.get("name").and_then(Value::as_str).unwrap_or("");
    let args = params.get("arguments").cloned().unwrap_or(Value::Null);
    let hint = workspace_hint.map(canonical_or_trimmed);
    let ctx = state
        .lock()
        .ok()
        .and_then(|g| g.resolve_context(hint.as_deref()).cloned())
        .unwrap_or_default();
    let routed_label = (!ctx.window_label.is_empty()).then_some(ctx.window_label.as_str());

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
            if path.is_empty()
                || path.contains("..")
                || path_filter(ctx.project_root.as_deref())(&path)
            {
                json!({ "ok": false, "error": "rejected path" })
            } else {
                let target_lbl = routed_label.map(str::to_owned).or_else(|| {
                    let hint = canonical_or_trimmed(&path);
                    state
                        .lock()
                        .ok()
                        .and_then(|g| g.resolve_window_label(Some(&hint)))
                });
                emit_action(
                    target_lbl.as_deref(),
                    IdeBridgeActionEvent {
                        action: "openFile".to_string(),
                        path: path.clone(),
                        line,
                    },
                );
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
            if path.is_empty()
                || path.contains("..")
                || path_filter(ctx.project_root.as_deref())(&path)
            {
                json!({ "ok": false, "error": "rejected path" })
            } else {
                let target_lbl = routed_label.map(str::to_owned).or_else(|| {
                    let hint = canonical_or_trimmed(&path);
                    state
                        .lock()
                        .ok()
                        .and_then(|g| g.resolve_window_label(Some(&hint)))
                });
                emit_action(
                    target_lbl.as_deref(),
                    IdeBridgeActionEvent {
                        action: "openDiff".to_string(),
                        path: path.clone(),
                        line: None,
                    },
                );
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
mod tests;
