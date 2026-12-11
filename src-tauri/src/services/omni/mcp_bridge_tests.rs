use std::fs;
use std::io::Write as _;
use std::sync::Arc;

use serde_json::json;
use uuid::Uuid;

use super::mcp_bridge::{handle_unified_mcp_request, parse_mcp_runtime_args};
use crate::services::db::mcp::McpScope;
use crate::services::db::DbManager;
use crate::services::omni::client::OmniCallContext;
use crate::services::platform::secret_store::{InMemorySecretStore, SecretStore};
use crate::services::ssh_service::SshHostService;
use crate::services::ssh_tunnel::SshTunnelManager;

#[test]
fn unified_mcp_lists_fourteen_tools_and_routes_omni_vs_db_calls() -> Result<(), String> {
    let dir = std::env::temp_dir().join(format!("aiter-unified-mcp-{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let secrets: Arc<dyn SecretStore> = Arc::new(InMemorySecretStore::default());
    let ssh = Arc::new(SshHostService::new(dir.clone(), Arc::clone(&secrets)));
    let tunnels = Arc::new(SshTunnelManager::new(ssh));
    let mgr = DbManager::new(dir.clone(), secrets, tunnels);

    let (scope, ctx) = parse_mcp_runtime_args(&[
        "--workbench".to_string(),
        "--pane".to_string(),
        "pane-42".to_string(),
        "--window=win-main".to_string(),
    ]);
    assert_eq!(scope, McpScope::Workbench);
    assert_eq!(ctx.caller_pane_id.as_deref(), Some("pane-42"));
    assert_eq!(ctx.caller_window.as_deref(), Some("win-main"));

    let list_resp = handle_unified_mcp_request(
        &mgr,
        &scope,
        &ctx,
        |_, _, _| Ok(json!({})),
        r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#,
    )
    .ok_or("missing tools/list response")?;
    let tools = list_resp["result"]["tools"]
        .as_array()
        .ok_or("tools must be array")?;
    assert_eq!(tools.len(), 28);
    let names: Vec<&str> = tools.iter().filter_map(|t| t["name"].as_str()).collect();
    assert!(names.contains(&"omni_pane_close"));
    assert!(names.contains(&"omni_ui_ask"));
    assert!(names.contains(&"omni_ui_review"));
    assert!(names.contains(&"omni_ui_notify"));
    assert!(names.contains(&"omni_agent_register"));
    assert!(names.contains(&"omni_agent_send"));
    assert!(names.contains(&"omni_agent_inbox"));
    assert!(names.contains(&"omni_board_task"));
    assert!(names.contains(&"omni_file_lease"));
    let spawn_tool = tools
        .iter()
        .find(|t| t["name"] == "omni_pane_spawn")
        .ok_or("missing omni_pane_spawn")?;
    assert!(spawn_tool["inputSchema"]["properties"]["command"].is_object());
    assert!(spawn_tool["inputSchema"]["properties"]["waitUntil"].is_object());
    let send_tool = tools
        .iter()
        .find(|t| t["name"] == "omni_pane_send")
        .ok_or("missing omni_pane_send")?;
    assert!(send_tool["inputSchema"]["properties"]["waitUntil"].is_object());
    assert!(send_tool["inputSchema"]["properties"]["pattern"].is_object());
    let tab_tool = tools
        .iter()
        .find(|t| t["name"] == "omni_tab_control")
        .ok_or("missing omni_tab_control")?;
    assert!(tab_tool["inputSchema"]["properties"]["waitReady"].is_object());

    let omni_ok = handle_unified_mcp_request(
        &mgr,
        &scope,
        &OmniCallContext {
            caller_window: Some("main".to_string()),
            caller_pane_id: Some("pane-42".to_string()),
            caller_cwd: None,
            ..Default::default()
        },
        |action, _, call_ctx| {
            assert_eq!(action, "omni_whoami");
            Ok(json!({ "paneId": call_ctx.caller_pane_id }))
        },
        r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"omni_whoami","arguments":{}}}"#,
    )
    .ok_or("missing omni response")?;
    assert!(omni_ok["result"]["isError"].is_null());
    assert!(omni_ok["result"]["content"][0]["text"]
        .as_str()
        .unwrap_or("")
        .contains("pane-42"));

    let omni_err = handle_unified_mcp_request(
        &mgr,
        &scope,
        &ctx,
        |_, _, _| Err("PROD_LOCKED: blocked".to_string()),
        r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"omni_pane_send","arguments":{"paneId":"p-prod","text":"ls"}}}"#,
    )
    .ok_or("missing omni err response")?;
    assert_eq!(omni_err["result"]["isError"], true);
    assert_eq!(
        omni_err["result"]["content"][0]["text"],
        "PROD_LOCKED: blocked"
    );

    let unknown = handle_unified_mcp_request(
        &mgr,
        &scope,
        &ctx,
        |_, _, _| Ok(json!({})),
        r#"{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"nope_tool","arguments":{}}}"#,
    )
    .ok_or("missing unknown response")?;
    assert_eq!(unknown["error"]["code"], -32601);

    let _ = fs::remove_dir_all(&dir);
    Ok(())
}

