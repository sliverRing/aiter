use std::io::BufReader;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use crate::error::{AppError, ErrorCode};
use crate::services::db::mcp::{call_db_mcp_tool, db_tool_definitions, McpScope};
use crate::services::db::DbManager;
use crate::services::omni::client::{send_omni_request, OmniCallContext};
use crate::services::omni::mcp_tools::{
    omni_tool_definitions, OMNI_MCP_INSTRUCTIONS, OMNI_TOOL_NAMES,
};
use crate::services::platform::secret_store::default_secret_store;
use crate::services::ssh_service::SshHostService;
use crate::services::ssh_tunnel::SshTunnelManager;

const OMNI_TOOL_TIMEOUT: Duration = crate::services::omni::OMNI_CALL_TIMEOUT;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct McpProfile {
    omni: bool,
    database: Option<McpScope>,
}

impl McpProfile {
    pub fn database(scope: McpScope) -> Self {
        Self {
            omni: false,
            database: Some(scope),
        }
    }
}

pub fn parse_mcp_runtime_args(args: &[String]) -> Result<(McpProfile, OmniCallContext), AppError> {
    let invalid = || {
        AppError::new(
            ErrorCode::InvalidInput,
            "Invalid or conflicting MCP arguments",
        )
    };
    let mut db = None;
    let mut omni = false;
    let mut pane = None;
    let mut window = None;
    let mut require_ctx = false;
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        let (flag, inline) = arg
            .split_once('=')
            .map_or((arg.as_str(), None), |(k, v)| (k, Some(v)));
        let mut value = || {
            inline
                .or_else(|| iter.next().map(String::as_str))
                .map(str::trim)
                .filter(|v| !v.is_empty() && !v.starts_with("--"))
                .ok_or_else(invalid)
        };
        match flag {
            "--project-root" if db.is_none() => {
                let root = value()?;
                if !std::path::Path::new(root).is_absolute() {
                    return Err(invalid());
                }
                db = Some(McpScope::Project(
                    crate::services::db::connections::normalize_scope_path(root),
                ));
            }
            "--workbench" if db.is_none() && inline.is_none() => db = Some(McpScope::Workbench),
            "--omni" if inline.is_none() => omni = true,
            "--require-aiter-context" if inline.is_none() => require_ctx = true,
            "--pane" => pane = Some(value()?.to_string()),
            "--window" => window = Some(value()?.to_string()),
            _ => return Err(invalid()),
        }
    }
    // An unscoped launch never grants database access. Only an explicit project
    // may be combined with the terminal workbench.
    let profile = match db {
        Some(scope) if !omni => McpProfile::database(scope),
        Some(McpScope::Workbench) => return Err(invalid()),
        database => McpProfile {
            omni: true,
            database,
        },
    };
    let mut ctx = OmniCallContext::from_env_and_overrides(window, pane);
    ctx.require_aiter_context = require_ctx;
    Ok((profile, ctx))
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
        Some("2025-03-26") => "2025-03-26",
        _ => "2025-06-18",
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
        other => return Err((-32002, format!("Unknown resource URI: {other}"))),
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

fn initialization(params: &Value, omni: bool) -> Value {
    let mut result = json!({
        "protocolVersion":negotiate_protocol_version(params),
        "capabilities":{"tools":{}},
        "serverInfo":{"name":"aiter-mcp","version":env!("CARGO_PKG_VERSION")}
    });
    if omni {
        result["capabilities"]["resources"] = json!({});
        result["instructions"] = json!(OMNI_MCP_INSTRUCTIONS);
    }
    result
}

fn execute_mcp_method<F>(
    mgr: &DbManager,
    scope: &McpProfile,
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
    if !scope.omni && method.starts_with("resources/") {
        return Err((-32601, format!("Method not found: {method}")));
    }
    if scope.omni
        && matches!(
            method,
            "initialize"
                | "tools/list"
                | "tools/call"
                | "resources/list"
                | "resources/read"
                | "resources/templates/list"
        )
        && !is_aiter_context_active(call_ctx, &omni_caller)
    {
        return match method {
            "initialize" => Ok(initialization(params, false)),
            "tools/list" => Ok(json!({ "tools": [] })),
            "resources/list" => Ok(json!({ "resources": [] })),
            "resources/templates/list" => Ok(json!({ "resourceTemplates": [] })),
            "resources/read" => Err((-32002, "Resource unavailable outside Aiter context".into())),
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
        "initialize" => Ok(initialization(params, scope.omni)),
        "tools/list" => {
            let mut tools = scope
                .database
                .as_ref()
                .map_or_else(Vec::new, |_| db_tool_definitions());
            if scope.omni {
                tools.extend(omni_tool_definitions());
            }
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
            let tool_name = params
                .get("name")
                .and_then(Value::as_str)
                .filter(|name| !name.trim().is_empty())
                .ok_or_else(|| (-32602, "Tool name is required".into()))?;
            if params
                .get("arguments")
                .is_some_and(|args| !args.is_object())
            {
                return Err((-32602, "Tool arguments must be an object".into()));
            }
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            if scope.omni && OMNI_TOOL_NAMES.contains(&tool_name) {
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
            } else if let Some(db) = &scope.database {
                call_db_mcp_tool(mgr, db, tool_name, &args)
            } else {
                Err((-32602, format!("Unknown tool: {tool_name}")))
            }
        }
        _ => Err((-32601, format!("Method not found: {method}"))),
    }
}

#[cfg(test)]
pub fn handle_unified_mcp_request<F>(
    mgr: &DbManager,
    scope: &McpProfile,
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

#[path = "mcp_stdio.rs"]
mod stdio;
pub(super) use stdio::run_unified_stdio_server_with_io;

pub fn run_unified_stdio_server(data_dir: PathBuf, args: &[String]) -> Result<(), AppError> {
    let (scope, call_ctx) = parse_mcp_runtime_args(args)?;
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
        |action, tool_args, ctx| {
            send_omni_request(
                action,
                tool_args,
                ctx,
                if action == "omni_cancel_request" {
                    Duration::from_secs(2)
                } else {
                    OMNI_TOOL_TIMEOUT
                },
            )
        },
        BufReader::new(stdin.lock()),
        stdout,
    )
}
