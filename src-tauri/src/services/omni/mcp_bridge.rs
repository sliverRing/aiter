use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::Duration;

use serde_json::{json, Value};
use uuid::Uuid;

use crate::error::{AppError, ErrorCode};
use crate::services::db::mcp::{
    call_db_mcp_tool, db_tool_definitions, parse_mcp_cli_args, McpScope,
};
use crate::services::db::DbManager;
use crate::services::omni::client::{send_omni_request, OmniCallContext};
use crate::services::omni::mcp_tools::{
    omni_tool_definitions, OMNI_MCP_INSTRUCTIONS, OMNI_TOOL_NAMES,
};
use crate::services::platform::secret_store::default_secret_store;
use crate::services::ssh_service::SshHostService;
use crate::services::ssh_tunnel::SshTunnelManager;

const OMNI_TOOL_TIMEOUT: Duration = Duration::from_secs(610);
const MAX_CONCURRENT_MCP_WORKERS: usize = 16;

#[must_use]
pub fn parse_mcp_runtime_args(args: &[String]) -> (McpScope, OmniCallContext) {
    let scope = parse_mcp_cli_args(args);
    let mut pane: Option<String> = None;
    let mut window: Option<String> = None;
    let mut require_ctx = false;
    let mut idx = 0;
    while idx < args.len() {
        let arg = args[idx].as_str();
        if arg == "--pane" {
            if let Some(val) = args.get(idx + 1).filter(|s| !s.trim().is_empty()) {
                pane = Some(val.clone());
                idx += 1;
            }
        } else if let Some(val) = arg.strip_prefix("--pane=").filter(|s| !s.trim().is_empty()) {
            pane = Some(val.to_string());
        } else if arg == "--window" {
            if let Some(val) = args.get(idx + 1).filter(|s| !s.trim().is_empty()) {
                window = Some(val.clone());
                idx += 1;
            }
        } else if let Some(val) = arg
            .strip_prefix("--window=")
            .filter(|s| !s.trim().is_empty())
        {
            window = Some(val.to_string());
        } else if arg == "--require-aiter-context" {
            require_ctx = true;
        }
        idx += 1;
    }
    let mut ctx = OmniCallContext::from_env_and_overrides(window, pane);
    ctx.require_aiter_context = require_ctx;
    (scope, ctx)
}

fn is_prunable_empty_array_key(key: Option<&str>) -> bool {
    matches!(
        key,
        Some(
            "activePorts"
                | "detectedPorts"
                | "diagnostics"
                | "capabilities"
                | "changedFiles"
                | "gitChangedPaths"
                | "paths"
                | "globs"
                | "lineComments"
                | "recentCommands"
                | "availablePresets"
        )
    )
}

fn compact_json_value(val: &mut Value, key_name: Option<&str>) -> bool {
    match val {
        Value::Null => false,
        Value::Array(items) => {
            items.retain_mut(|item| compact_json_value(item, None));
            !(items.is_empty() && is_prunable_empty_array_key(key_name))
        }
        Value::Object(map) => {
            let mut next = serde_json::Map::with_capacity(map.len());
            for (k, mut v) in std::mem::take(map) {
                if compact_json_value(&mut v, Some(k.as_str())) {
                    next.insert(k, v);
                }
            }
            *map = next;
            true
        }
        _ => true,
    }
}

fn format_mcp_tool_text(mut val: Value, is_error: bool) -> Value {
    if !is_error {
        let _ = compact_json_value(&mut val, None);
    }
    let text = serde_json::to_string(&val).unwrap_or_default();
    if is_error {
        json!({
            "isError": true,
            "content": [{ "type": "text", "text": text }]
        })
    } else {
        json!({
            "content": [{ "type": "text", "text": text }]
        })
    }
}

fn negotiate_protocol_version(params: &Value) -> &str {
    match params.get("protocolVersion").and_then(Value::as_str) {
        Some("2024-11-05") => "2024-11-05",
        Some("2025-06-18") => "2025-06-18",
        _ => "2025-03-26",
    }
}