struct SharedWriter(Arc<std::sync::Mutex<Vec<u8>>>);

impl std::io::Write for SharedWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().map_or(Ok(0), |mut g| {
            g.extend_from_slice(buf);
            Ok(buf.len())
        })
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[test]
fn initialize_annotations_and_compact_json_work() -> Result<(), String> {
    let dir = std::env::temp_dir().join(format!("aiter-mcp-meta-{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let secrets: Arc<dyn SecretStore> = Arc::new(InMemorySecretStore::default());
    let ssh = Arc::new(SshHostService::new(dir.clone(), Arc::clone(&secrets)));
    let tunnels = Arc::new(SshTunnelManager::new(ssh));
    let mgr = DbManager::new(dir.clone(), secrets, tunnels);
    let scope = McpScope::Workbench;
    let ctx = OmniCallContext::default();

    let init_resp = handle_unified_mcp_request(
        &mgr,
        &scope,
        &ctx,
        |_, _, _| Ok(json!({})),
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}"#,
    )
    .ok_or("missing initialize response")?;
    let instructions = init_resp["result"]["instructions"]
        .as_str()
        .unwrap_or_default();
    assert!(instructions.contains("omni_whoami"));
    assert!(
        instructions.len() <= 350,
        "instructions too long ({}): {instructions}",
        instructions.len()
    );
    assert!(init_resp["result"]["capabilities"]["resources"].is_object());

    let list_resp = handle_unified_mcp_request(
        &mgr,
        &scope,
        &ctx,
        |_, _, _| Ok(json!({})),
        r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
    )
    .ok_or("missing tools/list")?;
    let tools = list_resp["result"]["tools"]
        .as_array()
        .ok_or("tools must be array")?;
    assert_eq!(tools.len(), 28);
    assert!(tools.iter().any(|t| t["name"] == "omni_list_presets"));
    assert!(tools.iter().any(|t| t["name"] == "omni_shared_context"));
    assert!(tools.iter().any(|t| t["name"] == "omni_pane_hydrate"));
    assert!(tools.iter().any(|t| t["name"] == "omni_worktree_manage"));
    assert!(tools.iter().any(|t| t["name"] == "omni_lsp_inspect"));
    let wait_tool = tools
        .iter()
        .find(|t| t["name"] == "omni_pane_wait")
        .ok_or("missing omni_pane_wait")?;
    assert!(wait_tool["inputSchema"]["properties"]["commandId"].is_object());
    let read_tool = tools
        .iter()
        .find(|t| t["name"] == "omni_pane_read")
        .ok_or("missing omni_pane_read")?;
    assert!(read_tool["inputSchema"]["properties"]["commandId"].is_object());
    for tool in tools {
        let name = tool["name"].as_str().unwrap_or("");
        let desc = tool["description"].as_str().unwrap_or("");
        assert!(
            !desc.contains(instructions),
            "tool description for {name} must not duplicate server instructions"
        );
        assert!(
            tool["annotations"]["readOnlyHint"].is_boolean(),
            "missing readOnlyHint on {name}"
        );
        assert_eq!(
            tool["annotations"]["openWorldHint"],
            json!(false),
            "openWorldHint must be false on {name}"
        );
    }

    let compact_resp = handle_unified_mcp_request(
        &mgr,
        &scope,
        &ctx,
        |_, _, _| {
            Ok(json!({
                "windowLabel": "main",
                "title": null,
                "activePorts": [],
                "panes": [{ "paneId": "p1", "liveCwd": null }]
            }))
        },
        r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"omni_workspace_snapshot","arguments":{}}}"#,
    )
    .ok_or("missing snapshot")?;
    let text = compact_resp["result"]["content"][0]["text"]
        .as_str()
        .ok_or("text output missing")?;
    assert!(!text.contains('\n'));
    assert!(!text.contains("activePorts"));
    assert!(!text.contains("liveCwd"));
    assert!(text.contains("panes"));

    let _ = fs::remove_dir_all(&dir);
    Ok(())
}

