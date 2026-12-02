use std::fs;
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
    assert_eq!(tools.len(), 18);
    let names: Vec<&str> = tools.iter().filter_map(|t| t["name"].as_str()).collect();
    assert!(names.contains(&"omni_pane_close"));
    assert!(names.contains(&"omni_ui_ask"));
    assert!(names.contains(&"omni_ui_review"));
    assert!(names.contains(&"omni_ui_notify"));

    let omni_ok = handle_unified_mcp_request(
        &mgr,
        &scope,
        &OmniCallContext {
            caller_window: Some("main".to_string()),
            caller_pane_id: Some("pane-42".to_string()),
            caller_cwd: None,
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
