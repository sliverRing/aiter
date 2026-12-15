use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use super::agent_bus::{globs_overlap, OmniAgentBus};
use crate::contracts::{OmniAgentMessage, OmniAgentMessageKind, OmniBoardTaskStatus};

#[test]
fn agent_bus_profiles_and_condvar_inbox_and_reply_work() {
    let bus = Arc::new(OmniAgentBus::new());
    let prof = bus.register_agent(
        "p-1",
        "main",
        "Rust-Backend".to_string(),
        vec!["rust".to_string()],
        Some("Backend owner".to_string()),
    );
    assert_eq!(prof.role, "Rust-Backend");
    let by_role = bus.find_panes_by_role("rust-backend", Some("main"));
    assert_eq!(by_role.len(), 1);
    assert_eq!(by_role[0].pane_id, "p-1");

    let bg_bus = Arc::clone(&bus);
    let poster = thread::spawn(move || {
        thread::sleep(Duration::from_millis(35));
        bg_bus.post_messages(vec![OmniAgentMessage {
            id: "msg-wake-1".to_string(),
            window_label: "main".to_string(),
            from_pane_id: "p-lead".to_string(),
            from_role: Some("lead".to_string()),
            to_pane_id: "p-1".to_string(),
            to_role: Some("Rust-Backend".to_string()),
            kind: OmniAgentMessageKind::Task,
            body: "Check clippy".to_string(),
            paths: vec!["src-tauri/src/lib.rs".to_string()],
            in_reply_to: None,
            created_at_ms: 100,
            read_at_ms: None,
        }]);
    });

    let stop = AtomicBool::new(false);
    let inbox = bus.read_inbox("p-1", true, &[], Duration::from_millis(500), (&stop, &stop));
    let _ = poster.join();
    assert!(!inbox.timed_out);
    assert_eq!(inbox.messages.len(), 1);
    assert_eq!(inbox.messages[0].id, "msg-wake-1");

    let acked = bus.read_inbox(
        "p-1",
        true,
        &["msg-wake-1".to_string()],
        Duration::ZERO,
        (&stop, &stop),
    );
    assert_eq!(acked.unread_count, 0);
    assert_eq!(acked.messages.len(), 0);

    let bg_reply = Arc::clone(&bus);
    let replier = thread::spawn(move || {
        thread::sleep(Duration::from_millis(25));
        bg_reply.post_messages(vec![OmniAgentMessage {
            id: "msg-rep-1".to_string(),
            window_label: "main".to_string(),
            from_pane_id: "p-1".to_string(),
            from_role: Some("Rust-Backend".to_string()),
            to_pane_id: "p-lead".to_string(),
            to_role: Some("lead".to_string()),
            kind: OmniAgentMessageKind::Reply,
            body: "All green".to_string(),
            paths: vec![],
            in_reply_to: Some("msg-wake-1".to_string()),
            created_at_ms: 200,
            read_at_ms: None,
        }]);
    });
    let reply = bus.wait_for_reply(
        "p-lead",
        &["msg-wake-1".to_string()],
        &["p-1".to_string()],
        150,
        Duration::from_millis(500),
        (&stop, &stop),
    );
    let _ = replier.join();
    assert_eq!(reply.as_ref().map(|r| r.body.as_str()), Some("All green"));
}