fn request_id_key(id: &Value) -> String {
    match id {
        Value::String(s) => format!("s:{s}"),
        Value::Number(n) => format!("n:{n}"),
        other => other.to_string(),
    }
}

fn build_jsonrpc_result(req_id: &Value, result: Result<Value, (i32, String)>) -> Value {
    match result {
        Ok(val) => json!({ "jsonrpc": "2.0", "id": req_id, "result": val }),
        Err((code, message)) => {
            json!({ "jsonrpc": "2.0", "id": req_id, "error": { "code": code, "message": message } })
        }
    }
}

fn is_aiter_context_active<F>(call_ctx: &OmniCallContext, omni_caller: &F) -> bool
where
    F: Fn(&str, Value, &OmniCallContext) -> Result<Value, String>,
{
    if !call_ctx.require_aiter_context {
        return true;
    }
    if call_ctx.caller_pane_id.is_some() || call_ctx.caller_window.is_some() {
        return true;
    }
    omni_caller(
        "omni_whoami",
        json!({ "strictCallerMatch": true }),
        call_ctx,
    )
    .is_ok()
}

fn omni_resource_definitions() -> Vec<Value> {
    vec![
        json!({
            "uri": "aiter://self/identity",
            "name": "Caller Identity",
            "description": "Current Aiter window, pane, workspace root, preset, role, held leases, and available presets.",
            "mimeType": "application/json"
        }),
        json!({
            "uri": "aiter://window/snapshot",
            "name": "Current Window Snapshot",
            "description": "Live snapshot of tabs, split panes, PIDs, listening ports, and Glass state for the caller's window.",
            "mimeType": "application/json"
        }),
        json!({
            "uri": "aiter://window/board",
            "name": "Window Task Board",
            "description": "Shared multi-agent task board entries for the current workspace window.",
            "mimeType": "application/json"
        }),
        json!({
            "uri": "aiter://window/shared-context",
            "name": "Window Shared Context",
            "description": "Key-value shared blackboard entries scoped to the current workspace window.",
            "mimeType": "application/json"
        }),
        json!({
            "uri": "aiter://window/presets",
            "name": "Available CLI Presets",
            "description": "Configured and installed terminal/CLI presets available in Aiter.",
            "mimeType": "application/json"
        }),
    ]
}

fn read_aiter_resource<F>(
    uri: &str,
    call_ctx: &OmniCallContext,
    omni_caller: &F,
) -> Result<Value, (i32, String)>
where
    F: Fn(&str, Value, &OmniCallContext) -> Result<Value, String>,
{
    let (action, args) = match uri {
        "aiter://self/identity" => ("omni_whoami", json!({})),
        "aiter://window/snapshot" => (
            "omni_workspace_snapshot",
            json!({ "includeAllWindows": false }),
        ),
        "aiter://window/board" => ("omni_board_task", json!({ "action": "list" })),
        "aiter://window/shared-context" => ("omni_shared_context", json!({ "action": "list" })),
        "aiter://window/presets" => ("omni_list_presets", json!({})),
        other => return Err((-32602, format!("Unknown resource URI: {other}"))),
    };
    let mut val = omni_caller(action, args, call_ctx).map_err(|e| (-32000, e))?;
    let _ = compact_json_value(&mut val, None);
    let text = serde_json::to_string(&val).unwrap_or_default();
    Ok(json!({
        "contents": [{
            "uri": uri,
            "mimeType": "application/json",
            "text": text
        }]
    }))
}

