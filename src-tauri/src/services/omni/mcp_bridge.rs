use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use crate::error::{AppError, ErrorCode};
use crate::services::db::mcp::{
    call_db_mcp_tool, db_tool_definitions, parse_mcp_cli_args, McpScope,
};
use crate::services::db::DbManager;
use crate::services::omni::client::{send_omni_request, OmniCallContext};
use crate::services::platform::secret_store::default_secret_store;
use crate::services::ssh_service::SshHostService;
use crate::services::ssh_tunnel::SshTunnelManager;

const OMNI_TOOL_TIMEOUT: Duration = Duration::from_secs(610);

const OMNI_TOOL_NAMES: &[&str] = &[
    "omni_whoami",
    "omni_workspace_snapshot",
    "omni_pane_read",
    "omni_context_inspect",
    "omni_window_control",
    "omni_tab_control",
    "omni_pane_spawn",
    "omni_pane_close",
    "omni_pane_send",
    "omni_pane_wait",
    "omni_glass_control",
    "omni_ui_ask",
    "omni_ui_review",
    "omni_ui_notify",
];

#[must_use]
pub fn parse_mcp_runtime_args(args: &[String]) -> (McpScope, OmniCallContext) {
    let scope = parse_mcp_cli_args(args);
    let mut pane: Option<String> = None;
    let mut window: Option<String> = None;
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
        }
        idx += 1;
    }
    (scope, OmniCallContext::from_env_and_overrides(window, pane))
}

fn omni_observe_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "omni_whoami",
            "description": "Identify the caller's own Aiter window, workspace kind, project root, tab, pane, PTY, preset, live cwd, worktree branch, and registered role.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }),
        json!({
            "name": "omni_workspace_snapshot",
            "description": "Inspect open Aiter windows, tabs, split layouts, panes, PIDs, live cwds, exit codes, listening ports, and right-hand Glass panel state.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "windowLabel": { "type": "string" },
                    "includeAllWindows": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "omni_pane_read",
            "description": "Read clean ANSI-stripped output lines from a terminal pane with incremental cursor pagination and optional grep filter.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "paneId": { "type": "string" },
                    "tailLines": { "type": "integer", "minimum": 1, "maximum": 500 },
                    "sinceCursor": { "type": "integer", "minimum": 0 },
                    "grep": { "type": "string" }
                },
                "required": ["paneId"]
            }
        }),
        json!({
            "name": "omni_context_inspect",
            "description": "Inspect active Glass file, editor selection, LSP diagnostics, and Git repository status summary for a workspace window.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "windowLabel": { "type": "string" },
                    "includeDiagnostics": { "type": "boolean" },
                    "includeGit": { "type": "boolean" }
                }
            }
        }),
    ]
}

fn omni_act_pane_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "omni_pane_spawn",
            "description": "Split a new terminal pane (optionally creating an isolated git worktree) and launch a preset CLI or shell.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "windowLabel": { "type": "string" },
                    "targetPaneId": { "type": "string" },
                    "direction": { "type": "string", "enum": ["horizontal", "vertical"] },
                    "presetId": { "type": "string" },
                    "cwd": { "type": "string" },
                    "worktreeBranch": { "type": "string" },
                    "role": { "type": "string" },
                    "initialPrompt": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "omni_pane_close",
            "description": "Close a terminal pane (and reclaim its slot when its shell/process has exited). Closing an active running pane triggers interactive L2 confirmation; prod panes are blocked.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "paneId": { "type": "string" }
                },
                "required": ["paneId"]
            }
        }),
        json!({
            "name": "omni_pane_send",
            "description": "Send bracketed-paste text or a control signal (SIGINT, EOF, SIGTSTP) to an unlocked non-production terminal pane. Returns the pre-send `cursor` for seamless `omni_pane_wait`.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "paneId": { "type": "string" },
                    "text": { "type": "string" },
                    "submit": { "type": "boolean" },
                    "bracketedPaste": { "type": "boolean" },
                    "signal": { "type": "string", "enum": ["SIGINT", "EOF", "SIGQUIT", "SIGTSTP"] }
                },
                "required": ["paneId"]
            }
        }),
        json!({
            "name": "omni_pane_wait",
            "description": "Wait until a terminal pane becomes idle, waits for prompt input, exits, or prints a matching output pattern.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "paneId": { "type": "string" },
                    "until": { "type": "string", "enum": ["idle", "waiting", "exited", "pattern"] },
                    "pattern": { "type": "string" },
                    "sinceCursor": { "type": "integer", "minimum": 0 },
                    "timeoutSec": { "type": "integer", "minimum": 1, "maximum": 120 }
                },
                "required": ["paneId"]
            }
        }),
    ]
}

fn omni_act_tool_definitions() -> Vec<Value> {
    let mut tools = vec![
        json!({
            "name": "omni_window_control",
            "description": "Focus a workspace window or switch the left sidebar view (tree, changes, search, database).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["focus", "sidebar", "open"] },
                    "windowLabel": { "type": "string" },
                    "sidebarTab": { "type": "string", "enum": ["tree", "git", "changes", "search", "db", "database"] }
                },
                "required": ["action"]
            }
        }),
        json!({
            "name": "omni_tab_control",
            "description": "Create, switch, rename, or close a workspace tab inside the caller's window.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["create", "switch", "rename", "close"] },
                    "windowLabel": { "type": "string" },
                    "tabId": { "type": "string" },
                    "title": { "type": "string" },
                    "presetId": { "type": "string" }
                },
                "required": ["action"]
            }
        }),
        json!({
            "name": "omni_glass_control",
            "description": "Control the right-hand Glass panel to open files/lines, inspect diffs, preview Markdown/Mermaid documents, or switch presentation mode.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["open", "diff", "preview", "mode"] },
                    "windowLabel": { "type": "string" },
                    "path": { "type": "string" },
                    "startLine": { "type": "integer", "minimum": 1 },
                    "endLine": { "type": "integer", "minimum": 1 },
                    "baseRef": { "type": "string" },
                    "title": { "type": "string" },
                    "markdown": { "type": "string" },
                    "presentation": { "type": "string", "enum": ["overlay", "pinned", "expanded", "close"] }
                },
                "required": ["action"]
            }
        }),
    ];
    tools.extend(omni_act_pane_tool_definitions());
    tools
}