#[test]
fn concurrent_stdio_server_handles_out_of_order_and_cancellation() -> Result<(), String> {
    let dir = std::env::temp_dir().join(format!("aiter-mcp-conc-{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let secrets: Arc<dyn SecretStore> = Arc::new(InMemorySecretStore::default());
    let ssh = Arc::new(SshHostService::new(dir.clone(), Arc::clone(&secrets)));
    let tunnels = Arc::new(SshTunnelManager::new(ssh));
    let mgr = Arc::new(DbManager::new(dir.clone(), secrets, tunnels));
    let scope = Arc::new(McpScope::Workbench);
    let ctx = Arc::new(OmniCallContext::default());

    let (slow_release_tx, slow_release_rx) = std::sync::mpsc::channel::<()>();
    let slow_rx = Arc::new(std::sync::Mutex::new(slow_release_rx));
    let cancel_seen = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let cancel_seen_bg = Arc::clone(&cancel_seen);

    let input = concat!(
        r#"{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"omni_ui_ask","arguments":{"title":"Hold"}}}"#,
        "\n",
        r#"{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"omni_whoami","arguments":{}}}"#,
        "\n",
        r#"{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":10,"reason":"user abort"}}"#,
        "\n"
    );
    let (pipe_r, mut pipe_w) = std::io::pipe().map_err(|e| e.to_string())?;
    pipe_w
        .write_all(input.as_bytes())
        .map_err(|e| e.to_string())?;
    let reader = std::io::BufReader::new(pipe_r);
    let out_shared = Arc::new(std::sync::Mutex::new(Vec::<u8>::new()));
    let out_target = Arc::clone(&out_shared);

    let mgr_c = Arc::clone(&mgr);
    let scope_c = Arc::clone(&scope);
    let ctx_c = Arc::clone(&ctx);
    let srv = std::thread::spawn(move || {
        super::mcp_bridge::run_unified_stdio_server_with_io(
            &mgr_c,
            &scope_c,
            &ctx_c,
            move |action, args, _| {
                if action == "omni_cancel_request" {
                    if let Some(ext) = args["externalRequestId"].as_str() {
                        if let Ok(mut g) = cancel_seen_bg.lock() {
                            g.push(ext.to_string());
                        }
                    }
                    let _ = slow_release_tx.send(());
                    return Ok(json!({ "cancelled": true }));
                }
                if action == "omni_ui_ask" {
                    if let Ok(rx) = slow_rx.lock() {
                        let _ = rx.recv_timeout(std::time::Duration::from_secs(2));
                    }
                    return Ok(json!({ "cancelled": true }));
                }
                Ok(json!({ "paneId": "p-fast" }))
            },
            reader,
            SharedWriter(out_target),
        )
    });

    drop(pipe_w);
    let _ = srv.join();
    let out_buf = out_shared.lock().map_or_default(|g| g.clone());
    let lines_out = String::from_utf8_lossy(&out_buf).to_string();
    assert!(lines_out.contains("\"id\":11"));
    assert!(lines_out.contains("p-fast"));
    assert!(!lines_out.contains("\"id\":10"));
    let recorded = cancel_seen.lock().map_or_default(|g| g.clone());
    assert_eq!(recorded.len(), 1);
    assert!(recorded[0].starts_with("mcp:") && recorded[0].ends_with(":n:10"));

    let _ = fs::remove_dir_all(&dir);
    Ok(())
}

#[test]
fn require_aiter_context_hides_tools_outside_aiter_and_allows_inside() -> Result<(), String> {
    let dir = std::env::temp_dir().join(format!("aiter-mcp-ctx-{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let secrets: Arc<dyn SecretStore> = Arc::new(InMemorySecretStore::default());
    let ssh = Arc::new(SshHostService::new(dir.clone(), Arc::clone(&secrets)));
    let tunnels = Arc::new(SshTunnelManager::new(ssh));
    let mgr = DbManager::new(dir.clone(), secrets, tunnels);
    let (scope, mut ctx) = parse_mcp_runtime_args(&["--require-aiter-context".to_string()]);
    assert!(ctx.require_aiter_context);
    ctx.caller_pane_id = None;
    ctx.caller_window = None;

    let deny_caller = |action: &str, args: serde_json::Value, _: &OmniCallContext| {
        assert_eq!(action, "omni_whoami");
        assert_eq!(args["strictCallerMatch"], true);
        Err("PANE_NOT_FOUND".to_string())
    };
    let init_out = handle_unified_mcp_request(
        &mgr,
        &scope,
        &ctx,
        deny_caller,
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#,
    )
    .ok_or("missing init out")?;
    assert!(init_out["result"]["instructions"].is_null());

    let list_out = handle_unified_mcp_request(
        &mgr,
        &scope,
        &ctx,
        deny_caller,
        r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
    )
    .ok_or("missing list out")?;
    assert_eq!(list_out["result"]["tools"], json!([]));

    let call_out = handle_unified_mcp_request(
        &mgr,
        &scope,
        &ctx,
        deny_caller,
        r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"omni_whoami","arguments":{}}}"#,
    )
    .ok_or("missing call out")?;
    assert_eq!(call_out["result"]["isError"], true);

    let list_in = handle_unified_mcp_request(
        &mgr,
        &scope,
        &ctx,
        |_, _, _| Ok(json!({ "paneId": "p-agy" })),
        r#"{"jsonrpc":"2.0","id":4,"method":"tools/list"}"#,
    )
    .ok_or("missing list in")?;
    assert_eq!(
        list_in["result"]["tools"].as_array().map(Vec::len),
        Some(28)
    );

    let _ = fs::remove_dir_all(&dir);
    Ok(())
}

#[test]
fn mcp_resources_list_read_and_reject_unknown_uri() -> Result<(), String> {
    let dir = std::env::temp_dir().join(format!("aiter-mcp-res-{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let secrets: Arc<dyn SecretStore> = Arc::new(InMemorySecretStore::default());
    let ssh = Arc::new(SshHostService::new(dir.clone(), Arc::clone(&secrets)));
    let tunnels = Arc::new(SshTunnelManager::new(ssh));
    let mgr = DbManager::new(dir.clone(), secrets, tunnels);
    let scope = McpScope::Workbench;
    let ctx = OmniCallContext::default();

    let res_list = handle_unified_mcp_request(
        &mgr,
        &scope,
        &ctx,
        |_, _, _| Ok(json!({})),
        r#"{"jsonrpc":"2.0","id":5,"method":"resources/list"}"#,
    )
    .ok_or("missing resources/list")?;
    let res_items = res_list["result"]["resources"]
        .as_array()
        .ok_or("resources must be array")?;
    assert_eq!(res_items.len(), 5);
    assert!(res_items
        .iter()
        .any(|r| r["uri"] == "aiter://self/identity"));
    assert!(res_items
        .iter()
        .any(|r| r["uri"] == "aiter://window/shared-context"));

    let res_read = handle_unified_mcp_request(
        &mgr,
        &scope,
        &ctx,
        |action, args, _| {
            assert_eq!(action, "omni_workspace_snapshot");
            assert_eq!(args["includeAllWindows"], false);
            Ok(json!({ "focusedWindowLabel": null, "windows": [{ "windowLabel": "main", "activePorts": [] }] }))
        },
        r#"{"jsonrpc":"2.0","id":6,"method":"resources/read","params":{"uri":"aiter://window/snapshot"}}"#,
    )
    .ok_or("missing resources/read")?;
    let content_text = res_read["result"]["contents"][0]["text"]
        .as_str()
        .ok_or("missing resource text")?;
    assert!(content_text.contains("\"main\""));
    assert!(!content_text.contains("focusedWindowLabel"));

    let bad_res = handle_unified_mcp_request(
        &mgr,
        &scope,
        &ctx,
        |_, _, _| Ok(json!({})),
        r#"{"jsonrpc":"2.0","id":7,"method":"resources/read","params":{"uri":"aiter://unknown/foo"}}"#,
    )
    .ok_or("missing unknown resource error")?;
    assert_eq!(bad_res["error"]["code"], -32602);

    let _ = fs::remove_dir_all(&dir);
    Ok(())
}

#[test]
fn worker_pool_returns_busy_without_blocking_cancel_notifications() -> Result<(), String> {
    let dir = std::env::temp_dir().join(format!("aiter-mcp-pool-{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let secrets: Arc<dyn SecretStore> = Arc::new(InMemorySecretStore::default());
    let ssh = Arc::new(SshHostService::new(dir.clone(), Arc::clone(&secrets)));
    let tunnels = Arc::new(SshTunnelManager::new(ssh));
    let mgr = Arc::new(DbManager::new(dir.clone(), secrets, tunnels));
    let scope = Arc::new(McpScope::Workbench);
    let ctx = Arc::new(OmniCallContext::default());

    let (pipe_r, mut pipe_w) = std::io::pipe().map_err(|e| e.to_string())?;
    let reader = std::io::BufReader::new(pipe_r);
    let out_shared = Arc::new(std::sync::Mutex::new(Vec::<u8>::new()));
    let out_target = Arc::clone(&out_shared);

    let (entered_tx, entered_rx) = std::sync::mpsc::channel::<()>();
    let release_all = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let release_bg = Arc::clone(&release_all);
    let cancel_hit = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let cancel_bg = Arc::clone(&cancel_hit);

    let mgr_c = Arc::clone(&mgr);
    let scope_c = Arc::clone(&scope);
    let ctx_c = Arc::clone(&ctx);
    let srv = std::thread::spawn(move || {
        super::mcp_bridge::run_unified_stdio_server_with_io(
            &mgr_c,
            &scope_c,
            &ctx_c,
            move |action, _, _| {
                if action == "omni_cancel_request" {
                    cancel_bg.store(true, std::sync::atomic::Ordering::Release);
                    release_bg.store(true, std::sync::atomic::Ordering::Release);
                    return Ok(json!({ "cancelled": true }));
                }
                let _ = entered_tx.send(());
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
                while !release_bg.load(std::sync::atomic::Ordering::Acquire)
                    && std::time::Instant::now() < deadline
                {
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
                Ok(json!({ "ok": true }))
            },
            reader,
            SharedWriter(out_target),
        )
    });

    for id in 1..=16 {
        let req = format!(
            "{{\"jsonrpc\":\"2.0\",\"id\":{id},\"method\":\"tools/call\",\"params\":{{\"name\":\"omni_pane_wait\",\"arguments\":{{\"paneId\":\"p1\"}}}}}}\n"
        );
        pipe_w
            .write_all(req.as_bytes())
            .map_err(|e| e.to_string())?;
    }
    pipe_w.flush().map_err(|e| e.to_string())?;
    for _ in 0..16 {
        entered_rx
            .recv_timeout(std::time::Duration::from_secs(2))
            .map_err(|e| format!("worker start timeout: {e}"))?;
    }

    let overflow_and_cancel = concat!(
        r#"{"jsonrpc":"2.0","id":17,"method":"tools/call","params":{"name":"omni_whoami","arguments":{}}}"#,
        "\n",
        r#"{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":1}}"#,
        "\n"
    );
    pipe_w
        .write_all(overflow_and_cancel.as_bytes())
        .map_err(|e| e.to_string())?;
    drop(pipe_w);
    let _ = srv.join();

    let out_str =
        String::from_utf8_lossy(&out_shared.lock().map_or_default(|g| g.clone())).to_string();
    assert!(out_str.contains("\"id\":17"));
    assert!(out_str.contains("-32000"));
    assert!(cancel_hit.load(std::sync::atomic::Ordering::Acquire));

    let _ = fs::remove_dir_all(&dir);
    Ok(())
}