fn execute_mcp_method<F>(
    mgr: &DbManager,
    scope: &McpScope,
    call_ctx: &OmniCallContext,
    omni_caller: F,
    method: &str,
    params: &Value,
    req_id: &Value,
) -> Result<Value, (i32, String)>
where
    F: Fn(&str, Value, &OmniCallContext) -> Result<Value, String>,
{
    if method == "ping" {
        return Ok(json!({}));
    }
    if matches!(
        method,
        "initialize"
            | "tools/list"
            | "tools/call"
            | "resources/list"
            | "resources/read"
            | "resources/templates/list"
    ) && !is_aiter_context_active(call_ctx, &omni_caller)
    {
        return match method {
            "initialize" => Ok(json!({
                "protocolVersion": negotiate_protocol_version(params),
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "aiter-mcp", "version": env!("CARGO_PKG_VERSION") }
            })),
            "tools/list" => Ok(json!({ "tools": [] })),
            "resources/list" => Ok(json!({ "resources": [] })),
            "resources/templates/list" => Ok(json!({ "resourceTemplates": [] })),
            _ => Ok(json!({
                "isError": true,
                "content": [{
                    "type": "text",
                    "text": "OUTSIDE_AITER_CONTEXT: This aiter-mcp instance is only active inside an Aiter terminal pane."
                }]
            })),
        };
    }

    match method {
        "initialize" => Ok(json!({
            "protocolVersion": negotiate_protocol_version(params),
            "capabilities": { "tools": {}, "resources": {} },
            "serverInfo": { "name": "aiter-mcp", "version": env!("CARGO_PKG_VERSION") },
            "instructions": OMNI_MCP_INSTRUCTIONS
        })),
        "tools/list" => {
            let mut tools = db_tool_definitions();
            tools.extend(omni_tool_definitions());
            Ok(json!({ "tools": tools }))
        }
        "resources/list" => Ok(json!({ "resources": omni_resource_definitions() })),
        "resources/templates/list" => Ok(json!({ "resourceTemplates": [] })),
        "resources/read" => {
            let uri = params
                .get("uri")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| (-32602, "uri is required".to_string()))?;
            read_aiter_resource(uri, call_ctx, &omni_caller)
        }
        "tools/call" => {
            let tool_name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            if OMNI_TOOL_NAMES.contains(&tool_name) {
                let mut scoped_ctx = call_ctx.clone();
                if scoped_ctx.mcp_request_id.is_none() {
                    scoped_ctx.mcp_request_id = Some(format!("mcp:{}", request_id_key(req_id)));
                }
                match omni_caller(tool_name, args, &scoped_ctx) {
                    Ok(val) => Ok(format_mcp_tool_text(val, false)),
                    Err(err_msg) => Ok(json!({
                        "isError": true,
                        "content": [{ "type": "text", "text": err_msg }]
                    })),
                }
            } else {
                call_db_mcp_tool(mgr, scope, tool_name, &args)
            }
        }
        _ => Err((-32601, format!("Method not found: {method}"))),
    }
}

pub fn handle_unified_mcp_request<F>(
    mgr: &DbManager,
    scope: &McpScope,
    call_ctx: &OmniCallContext,
    omni_caller: F,
    line: &str,
) -> Option<Value>
where
    F: Fn(&str, Value, &OmniCallContext) -> Result<Value, String>,
{
    let req: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(e) => {
            return Some(json!({
                "jsonrpc": "2.0",
                "id": Value::Null,
                "error": { "code": -32700, "message": format!("Parse error: {e}") }
            }));
        }
    };
    let req_id = req.get("id")?.clone();
    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));
    let res = execute_mcp_method(mgr, scope, call_ctx, omni_caller, method, &params, &req_id);
    Some(build_jsonrpc_result(&req_id, res))
}

struct WorkerPoolState {
    active: Mutex<usize>,
    cv: Condvar,
}

impl WorkerPoolState {
    fn new() -> Self {
        Self {
            active: Mutex::new(0),
            cv: Condvar::new(),
        }
    }

    fn try_acquire(&self) -> bool {
        let Ok(mut guard) = self.active.lock() else {
            return false;
        };
        if *guard >= MAX_CONCURRENT_MCP_WORKERS {
            return false;
        }
        *guard += 1;
        true
    }