#[test]
fn board_cas_conflicts_and_file_lease_globs_work() -> Result<(), String> {
    let bus = OmniAgentBus::new();
    let task = bus.post_task("main", "Fix ANSI".to_string(), None, "p-lead".to_string());
    assert_eq!(task.version, 1);

    let claimed = bus.claim_task("main", &task.id, "p-1", Some("backend".to_string()))?;
    assert_eq!(claimed.status, OmniBoardTaskStatus::Claimed);
    assert_eq!(claimed.version, 2);

    let conflict = bus
        .claim_task("main", &task.id, "p-2", Some("reviewer".to_string()))
        .err()
        .unwrap_or_default();
    assert!(conflict.contains("TASK_CONFLICT"));

    let stale = bus
        .update_task(
            "main",
            &task.id,
            Some(OmniBoardTaskStatus::Done),
            None,
            None,
            1,
        )
        .err()
        .unwrap_or_default();
    assert!(stale.contains("TASK_CONFLICT"));

    let updated = bus.update_task(
        "main",
        &task.id,
        Some(OmniBoardTaskStatus::Done),
        Some("Merged".to_string()),
        Some(vec!["src-tauri/src/lib.rs".to_string()]),
        2,
    )?;
    assert_eq!(updated.version, 3);
    assert_eq!(updated.status, OmniBoardTaskStatus::Done);

    assert!(globs_overlap("src/features/**", "src/features/omni/a.ts"));
    assert!(!globs_overlap(
        "src/features/omni/**",
        "src/features/peek/**"
    ));
    assert!(!globs_overlap("src/*.rs", "src/*.ts"));

    let acq1 = bus.acquire_lease(
        "main",
        "p-1",
        Some("backend".to_string()),
        vec!["src/features/omni/**".to_string()],
        120,
    )?;
    assert!(acq1.acquired);

    let conflict_lease = bus.acquire_lease(
        "main",
        "p-2",
        Some("frontend".to_string()),
        vec!["src/features/omni/store.ts".to_string()],
        120,
    )?;
    assert!(!conflict_lease.acquired);
    assert_eq!(conflict_lease.conflicts.len(), 1);

    let separate = bus.acquire_lease(
        "main",
        "p-2",
        Some("frontend".to_string()),
        vec!["src/features/peek/**".to_string()],
        120,
    )?;
    assert!(separate.acquired);
    assert_eq!(
        bus.list_pane_lease_globs("p-1"),
        vec!["src/features/omni/**"]
    );

    bus.release_lease("main", "p-1", None, &[])?;
    assert_eq!(bus.list_pane_lease_globs("p-1").len(), 0);
    Ok(())
}

#[test]
fn agent_bus_regression_guards_work() -> Result<(), String> {
    assert!(globs_overlap("src/*.rs", "src/main.rs"));
    assert!(globs_overlap("src/../src/main.rs", "src/main.rs"));
    assert!(!globs_overlap("../other/a.rs", "other/a.rs"));

    let bus = OmniAgentBus::new();
    let _ = bus.acquire_lease(
        "main",
        "p-1",
        None,
        vec!["src/a.rs".to_string(), "src/b.rs".to_string()],
        120,
    )?;
    let _ = bus.acquire_lease(
        "main",
        "p-1",
        None,
        vec!["src/a.rs".to_string(), "src/b.rs".to_string()],
        120,
    )?;
    assert_eq!(bus.list_leases("main").len(), 1);

    let after_partial = bus.release_lease("main", "p-1", None, &["src/a.rs".to_string()])?;
    assert_eq!(after_partial.leases.len(), 1);
    assert_eq!(bus.list_pane_lease_globs("p-1"), vec!["src/b.rs"]);

    let task = bus.post_task("main", "T".to_string(), None, "p-1".to_string());
    bus.claim_task("main", &task.id, "p-2", None)?;
    bus.update_task(
        "main",
        &task.id,
        Some(OmniBoardTaskStatus::Done),
        None,
        None,
        2,
    )?;
    let done_err = bus
        .claim_task("main", &task.id, "p-2", None)
        .err()
        .unwrap_or_default();
    assert!(done_err.contains("TASK_CONFLICT"));

    let t2 = bus.post_task("main", "T2".to_string(), None, "p-1".to_string());
    assert!(bus
        .update_task(
            "main",
            &t2.id,
            Some(OmniBoardTaskStatus::Claimed),
            None,
            None,
            1
        )
        .is_err_and(|e| e.starts_with("INVALID_INPUT")));
    let claim = bus.claim_task("main", &t2.id, "p-1", Some("lead".to_string()))?;
    assert_eq!(claim.version, 2);
    let released = bus.update_task(
        "main",
        &t2.id,
        Some(OmniBoardTaskStatus::Todo),
        None,
        None,
        2,
    )?;
    assert!(released.assignee_pane_id.is_none() && released.assignee_role.is_none());
    bus.claim_task("main", &t2.id, "p-2", None)?;
    bus.remove_pane("p-2");
    let reclaimed = bus.claim_task("main", &t2.id, "p-1", None)?;
    assert_eq!(reclaimed.version, 6);
    let ext_err = bus
        .claim_task("main", &t2.id, "external", None)
        .err()
        .unwrap_or_default();
    assert!(ext_err.contains("TASK_CONFLICT"));

    bus.post_messages(vec![OmniAgentMessage {
        id: "m-unreg".to_string(),
        window_label: "main".to_string(),
        from_pane_id: "p-1".to_string(),
        from_role: None,
        to_pane_id: "p-unreg".to_string(),
        to_role: None,
        kind: OmniAgentMessageKind::Info,
        body: "orphaned".to_string(),
        paths: Vec::new(),
        in_reply_to: None,
        created_at_ms: 1,
        read_at_ms: None,
    }]);
    bus.remove_window("main");
    let stop = AtomicBool::new(false);
    let inbox = bus.read_inbox("p-unreg", false, &[], Duration::ZERO, (&stop, &stop));
    assert!(inbox.messages.is_empty());
    Ok(())
}