fn omni_ui_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "omni_ui_ask",
            "description": "Ask the user an interactive confirm, choice, or text-input question inside a terminal pane header strip and block until answered or timed out (up to 600s).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": { "type": "string" },
                    "body": { "type": "string" },
                    "kind": { "type": "string", "enum": ["confirm", "choice", "text_input"] },
                    "options": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": { "type": "string" },
                                "label": { "type": "string" },
                                "description": { "type": "string" },
                                "destructive": { "type": "boolean" }
                            },
                            "required": ["id", "label"]
                        }
                    },
                    "defaultOptionId": { "type": "string" },
                    "allowFreeText": { "type": "boolean" },
                    "paneId": { "type": "string" },
                    "windowLabel": { "type": "string" },
                    "timeoutSec": { "type": "integer", "minimum": 5, "maximum": 600 }
                },
                "required": ["title"]
            }
        }),
        json!({
            "name": "omni_ui_review",
            "description": "Open a file or diff in the right-hand Glass panel for structured human review (approve / request changes + line comments) and block until submitted.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "baseRef": { "type": "string" },
                    "summary": { "type": "string" },
                    "diffMode": { "type": "boolean" },
                    "windowLabel": { "type": "string" },
                    "timeoutSec": { "type": "integer", "minimum": 5, "maximum": 600 }
                },
                "required": ["path"]
            }
        }),
        json!({
            "name": "omni_ui_notify",
            "description": "Show a non-blocking Toast notification inside an Aiter window (with optional OS notification).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": { "type": "string" },
                    "body": { "type": "string" },
                    "level": { "type": "string", "enum": ["info", "success", "warning", "error"] },
                    "paneId": { "type": "string" },
                    "windowLabel": { "type": "string" },
                    "osNotify": { "type": "boolean" }
                },
                "required": ["title"]
            }
        }),
    ]
}

#[must_use]
pub fn omni_tool_definitions() -> Vec<Value> {
    let mut tools = omni_observe_tool_definitions();
    tools.extend(omni_act_tool_definitions());
    tools.extend(omni_ui_tool_definitions());
    tools
}

fn format_mcp_tool_text(val: &Value, is_error: bool) -> Value {
    let text = serde_json::to_string_pretty(val).unwrap_or_default();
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

pub fn handle_unified_mcp_request<F>(
    mgr: &DbManager,
    scope: &McpScope,
    call_ctx: &OmniCallContext,
    omni_caller: F,
    line: &str,
) -> Option<Value>
where
    F: FnOnce(&str, Value, &OmniCallContext) -> Result<Value, String>,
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
    let id = req.get("id").cloned();
    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

    let req_id = id?;

    let result: Result<Value, (i32, String)> = match method {
        "initialize" => Ok(json!({
            "protocolVersion": "2024-11-05",
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "aiter-mcp", "version": env!("CARGO_PKG_VERSION") }
        })),
        "ping" => Ok(json!({})),
        "tools/list" => {
            let mut tools = db_tool_definitions();
            tools.extend(omni_tool_definitions());
            Ok(json!({ "tools": tools }))
        }
        "tools/call" => {
            let tool_name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            if OMNI_TOOL_NAMES.contains(&tool_name) {
                match omni_caller(tool_name, args, call_ctx) {
                    Ok(val) => Ok(format_mcp_tool_text(&val, false)),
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
    };

    Some(match result {
        Ok(val) => json!({ "jsonrpc": "2.0", "id": req_id, "result": val }),
        Err((code, message)) => {
            json!({ "jsonrpc": "2.0", "id": req_id, "error": { "code": code, "message": message } })
        }
    })
}

pub fn run_unified_stdio_server(data_dir: PathBuf, args: &[String]) -> Result<(), AppError> {
    let (scope, call_ctx) = parse_mcp_runtime_args(args);
    let secrets = default_secret_store();
    let ssh = Arc::new(SshHostService::new(data_dir.clone(), Arc::clone(&secrets)));
    let tunnels = Arc::new(SshTunnelManager::new(ssh));
    let env_svc = Arc::new(crate::services::env_probe::EnvService::new());
    let mgr = DbManager::new(data_dir, secrets, tunnels).with_env_service(env_svc);

    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    let mut out = stdout.lock();
    for line_res in BufReader::new(stdin.lock()).lines() {
        let line = line_res.map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let resp = handle_unified_mcp_request(
            &mgr,
            &scope,
            &call_ctx,
            |action, tool_args, ctx| send_omni_request(action, tool_args, ctx, OMNI_TOOL_TIMEOUT),
            trimmed,
        );
        if let Some(payload) = resp {
            let serialized = serde_json::to_string(&payload)
                .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?;
            writeln!(out, "{serialized}")
                .and_then(|()| out.flush())
                .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?;
        }
    }
    mgr.disconnect_all();
    Ok(())
}