    fn release(&self) {
        if let Ok(mut guard) = self.active.lock() {
            *guard = guard.saturating_sub(1);
            self.cv.notify_all();
        }
    }

    fn wait_idle_up_to(&self, timeout: Duration) {
        let Ok(mut guard) = self.active.lock() else {
            return;
        };
        let deadline = std::time::Instant::now() + timeout;
        while *guard > 0 {
            let rem = deadline.saturating_duration_since(std::time::Instant::now());
            if rem.is_zero() {
                break;
            }
            let Ok((next, wait_res)) = self.cv.wait_timeout(guard, rem) else {
                break;
            };
            guard = next;
            if wait_res.timed_out() && *guard > 0 {
                break;
            }
        }
    }
}

fn write_jsonrpc_line(
    writer: &Mutex<Box<dyn Write + Send>>,
    payload: &Value,
) -> Result<(), AppError> {
    let serialized = serde_json::to_string(payload)
        .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?;
    let mut guard = writer
        .lock()
        .map_err(|_| AppError::new(ErrorCode::InternalError, "stdout writer lock poisoned"))?;
    writeln!(guard, "{serialized}")
        .and_then(|()| guard.flush())
        .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))
}

type InFlightCancelMap = Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>;

struct StdioRuntime<F> {
    mgr: Arc<DbManager>,
    scope: Arc<McpScope>,
    call_ctx: Arc<OmniCallContext>,
    caller: Arc<F>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    in_flight: InFlightCancelMap,
    pool: Arc<WorkerPoolState>,
    session_tag: String,
}

impl<F> Clone for StdioRuntime<F> {
    fn clone(&self) -> Self {
        Self {
            mgr: Arc::clone(&self.mgr),
            scope: Arc::clone(&self.scope),
            call_ctx: Arc::clone(&self.call_ctx),
            caller: Arc::clone(&self.caller),
            writer: Arc::clone(&self.writer),
            in_flight: Arc::clone(&self.in_flight),
            pool: Arc::clone(&self.pool),
            session_tag: self.session_tag.clone(),
        }
    }
}

fn format_session_request_id(session_tag: &str, req_key: &str) -> String {
    format!("mcp:{session_tag}:{req_key}")
}

fn handle_cancel_notification<F>(rt: &StdioRuntime<F>, params: &Value)
where
    F: Fn(&str, Value, &OmniCallContext) -> Result<Value, String> + Send + Sync + 'static,
{
    let Some(cancel_id) = params.get("requestId") else {
        return;
    };
    let key = request_id_key(cancel_id);
    if let Ok(guard) = rt.in_flight.lock() {
        if let Some(flag) = guard.get(&key) {
            flag.store(true, Ordering::Release);
        }
    }
    let bg_caller = Arc::clone(&rt.caller);
    let bg_ctx = (*rt.call_ctx).clone();
    let ext_id = format_session_request_id(&rt.session_tag, &key);
    thread::spawn(move || {
        let _ = bg_caller(
            "omni_cancel_request",
            json!({ "externalRequestId": ext_id }),
            &bg_ctx,
        );
    });
}

