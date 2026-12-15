use std::fs;
use std::io::Write as _;
use std::sync::Arc;

use serde_json::json;
use uuid::Uuid;

use super::mcp_bridge::{handle_unified_mcp_request, parse_mcp_runtime_args, McpProfile};
use crate::services::db::DbManager;
use crate::services::omni::client::OmniCallContext;
use crate::services::platform::secret_store::{InMemorySecretStore, SecretStore};
use crate::services::ssh_service::SshHostService;
use crate::services::ssh_tunnel::SshTunnelManager;

fn project_profile() -> Result<McpProfile, String> {
    parse_mcp_runtime_args(&[
        "--omni".into(),
        "--project-root".into(),
        std::env::temp_dir().display().to_string(),
    ])
    .map(|(profile, _)| profile)
    .map_err(|e| e.message)
}

#[test]
fn unified_mcp_lists_project_tools_and_routes_omni_vs_db_calls() -> Result<(), String> {
    let dir = std::env::temp_dir().join(format!("aiter-unified-mcp-{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mgr = fixture_manager(&dir);
    let (scope, ctx) = parse_mcp_runtime_args(&[
        "--omni".to_string(),
        "--project-root".into(),
        dir.display().to_string(),
        "--pane".to_string(),
        "pane-42".to_string(),
        "--window=win-main".to_string(),
    ])
    .map_err(|e| e.message)?;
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
    assert_eq!(unknown["error"]["code"], -32602);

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
    let scope = project_profile()?;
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
    assert_desktop_instructions(instructions);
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
    let scope = Arc::new(project_profile()?);
    let ctx = Arc::new(OmniCallContext::default());

    let (slow_release_tx, slow_release_rx) = std::sync::mpsc::channel::<()>();
    let (started_tx, started_rx) = std::sync::mpsc::channel();
    let slow_rx = Arc::new(std::sync::Mutex::new(slow_release_rx));
    let cancel_seen = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let cancel_seen_bg = Arc::clone(&cancel_seen);

    let slow = concat!(
        r#"{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"omni_ui_ask","arguments":{"title":"Hold"}}}"#,
        "\n"
    );
    let rest = concat!(
        r#"{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"omni_whoami","arguments":{}}}"#,
        "\n",
        r#"{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":10,"reason":"user abort"}}"#,
        "\n"
    );
    let (pipe_r, mut pipe_w) = std::io::pipe().map_err(|e| e.to_string())?;
    pipe_w
        .write_all(slow.as_bytes())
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
                    let _ = started_tx.send(());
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

    started_rx
        .recv_timeout(std::time::Duration::from_secs(2))
        .map_err(|e| e.to_string())?;
    pipe_w
        .write_all(rest.as_bytes())
        .map_err(|e| e.to_string())?;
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
    let (scope, mut ctx) =
        parse_mcp_runtime_args(&["--require-aiter-context".to_string()]).map_err(|e| e.message)?;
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
        Some(24)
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
    let scope = project_profile()?;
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
    assert_eq!(bad_res["error"]["code"], -32002);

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
    let scope = Arc::new(project_profile()?);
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

fn fixture_manager(dir: &std::path::Path) -> Arc<DbManager> {
    let secrets: Arc<dyn SecretStore> = Arc::new(InMemorySecretStore::default());
    let ssh = Arc::new(SshHostService::new(dir.to_owned(), Arc::clone(&secrets)));
    Arc::new(DbManager::new(
        dir.to_owned(),
        secrets,
        Arc::new(SshTunnelManager::new(ssh)),
    ))
}

#[test]
fn profiles_enforce_the_advertised_tools_and_resources() -> Result<(), Box<dyn std::error::Error>> {
    let temp = tempfile::tempdir()?;
    let mgr = fixture_manager(temp.path());
    let root = temp.path().display().to_string();
    for (args, count, has_omni, has_db) in [
        (vec!["--workbench".to_string()], 4, false, true),
        (vec!["--project-root".into(), root.clone()], 4, false, true),
        (
            vec!["--omni".into(), "--project-root".into(), root.clone()],
            28,
            true,
            true,
        ),
        (vec!["--omni".into()], 24, true, false),
        (vec![], 24, true, false),
    ] {
        let (profile, ctx) = parse_mcp_runtime_args(&args)?;
        let request = |method: &str, params: serde_json::Value| {
            handle_unified_mcp_request(
                &mgr,
                &profile,
                &ctx,
                |_, _, _| {
                    assert!(has_omni);
                    Ok(json!({}))
                },
                &json!({"id":1,"method":method,"params":params}).to_string(),
            )
        };
        let init = request("initialize", json!({})).ok_or("init")?;
        assert_eq!(
            init["result"]["capabilities"]["resources"].is_object(),
            has_omni
        );
        let tools = request("tools/list", json!({})).ok_or("list")?;
        assert_eq!(
            tools["result"]["tools"].as_array().map(Vec::len),
            Some(count)
        );
        for (name, allowed) in [("omni_whoami", has_omni), ("db_list_connections", has_db)] {
            let result = request("tools/call", json!({"name":name})).ok_or("tool")?;
            assert_eq!(result["result"].is_object(), allowed, "{args:?}: {result}");
            if !allowed {
                assert_eq!(result["error"]["code"], -32602);
            }
        }
        for params in [
            json!({}),
            json!({"name":"missing"}),
            json!({"name":"omni_whoami","arguments":[]}),
        ] {
            assert_eq!(
                request("tools/call", params).ok_or("params")?["error"]["code"],
                -32602
            );
        }
        let read =
            request("resources/read", json!({"uri":"aiter://self/identity"})).ok_or("read")?;
        assert_eq!(read["result"]["contents"].is_array(), has_omni);
        if !has_omni {
            assert_eq!(read["error"]["code"], -32601);
        }
    }
    for args in [
        vec!["--omni", "--workbench"],
        vec!["--project-root"],
        vec!["--project-root=relative"],
        vec!["--project-root", "--omni"],
        vec!["--workbench", "--project-root", &root],
    ] {
        assert!(
            parse_mcp_runtime_args(&args.into_iter().map(String::from).collect::<Vec<_>>())
                .is_err()
        );
    }
    let (profile, mut ctx) = parse_mcp_runtime_args(&["--require-aiter-context".into()])?;
    ctx.caller_pane_id = None;
    ctx.caller_window = None;
    let err = handle_unified_mcp_request(
        &mgr,
        &profile,
        &ctx,
        |_, _, _| Err("offline".into()),
        r#"{"id":3,"method":"resources/read","params":{"uri":"aiter://self/identity"}}"#,
    )
    .ok_or("resource response")?;
    assert_eq!(err["error"]["code"], -32002);
    assert!(err.get("result").is_none());
    Ok(())
}

#[test]
fn version_controls_batch_responses_and_notification_silence(
) -> Result<(), Box<dyn std::error::Error>> {
    let temp = tempfile::tempdir()?;
    let mgr = fixture_manager(temp.path());
    for (version, negotiated) in [
        ("2025-03-26", "2025-03-26"),
        ("2025-06-18", "2025-06-18"),
        ("unknown", "2025-06-18"),
    ] {
        let init = json!({"id":1,"method":"initialize","params":{"protocolVersion":version}});
        let note = json!({"method":"notifications/initialized"});
        let batch = json!([{"id":2,"method":"ping"},{"id":"3","method":"tools/call","params":{"name":"omni_whoami"}},{"method":"notifications/other"}]);
        let mut lines = vec![init, note, batch];
        if version == "2025-03-26" {
            lines.push(json!([{"method":"notifications/other"}]));
        }
        let input = lines
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join("\n");
        let out = Arc::new(std::sync::Mutex::new(Vec::new()));
        super::mcp_bridge::run_unified_stdio_server_with_io(
            &mgr,
            &Arc::new(project_profile()?),
            &Arc::default(),
            |_, _, _| Ok(json!({})),
            input.as_bytes(),
            SharedWriter(out.clone()),
        )?;
        let bytes = out.lock().map_err(|_| "lock")?;
        let responses: Vec<serde_json::Value> = std::str::from_utf8(&bytes)?
            .lines()
            .map(serde_json::from_str)
            .collect::<Result<_, _>>()?;
        assert_eq!(responses.len(), 2);
        assert_eq!(responses[0]["result"]["protocolVersion"], negotiated);
        if version == "2025-03-26" {
            let replies = responses[1].as_array().ok_or("missing batch")?;
            assert_eq!(replies.len(), 2);
            assert!(replies
                .iter()
                .any(|r| r["id"] == 2 && r["result"].is_object()));
            assert!(replies
                .iter()
                .any(|r| r["id"] == "3" && r["result"]["content"].is_array()));
        } else {
            assert_eq!(responses[1]["error"]["code"], -32600);
        }
    }
    Ok(())
}

#[test]
fn slow_resource_allows_ping_and_only_one_active_cancellation(
) -> Result<(), Box<dyn std::error::Error>> {
    use std::io::BufRead;
    use std::sync::{mpsc, Mutex};
    use std::time::Duration;
    let temp = tempfile::tempdir()?;
    let mgr = fixture_manager(temp.path());
    let scope = Arc::new(project_profile()?);
    let (input, mut client) = std::io::pipe()?;
    let (output, server) = std::io::pipe()?;
    let (started_tx, started_rx) = mpsc::channel();
    let (cancel_tx, cancel_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let release_rx = Mutex::new(release_rx);
    let timeout = Duration::from_secs(3);
    let task = std::thread::spawn(move || {
        super::mcp_bridge::run_unified_stdio_server_with_io(
            &mgr,
            &scope,
            &Arc::default(),
            move |action, args, ctx| {
                if action == "omni_cancel_request" {
                    let _ = cancel_tx.send(args["externalRequestId"].clone());
                } else {
                    let _ = started_tx.send(ctx.mcp_request_id.clone());
                    let _ = release_rx
                        .lock()
                        .map_err(|_| "release lock")?
                        .recv_timeout(timeout);
                }
                Ok(json!({}))
            },
            std::io::BufReader::new(input),
            server,
        )
    });
    let mut lines = std::io::BufReader::new(output).lines();
    let mut send = |o: serde_json::Value| writeln!(client, "{o}");
    send(json!({"id":4,"method":"resources/read","params":{"uri":"aiter://self/identity"}}))?;
    let external_id = started_rx.recv_timeout(timeout)?.ok_or("no resource ID")?;
    send(json!({"id":5,"method":"ping"}))?;
    let reply: serde_json::Value = serde_json::from_str(&lines.next().ok_or("ping")??)?;
    assert_eq!(reply["id"], 5);
    for id in [999, 5, 4, 4] {
        send(json!({"method":"notifications/cancelled","params":{"requestId":id}}))?;
    }
    send(json!({"id":6,"method":"ping"}))?;
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&lines.next().ok_or("ping2")??)?["id"],
        6
    );
    assert_eq!(cancel_rx.recv_timeout(timeout)?, external_id);
    release_tx.send(())?;
    drop(client);
    task.join().map_err(|_| "stdio failed")??;
    assert!(lines.next().is_none());
    assert_eq!(
        cancel_rx.recv_timeout(timeout),
        Err(mpsc::RecvTimeoutError::Disconnected)
    );
    Ok(())
}

#[test]
fn stdio_eof_withdraws_still_pending_dialogue() -> Result<(), Box<dyn std::error::Error>> {
    use std::sync::{mpsc, Mutex};
    use std::time::Duration;
    let temp = tempfile::tempdir()?;
    let mgr = fixture_manager(temp.path());
    let scope = Arc::new(project_profile()?);
    let (input, mut client) = std::io::pipe()?;
    let (started_tx, started_rx) = mpsc::channel();
    let (cancel_tx, cancel_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let release_rx = Mutex::new(release_rx);
    let timeout = Duration::from_secs(4);
    let task = std::thread::spawn(move || {
        super::mcp_bridge::run_unified_stdio_server_with_io(
            &mgr,
            &scope,
            &Arc::default(),
            move |action, args, ctx| {
                if action == "omni_cancel_request" {
                    let _ = cancel_tx.send(args["externalRequestId"].clone());
                    let _ = release_tx.send(());
                } else {
                    let _ = started_tx.send(ctx.mcp_request_id.clone());
                    let _ = release_rx
                        .lock()
                        .map_err(|_| "release lock")?
                        .recv_timeout(timeout);
                }
                Ok(json!({}))
            },
            std::io::BufReader::new(input),
            std::io::sink(),
        )
    });
    writeln!(
        client,
        "{}",
        json!({"id": 90, "method":"tools/call","params":{"name":"omni_ui_ask","arguments":{"title":"Hold"}}})
    )?;
    let external_id = started_rx.recv_timeout(timeout)?.ok_or("missing ID")?;
    drop(client);
    assert_eq!(cancel_rx.recv_timeout(timeout)?, external_id);
    task.join().map_err(|_| "stdio failed")??;
    Ok(())
}

fn assert_desktop_instructions(instructions: &str) {
    for name in [
        "omni_whoami",
        "omni_ui_ask",
        "omni_ui_review",
        "omni_ui_notify",
        "omni_glass_control",
    ] {
        assert!(instructions.contains(name));
    }
    assert!(
        instructions.len() <= 350,
        "instructions too long ({}): {instructions}",
        instructions.len()
    );
}