#[test]
fn shared_context_supports_kv_crud_prefix_caps_and_window_cleanup() -> Result<(), String> {
    let bus = OmniAgentBus::new();
    let set_res = bus.shared_context_set(
        "main",
        "api.baseUrl",
        "http://127.0.0.1:8787".to_string(),
        "p-1",
        Some("backend".to_string()),
        Some(60),
    )?;
    assert_eq!(
        set_res.entry.as_ref().map(|e| e.value.as_str()),
        Some("http://127.0.0.1:8787")
    );
    let _ = bus.shared_context_set("main", "db.schema", "public".to_string(), "p-1", None, None)?;
    let _ = bus.shared_context_set(
        "win-2",
        "api.baseUrl",
        "http://other".to_string(),
        "p-2",
        None,
        None,
    )?;

    let got = bus.shared_context_get("main", "api.baseUrl")?;
    assert_eq!(
        got.entry.as_ref().map(|e| e.value.as_str()),
        Some("http://127.0.0.1:8787")
    );

    let filtered = bus.shared_context_list("main", Some("api."))?;
    assert_eq!(filtered.entries.len(), 1);
    assert_eq!(filtered.entries[0].key, "api.baseUrl");

    assert!(bus
        .shared_context_set("main", "bad\nkey", "x".to_string(), "p-1", None, None)
        .is_err());

    let del = bus.shared_context_delete("main", "api.baseUrl")?;
    assert!(del.deleted);
    assert!(bus
        .shared_context_get("main", "api.baseUrl")?
        .entry
        .is_none());

    bus.remove_window("main");
    assert!(bus.shared_context_list("main", None)?.entries.is_empty());
    assert_eq!(bus.shared_context_list("win-2", None)?.entries.len(), 1);
    Ok(())
}

#[test]
fn strict_in_reply_to_prevents_stealing_mismatched_replies() {
    let bus = OmniAgentBus::new();
    let stop = AtomicBool::new(false);
    let mk_reply = |id: &str, in_reply_to: Option<&str>, body: &str, ts: i64| OmniAgentMessage {
        id: id.to_string(),
        window_label: "main".to_string(),
        from_pane_id: "p-worker".to_string(),
        from_role: None,
        to_pane_id: "p-lead".to_string(),
        to_role: None,
        kind: OmniAgentMessageKind::Reply,
        body: body.to_string(),
        paths: vec![],
        in_reply_to: in_reply_to.map(str::to_string),
        created_at_ms: ts,
        read_at_ms: None,
    };

    bus.post_messages(vec![mk_reply("rep-other", Some("req-2"), "for req-2", 200)]);

    // Mismatched in_reply_to must NOT be stolen by waiter expecting req-1 even from same sender after after_ms
    let stolen = bus.wait_for_reply(
        "p-lead",
        &["req-1".to_string()],
        &["p-worker".to_string()],
        100,
        Duration::ZERO,
        (&stop, &stop),
    );
    assert!(stolen.is_none());

    // Exact waiter for req-2 consumes it cleanly
    let matched = bus.wait_for_reply(
        "p-lead",
        &["req-2".to_string()],
        &["p-worker".to_string()],
        100,
        Duration::ZERO,
        (&stop, &stop),
    );
    assert_eq!(matched.as_ref().map(|m| m.id.as_str()), Some("rep-other"));

    // Untagged fallback still works when in_reply_to is None
    bus.post_messages(vec![mk_reply("rep-untagged", None, "untagged", 250)]);
    let fallback = bus.wait_for_reply(
        "p-lead",
        &["req-3".to_string()],
        &["p-worker".to_string()],
        100,
        Duration::ZERO,
        (&stop, &stop),
    );
    assert_eq!(
        fallback.as_ref().map(|m| m.id.as_str()),
        Some("rep-untagged")
    );
}