fn spawn_tool_call_worker<F>(
    rt: &StdioRuntime<F>,
    req_id: Value,
    params: Value,
) -> Result<(), AppError>
where
    F: Fn(&str, Value, &OmniCallContext) -> Result<Value, String> + Send + Sync + 'static,
{
    if !rt.pool.try_acquire() {
        let busy = build_jsonrpc_result(
            &req_id,
            Err((
                -32000,
                "MCP worker limit (16) reached; cancel or wait for an in-flight call".to_string(),
            )),
        );
        return write_jsonrpc_line(&rt.writer, &busy);
    }

    let key = request_id_key(&req_id);
    let cancel_flag = Arc::new(AtomicBool::new(false));
    if let Ok(mut guard) = rt.in_flight.lock() {
        guard.insert(key.clone(), Arc::clone(&cancel_flag));
    }

    let worker_rt = rt.clone();
    thread::spawn(move || {
        let mut scoped_ctx = (*worker_rt.call_ctx).clone();
        if scoped_ctx.mcp_request_id.is_none() {
            scoped_ctx.mcp_request_id =
                Some(format_session_request_id(&worker_rt.session_tag, &key));
        }
        let res = execute_mcp_method(
            &worker_rt.mgr,
            &worker_rt.scope,
            &scoped_ctx,
            |action, tool_args, ctx| (worker_rt.caller)(action, tool_args, ctx),
            "tools/call",
            &params,
            &req_id,
        );
        if let Ok(mut guard) = worker_rt.in_flight.lock() {
            guard.remove(&key);
        }
        if !cancel_flag.load(Ordering::Acquire) {
            let _ = write_jsonrpc_line(&worker_rt.writer, &build_jsonrpc_result(&req_id, res));
        }
        worker_rt.pool.release();
    });
    Ok(())
}

pub fn run_unified_stdio_server_with_io<R, W, F>(
    mgr: &Arc<DbManager>,
    scope: &Arc<McpScope>,
    call_ctx: &Arc<OmniCallContext>,
    omni_caller: F,
    reader: R,
    writer: W,
) -> Result<(), AppError>
where
    R: BufRead,
    W: Write + Send + 'static,
    F: Fn(&str, Value, &OmniCallContext) -> Result<Value, String> + Send + Sync + 'static,
{
    let rt = StdioRuntime {
        mgr: Arc::clone(mgr),
        scope: Arc::clone(scope),
        call_ctx: Arc::clone(call_ctx),
        caller: Arc::new(omni_caller),
        writer: Arc::new(Mutex::new(Box::new(writer))),
        in_flight: Arc::new(Mutex::new(HashMap::new())),
        pool: Arc::new(WorkerPoolState::new()),
        session_tag: Uuid::new_v4().simple().to_string()[..8].to_string(),
    };

    for line_res in reader.lines() {
        let line = line_res.map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(e) => {
                let err = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32700, "message": format!("Parse error: {e}") }
                });
                write_jsonrpc_line(&rt.writer, &err)?;
                continue;
            }
        };

        let method = req.get("method").and_then(Value::as_str).unwrap_or("");
        let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

        let Some(req_id) = req.get("id").cloned() else {
            if method == "notifications/cancelled" {
                handle_cancel_notification(&rt, &params);
            }
            continue;
        };

        if method != "tools/call" {
            let res = execute_mcp_method(
                &rt.mgr,
                &rt.scope,
                &rt.call_ctx,
                |action, tool_args, ctx| (rt.caller)(action, tool_args, ctx),
                method,
                &params,
                &req_id,
            );
            write_jsonrpc_line(&rt.writer, &build_jsonrpc_result(&req_id, res))?;
            continue;
        }

        spawn_tool_call_worker(&rt, req_id, params)?;
    }

    rt.pool.wait_idle_up_to(Duration::from_secs(5));
    rt.mgr.disconnect_all();
    Ok(())
}

pub fn run_unified_stdio_server(data_dir: PathBuf, args: &[String]) -> Result<(), AppError> {
    let (scope, call_ctx) = parse_mcp_runtime_args(args);
    let secrets = default_secret_store();
    let ssh = Arc::new(SshHostService::new(data_dir.clone(), Arc::clone(&secrets)));
    let tunnels = Arc::new(SshTunnelManager::new(ssh));
    let env_svc = Arc::new(crate::services::env_probe::EnvService::new());
    let mgr = Arc::new(DbManager::new(data_dir, secrets, tunnels).with_env_service(env_svc));

    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    run_unified_stdio_server_with_io(
        &mgr,
        &Arc::new(scope),
        &Arc::new(call_ctx),
        |action, tool_args, ctx| send_omni_request(action, tool_args, ctx, OMNI_TOOL_TIMEOUT),
        BufReader::new(stdin.lock()),
        stdout,
    )
}
