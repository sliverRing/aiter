use std::sync::{Arc, Mutex};

use serde_json::Value;

use crate::contracts::{IdeContextSyncRequest, IdeDiagnosticItem, IdeSelectionRange};

use super::{
    filter_context, handle_jsonrpc_message, sanitize_context, IdeBridgeHandle, IdeBridgeState,
    WindowRegistry,
};

#[test]
fn each_distinct_file_is_checked_once_per_snapshot() {
    let file = "src/main.rs";
    let req = IdeContextSyncRequest {
        active_file: Some(file.into()),
        open_tabs: vec![file.into(), "lib.rs".into()],
        diagnostics: (1..=100)
            .map(|line| IdeDiagnosticItem {
                rel_path: file.into(),
                line,
                severity: "warning".into(),
                message: "warning".into(),
            })
            .collect(),
        ..IdeContextSyncRequest::default()
    };
    let mut probes = 0;
    let clean = filter_context(req.clone(), |_| {
        probes += 1;
        false
    });
    assert_eq!(probes, 2);
    assert_eq!(clean.diagnostics.len(), 100);
    let changed = filter_context(req, |path| path == file);
    assert!(changed.active_file.is_none());
    assert_eq!(changed.open_tabs, ["lib.rs"]);
    assert!(changed.diagnostics.is_empty());
}

#[test]
fn stale_updates_cannot_replace_newer_state_or_restore_closed_windows(
) -> Result<(), Box<dyn std::error::Error>> {
    let bridge = IdeBridgeHandle::disabled();
    let registry = WindowRegistry::new_with_main();
    let root = std::env::current_dir()?.to_string_lossy().into_owned();
    let snapshot = |label: &str, file: &str| IdeContextSyncRequest {
        window_label: label.to_owned(),
        project_root: Some(root.clone()),
        active_file: Some(file.to_owned()),
        ..IdeContextSyncRequest::default()
    };
    registry.register_local_project("main", &root);
    registry.register_local_project("other", &root);
    let old = bridge.begin_sync("main")?;
    let slow = bridge.begin_sync("other")?;
    let latest = bridge.begin_sync("main")?;
    bridge.sync_context(snapshot("main", "new.rs"), latest, &registry)?;
    bridge.sync_context(snapshot("main", "old.rs"), old, &registry)?;
    bridge.sync_context(snapshot("other", "other.rs"), slow, &registry)?;
    {
        let state = bridge.state.lock().map_err(|_| "poison")?;
        assert_eq!(state.contexts_by_window.len(), 2);
        assert_eq!(
            state
                .resolve_context(None)
                .and_then(|c| c.active_file.as_deref()),
            Some("new.rs")
        );
    }
    let closing = bridge.begin_sync("main")?;
    registry.remove_window("main");
    bridge.remove_window("main");
    registry.register_local_project("main", &root);
    bridge.sync_context(snapshot("main", "obsolete.rs"), closing, &registry)?;
    let state = bridge.state.lock().map_err(|_| "poison")?;
    assert!(!state.contexts_by_window.contains_key("main"));
    assert_eq!(
        state
            .resolve_context(None)
            .and_then(|c| c.active_file.as_deref()),
        Some("other.rs")
    );
    Ok(())
}

#[test]
fn rejected_update_does_not_leave_stale_selection() -> Result<(), Box<dyn std::error::Error>> {
    let bridge = IdeBridgeHandle::disabled();
    let registry = WindowRegistry::new_with_main();
    let root = std::env::current_dir()?.to_string_lossy().into_owned();
    registry.register_local_project("main", &root);
    let mut req = IdeContextSyncRequest {
        window_label: "main".into(),
        project_root: Some(root),
        selected_text: Some("text".into()),
        ..IdeContextSyncRequest::default()
    };
    bridge.sync_context(req.clone(), bridge.begin_sync("main")?, &registry)?;
    req.project_root = None;
    assert!(bridge
        .sync_context(req, bridge.begin_sync("main")?, &registry)
        .is_err());
    assert!(bridge
        .state
        .lock()
        .map_err(|_| "poison")?
        .resolve_context(None)
        .is_none());
    Ok(())
}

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
    assert_eq!(muted.open_tabs, [] as [std::string::String; 0]);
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
        ..IdeBridgeState::default()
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

#[cfg(unix)]
#[test]
fn sanitize_context_blocks_in_repo_symlinks_to_dotenv_or_outside_root() {
    let dir = std::env::temp_dir().join(format!("aiter-ide-sym-{}", uuid::Uuid::new_v4()));
    let _ = std::fs::create_dir_all(&dir);
    let env_path = dir.join(".env.production");
    let _ = std::fs::write(&env_path, "DATABASE_URL=postgres://secret\n");
    let sym_path = dir.join("notes.txt");
    let _ = std::os::unix::fs::symlink(&env_path, &sym_path);

    let cleaned = sanitize_context(IdeContextSyncRequest {
        window_label: "main".to_string(),
        project_root: Some(dir.to_string_lossy().to_string()),
        active_file: Some("notes.txt".to_string()),
        selected_text: Some("DATABASE_URL=postgres://secret".to_string()),
        open_tabs: vec!["notes.txt".to_string()],
        muted: false,
        ..IdeContextSyncRequest::default()
    });
    assert!(cleaned.active_file.is_none());
    assert!(cleaned.selected_text.is_none());
    assert_eq!(cleaned.open_tabs, [] as [std::string::String; 0]);
    let _ = std::fs::remove_dir_all(&dir);
}
