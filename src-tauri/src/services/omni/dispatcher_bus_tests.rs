use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde_json::json;

use super::agent_bus::MAX_AUTONOMOUS_HOPS;
use super::dispatcher::{OmniDispatcher, OmniHostBridge, OmniRequestMeta};
use super::{OmniAgentBus, OmniDialogueBroker, WorkspaceMirrorRegistry};
use crate::contracts::{
    AgentAttentionKind, OmniActionEvent, OmniDialoguePromptEvent, OmniDialogueReplyRequest,
    OmniGlassSnapshot, OmniNotifyEvent, OmniPaneMirrorInput, OmniPaneMode, OmniReviewPromptEvent,
    OmniSplitNode, OmniTabMirror, OmniWindowMirrorSyncRequest, PaneStatus, PtySpawnRequest,
    PtySpawnResponse, PtyTailResponse, SshEnvTag, WorkspaceKind,
};
use crate::error::{AppError, ErrorCode};
use crate::services::env_probe::EnvService;
use crate::services::platform::secret_store::InMemorySecretStore;
use crate::services::pty_runner::{PtyEventSink, PtyOutputSink};
use crate::services::pty_service::{PtyManager, PtyReadSlice, PtyRuntimeSnapshot};
use crate::services::ssh_service::SshHostService;

#[derive(Default)]
struct BusTestPty {
    writes: Mutex<Vec<(String, Vec<u8>)>>,
}

impl BusTestPty {
    fn take_writes(&self) -> Vec<(String, Vec<u8>)> {
        self.writes
            .lock()
            .map_or_default(|mut g| std::mem::take(&mut *g))
    }
}

impl PtyManager for BusTestPty {
    fn spawn(
        &self,
        _: &PtySpawnRequest,
        _: Arc<dyn PtyOutputSink>,
        _: Arc<dyn PtyEventSink>,
    ) -> Result<PtySpawnResponse, AppError> {
        Err(AppError::new(ErrorCode::InternalError, "unused"))
    }
    fn write(&self, pty_id: &str, data: &[u8]) -> Result<(), AppError> {
        if let Ok(mut g) = self.writes.lock() {
            g.push((pty_id.to_string(), data.to_vec()));
        }
        Ok(())
    }
    fn write_batch(&self, _: &[String], _: &[u8]) -> Result<(), AppError> {
        Ok(())
    }
    fn resize(&self, _: &str, _: u16, _: u16, _: u16, _: u16) -> Result<(), AppError> {
        Ok(())
    }
    fn kill(&self, _: &str) -> Result<(), AppError> {
        Ok(())
    }
    fn ack(&self, _: &str, _: usize) -> Result<(), AppError> {
        Ok(())
    }
    fn kill_by_window(&self, _: &str) {}
    fn authorize_window(&self, _: &str, _: &str) -> Result<(), AppError> {
        Ok(())
    }
    fn authorize_window_if_present(&self, _: &str, _: &str) -> Result<(), AppError> {
        Ok(())
    }
    fn read_tail(&self, _: &str, _: usize) -> Result<PtyTailResponse, AppError> {
        Err(AppError::new(ErrorCode::InternalError, "unused"))
    }
    fn inspect_runtime(&self, _: &str) -> Option<PtyRuntimeSnapshot> {
        None
    }
    fn read_lines_since(
        &self,
        _: &str,
        _: usize,
        _: Option<u64>,
    ) -> Result<PtyReadSlice, AppError> {
        Err(AppError::new(ErrorCode::PtyNotFound, "missing"))
    }
    fn kill_all(&self) {}
}

#[derive(Default)]
struct BusTestHost {
    emitted: Mutex<Vec<(String, OmniActionEvent)>>,
    dialogues: Mutex<Vec<(String, OmniDialoguePromptEvent)>>,
    prefer_zh: AtomicBool,
}

impl OmniHostBridge for BusTestHost {
    fn list_window_labels(&self) -> Vec<String> {
        vec!["main".to_string()]
    }
    fn focused_window_label(&self) -> Option<String> {
        Some("main".to_string())
    }
    fn focus_window(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn emit_omni_action(&self, window_label: &str, event: OmniActionEvent) -> Result<(), String> {
        if let Ok(mut g) = self.emitted.lock() {
            g.push((window_label.to_string(), event));
        }
        Ok(())
    }
    fn emit_omni_dialogue(
        &self,
        window_label: &str,
        event: OmniDialoguePromptEvent,
    ) -> Result<(), String> {
        if let Ok(mut g) = self.dialogues.lock() {
            g.push((window_label.to_string(), event));
        }
        Ok(())
    }
    fn emit_omni_review(&self, _: &str, _: OmniReviewPromptEvent) -> Result<(), String> {
        Ok(())
    }
    fn emit_omni_notify(&self, _: &str, _: OmniNotifyEvent) -> Result<(), String> {
        Ok(())
    }
    fn resolve_window_project_root(&self, _: &str) -> Option<String> {
        None
    }
    fn prefer_zh(&self) -> bool {
        self.prefer_zh.load(std::sync::atomic::Ordering::Relaxed)
    }
}

fn pane(
    pane_id: &str,
    pty_id: Option<&str>,
    status: PaneStatus,
    prod: bool,
    human_ts: Option<i64>,
) -> OmniPaneMirrorInput {
    OmniPaneMirrorInput {
        pane_id: pane_id.to_string(),
        tab_id: "tab-1".to_string(),
        mode: OmniPaneMode::Terminal,
        pty_id: pty_id.map(str::to_string),
        title: pane_id.to_string(),
        preset_id: Some("codex".to_string()),
        ai_session_id: None,
        status,
        live_cwd: Some("/tmp/repo".to_string()),
        worktree_root: None,
        worktree_branch: None,
        ssh_host_id: None,
        ssh_env_tag: prod.then_some(SshEnvTag::Prod),
        docker_container_id: None,
        active_ports: vec![],
        exit_code: None,
        unread_attention: false,
        attention_kind: None,
        human_last_input_at_ms: human_ts,
        human_locked: false,
    }
}

struct BusHarness {
    mirror: Arc<WorkspaceMirrorRegistry>,
    pty: Arc<BusTestPty>,
    host: Arc<BusTestHost>,
    dialogue: Arc<OmniDialogueBroker>,
    bus: Arc<OmniAgentBus>,
    dispatcher: Arc<OmniDispatcher>,
}

fn setup_bus_harness() -> BusHarness {
    let mirror = Arc::new(WorkspaceMirrorRegistry::default());
    let pty = Arc::new(BusTestPty::default());
    let host = Arc::new(BusTestHost::default());
    let dialogue = Arc::new(OmniDialogueBroker::new());
    let bus = Arc::new(OmniAgentBus::new());
    let secrets = Arc::new(InMemorySecretStore::default());
    let ssh = Arc::new(SshHostService::new(
        std::env::temp_dir().join("aiter-bus-disp-test"),
        secrets,
    ));
    let dispatcher = Arc::new(
        OmniDispatcher::new(
            Arc::clone(&mirror),
            Arc::clone(&pty) as Arc<dyn PtyManager>,
            ssh,
            EnvService::new(),
            Arc::new(AtomicBool::new(false)),
        )
        .with_dialogue(Arc::clone(&dialogue))
        .with_agent_bus(Arc::clone(&bus))
        .with_l2_timeout(Duration::from_millis(400))
        .with_spawn_ready_timeout(Duration::ZERO)
        .with_submit_delay(Duration::ZERO),
    );
    let now_ms = chrono::Utc::now().timestamp_millis();
    let mut panes = HashMap::new();
    panes.insert(
        "p-lead",
        pane("p-lead", Some("pty-lead"), PaneStatus::Running, false, None),
    );
    panes.insert(
        "p-rev",
        pane("p-rev", Some("pty-rev"), PaneStatus::Idle, false, None),
    );
    panes.insert(
        "p-human",
        pane(
            "p-human",
            Some("pty-human"),
            PaneStatus::Idle,
            false,
            Some(now_ms),
        ),
    );
    panes.insert(
        "p-prod",
        pane("p-prod", Some("pty-prod"), PaneStatus::Idle, true, None),
    );
    mirror.sync_window(OmniWindowMirrorSyncRequest {
        window_label: "main".to_string(),
        workspace_kind: WorkspaceKind::LocalProject,
        project_root: None,
        window_focused: true,
        sidebar_view: "tree".to_string(),
        sidebar_collapsed: false,
        active_tab_id: Some("tab-1".to_string()),
        tabs: vec![OmniTabMirror {
            id: "tab-1".to_string(),
            title: "Main".to_string(),
            root: OmniSplitNode::Leaf {
                pane_id: "p-lead".to_string(),
            },
            focused_pane_id: "p-lead".to_string(),
            zoomed_pane_id: None,
            pane_ids: vec![
                "p-lead".to_string(),
                "p-rev".to_string(),
                "p-human".to_string(),
                "p-prod".to_string(),
            ],
        }],
        panes: panes.into_values().collect(),
        glass: OmniGlassSnapshot::default(),
        synced_at_ms: now_ms,
    });
    BusHarness {
        mirror,
        pty,
        host,
        dialogue,
        bus,
        dispatcher,
    }
}

#[test]
fn register_send_broadcast_wake_safety_and_wait_for_reply_work() -> Result<(), String> {
    let h = setup_bus_harness();
    let lead_meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-lead".to_string()),
        ..OmniRequestMeta::default()
    };
    let rev_meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-rev".to_string()),
        ..OmniRequestMeta::default()
    };

    let prof = h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_agent_register",
        &json!({ "role": "reviewer", "capabilities": ["diff"] }),
        &rev_meta,
    )?;
    assert_eq!(prof["role"], "reviewer");
    let actions = h.host.emitted.lock().map_or_default(|g| g.clone());
    assert!(actions
        .iter()
        .any(|(_, e)| e.kind == "pane_role" && e.pane_id.as_deref() == Some("p-rev")));

    let bg_disp = Arc::clone(&h.dispatcher);
    let bg_host = Arc::clone(&h.host);
    let bg_meta = rev_meta.clone();
    let replier = thread::spawn(move || {
        thread::sleep(Duration::from_millis(35));
        let _ = bg_disp.dispatch(
            bg_host.as_ref(),
            "omni_agent_send",
            &json!({ "to": "p-lead", "kind": "reply", "body": "LGTM" }),
            &bg_meta,
        );
    });

    let send_res = h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_agent_send",
        &json!({
            "to": "reviewer",
            "kind": "review_req",
            "body": "Please review",
            "wakeIfIdle": true,
            "waitForReplySec": 1
        }),
        &lead_meta,
    )?;
    let _ = replier.join();
    assert_eq!(send_res["wokenPanes"], json!(["p-rev"]));
    assert_eq!(send_res["hopCount"], 1);
    assert_eq!(send_res["reply"]["body"], "LGTM");
    let _ = h.pty.take_writes();

    let bcast_approver = reply_next_hop_dialogue(&h, true);
    let bcast = h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_agent_send",
        &json!({ "to": "broadcast", "body": "Sync", "wakeIfIdle": true }),
        &lead_meta,
    )?;
    let _ = bcast_approver.join();
    let woken = bcast["wokenPanes"].as_array().cloned().unwrap_or_default();
    assert_eq!(woken, vec![json!("p-rev")]);
    Ok(())
}

fn reply_next_hop_dialogue(h: &BusHarness, approved: bool) -> thread::JoinHandle<()> {
    let bg_dialogue = Arc::clone(&h.dialogue);
    let bg_host = Arc::clone(&h.host);
    let existing_count = bg_host.dialogues.lock().map_or(0, |g| g.len());
    thread::spawn(move || {
        for _ in 0..80 {
            let req_id = bg_host.dialogues.lock().ok().and_then(|g| {
                (g.len() > existing_count)
                    .then(|| g.last().map(|(_, d)| d.request_id.clone()))
                    .flatten()
            });
            if let Some(id) = req_id {
                let _ = bg_dialogue.resolve_ask(OmniDialogueReplyRequest {
                    request_id: id,
                    approved,
                    selected_option_id: Some(if approved { "allow" } else { "deny" }.to_string()),
                    ..Default::default()
                });
                return;
            }
            thread::sleep(Duration::from_millis(5));
        }
    })
}

#[test]
fn six_hop_circuit_breaker_and_lease_whoami_cleanup_work() -> Result<(), String> {
    let h = setup_bus_harness();
    let lead_meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-lead".to_string()),
        ..OmniRequestMeta::default()
    };
    let rev_meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-rev".to_string()),
        ..OmniRequestMeta::default()
    };

    h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_agent_register",
        &json!({ "role": "reviewer" }),
        &rev_meta,
    )?;
    for _ in 0..MAX_AUTONOMOUS_HOPS {
        h.dispatcher.dispatch(
            h.host.as_ref(),
            "omni_agent_send",
            &json!({ "to": "reviewer", "body": "ping", "wakeIfIdle": true }),
            &lead_meta,
        )?;
    }

    let denier = reply_next_hop_dialogue(&h, false);
    let paused = h
        .dispatcher
        .dispatch(
            h.host.as_ref(),
            "omni_agent_send",
            &json!({ "to": "reviewer", "body": "hop7", "wakeIfIdle": true }),
            &lead_meta,
        )
        .err()
        .unwrap_or_default();
    let _ = denier.join();
    assert!(paused.contains("HOP_LIMIT_EXCEEDED"));

    let approver = reply_next_hop_dialogue(&h, true);
    let resumed = h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_agent_send",
        &json!({ "to": "reviewer", "body": "hop7-approved", "wakeIfIdle": true }),
        &lead_meta,
    )?;
    let _ = approver.join();
    assert_eq!(resumed["hopCount"], 1);

    h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_file_lease",
        &json!({ "action": "acquire", "paneId": "p-rev", "globs": ["src/features/omni/**"] }),
        &rev_meta,
    )?;
    let who = h
        .dispatcher
        .dispatch(h.host.as_ref(), "omni_whoami", &json!({}), &rev_meta)?;
    assert_eq!(who["heldLeases"], json!(["src/features/omni/**"]));

    h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_pane_close",
        &json!({ "paneId": "p-rev" }),
        &lead_meta,
    )?;
    assert_eq!(h.bus.list_pane_lease_globs("p-rev").len(), 0);
    assert!(h.bus.get_profile("p-rev").is_none());
    let snap = h
        .mirror
        .build_workspace_snapshot(h.pty.as_ref(), None, Some("main"), false);
    let rev_role = snap.windows[0]
        .panes
        .iter()
        .find(|p| p.pane_id == "p-rev")
        .and_then(|p| p.role.clone());
    assert!(rev_role.is_none());
    Ok(())
}

#[test]
fn dispatcher_audit_regression_guards_work() -> Result<(), String> {
    let h = setup_bus_harness();
    let lead_meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-lead".to_string()),
        ..OmniRequestMeta::default()
    };

    let tab_err = h
        .dispatcher
        .dispatch(
            h.host.as_ref(),
            "omni_tab_control",
            &json!({ "action": "close", "tabId": "tab-1" }),
            &lead_meta,
        )
        .err()
        .unwrap_or_default();
    assert!(tab_err.contains("PROD_LOCKED"));

    let bad_role = h
        .dispatcher
        .dispatch(
            h.host.as_ref(),
            "omni_agent_register",
            &json!({ "role": "bad\x1brole" }),
            &lead_meta,
        )
        .err()
        .unwrap_or_default();
    assert!(bad_role.contains("INVALID_INPUT"));

    let posted = h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_board_task",
        &json!({ "action": "post", "title": "Fix race" }),
        &lead_meta,
    )?;
    let task_id = posted["task"]["id"]
        .as_str()
        .ok_or("missing task id")?
        .to_string();
    h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_board_task",
        &json!({ "action": "update", "taskId": task_id, "changedFiles": ["a.rs"] }),
        &lead_meta,
    )?;
    let kept = h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_board_task",
        &json!({ "action": "update", "taskId": task_id, "status": "done" }),
        &lead_meta,
    )?;
    assert_eq!(kept["task"]["changedFiles"], json!(["a.rs"]));

    let other_win_meta = OmniRequestMeta {
        caller_window: Some("other-win".to_string()),
        caller_pane_id: Some("p-other".to_string()),
        ..OmniRequestMeta::default()
    };
    let denier = reply_next_hop_dialogue(&h, false);
    let inbox_err = h
        .dispatcher
        .dispatch(
            h.host.as_ref(),
            "omni_agent_inbox",
            &json!({ "paneId": "p-rev" }),
            &other_win_meta,
        )
        .err()
        .unwrap_or_default();
    let _ = denier.join();
    assert!(inbox_err.contains("L2_DENIED"));
    Ok(())
}

#[test]
fn zh_host_localizes_l2_and_hop_guard_dialogues() {
    let h = setup_bus_harness();
    h.host
        .prefer_zh
        .store(true, std::sync::atomic::Ordering::Relaxed);
    let other_win_meta = OmniRequestMeta {
        caller_window: Some("other-win".to_string()),
        caller_pane_id: Some("p-other".to_string()),
        ..OmniRequestMeta::default()
    };
    let denier = reply_next_hop_dialogue(&h, false);
    let err = h
        .dispatcher
        .dispatch(
            h.host.as_ref(),
            "omni_agent_inbox",
            &json!({ "paneId": "p-rev" }),
            &other_win_meta,
        )
        .err()
        .unwrap_or_default();
    let _ = denier.join();
    assert!(err.contains("L2_DENIED"));

    let hop_denier = reply_next_hop_dialogue(&h, false);
    let hop_err = h
        .dispatcher
        .request_hop_continue_confirmation(h.host.as_ref(), "main", Some("p-rev"), 6, None)
        .err()
        .unwrap_or_default();
    let _ = hop_denier.join();
    assert!(hop_err.contains("HOP_LIMIT_EXCEEDED"));

    let dialogues = h.host.dialogues.lock().map_or_default(|g| g.clone());
    assert_eq!(dialogues.len(), 2);
    assert!(dialogues[0].1.title.starts_with("跨窗口操作"));
    assert_eq!(dialogues[0].1.options[0].label, "允许");
    assert_eq!(dialogues[0].1.options[1].label, "拒绝");
    assert!(dialogues[1].1.title.contains("已达 6 跳"));
    assert_eq!(dialogues[1].1.options[0].label, "继续 (+6)");
    assert_eq!(dialogues[1].1.options[1].label, "暂停");
}

fn sync_bus_panes(mirror: &WorkspaceMirrorRegistry, panes: Vec<OmniPaneMirrorInput>) {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let pane_ids: Vec<String> = panes.iter().map(|p| p.pane_id.clone()).collect();
    mirror.sync_window(OmniWindowMirrorSyncRequest {
        window_label: "main".to_string(),
        workspace_kind: WorkspaceKind::LocalProject,
        project_root: None,
        window_focused: true,
        sidebar_view: "tree".to_string(),
        sidebar_collapsed: false,
        active_tab_id: Some("tab-1".to_string()),
        tabs: vec![OmniTabMirror {
            id: "tab-1".to_string(),
            title: "Main".to_string(),
            root: OmniSplitNode::Leaf {
                pane_id: "p-lead".to_string(),
            },
            focused_pane_id: "p-lead".to_string(),
            zoomed_pane_id: None,
            pane_ids,
        }],
        panes,
        glass: OmniGlassSnapshot::default(),
        synced_at_ms: now_ms,
    });
}

fn att_pane(pane_id: &str, pty_id: &str, kind: Option<AgentAttentionKind>) -> OmniPaneMirrorInput {
    let mut p = pane(pane_id, Some(pty_id), PaneStatus::Attention, false, None);
    p.attention_kind = kind;
    p
}

#[test]
fn smart_wake_defaults_respect_kind_broadcast_and_explicit_override() -> Result<(), String> {
    let h = setup_bus_harness();
    let lead_meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-lead".to_string()),
        ..OmniRequestMeta::default()
    };
    let rev_meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-rev".to_string()),
        ..OmniRequestMeta::default()
    };
    h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_agent_register",
        &json!({ "role": "reviewer" }),
        &rev_meta,
    )?;

    let untyped = h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_agent_send",
        &json!({ "to": "reviewer", "body": "ping" }),
        &lead_meta,
    )?;
    assert_eq!(untyped["wokenPanes"], json!(["p-rev"]));
    assert_eq!(untyped["wakePendingPanes"], json!([]));
    assert_ne!(h.pty.take_writes(), Vec::new());

    let task = h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_agent_send",
        &json!({ "to": "reviewer", "kind": "task", "body": "do work" }),
        &lead_meta,
    )?;
    assert_eq!(task["wokenPanes"], json!(["p-rev"]));
    assert_ne!(h.pty.take_writes(), Vec::new());

    let info = h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_agent_send",
        &json!({ "to": "reviewer", "kind": "info", "body": "fyi" }),
        &lead_meta,
    )?;
    assert_eq!(info["wokenPanes"], json!([]));
    assert_eq!(h.pty.take_writes(), Vec::new());

    let suppressed = h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_agent_send",
        &json!({ "to": "reviewer", "kind": "task", "wakeIfIdle": false, "body": "quiet" }),
        &lead_meta,
    )?;
    assert_eq!(suppressed["wokenPanes"], json!([]));
    assert_eq!(h.pty.take_writes(), Vec::new());

    let bcast_approver = reply_next_hop_dialogue(&h, true);
    let bcast = h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_agent_send",
        &json!({ "to": "broadcast", "body": "everyone" }),
        &lead_meta,
    )?;
    let _ = bcast_approver.join();
    assert_eq!(bcast["wokenPanes"], json!([]));
    assert_eq!(h.pty.take_writes(), Vec::new());
    Ok(())
}

#[test]
fn attention_wakeability_distinguishes_generic_from_interactive_prompts() -> Result<(), String> {
    let h = setup_bus_harness();
    sync_bus_panes(
        &h.mirror,
        vec![
            pane("p-lead", Some("pty-lead"), PaneStatus::Running, false, None),
            att_pane("p-att-gen", "pty-gen", Some(AgentAttentionKind::Generic)),
            att_pane("p-att-none", "pty-none", None),
            att_pane(
                "p-att-perm",
                "pty-perm",
                Some(AgentAttentionKind::Permission),
            ),
            att_pane("p-att-q", "pty-q", Some(AgentAttentionKind::Question)),
            att_pane("p-att-auth", "pty-auth", Some(AgentAttentionKind::Auth)),
        ],
    );
    let lead_meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-lead".to_string()),
        ..OmniRequestMeta::default()
    };
    for id in ["p-att-gen", "p-att-none"] {
        let res = h.dispatcher.dispatch(
            h.host.as_ref(),
            "omni_agent_send",
            &json!({ "to": id, "kind": "task", "body": "wake" }),
            &lead_meta,
        )?;
        assert_eq!(res["wokenPanes"], json!([id]));
        assert_ne!(h.pty.take_writes(), Vec::new());
    }
    for id in ["p-att-perm", "p-att-q", "p-att-auth"] {
        let res = h.dispatcher.dispatch(
            h.host.as_ref(),
            "omni_agent_send",
            &json!({ "to": id, "kind": "task", "body": "hold" }),
            &lead_meta,
        )?;
        assert_eq!(res["wokenPanes"], json!([]));
        assert_eq!(res["wakePendingPanes"], json!([]));
        assert_eq!(h.pty.take_writes(), Vec::new());
    }
    Ok(())
}

#[test]
fn deferred_wake_fires_on_waiting_cancels_on_inbox_read_and_dedups() -> Result<(), String> {
    let h = setup_bus_harness();
    let busy_panes = |status: PaneStatus| {
        vec![
            pane("p-lead", Some("pty-lead"), PaneStatus::Running, false, None),
            pane("p-busy", Some("pty-busy"), status, false, None),
        ]
    };
    sync_bus_panes(&h.mirror, busy_panes(PaneStatus::Running));
    let lead_meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-lead".to_string()),
        ..OmniRequestMeta::default()
    };
    let busy_meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-busy".to_string()),
        ..OmniRequestMeta::default()
    };
    h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_agent_register",
        &json!({ "role": "verifier" }),
        &busy_meta,
    )?;

    // Two rapid messages while Running should deduplicate to 1 wake once Waiting.
    let first = h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_agent_send",
        &json!({ "to": "verifier", "kind": "task", "body": "step 1" }),
        &lead_meta,
    )?;
    let second = h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_agent_send",
        &json!({ "to": "verifier", "kind": "task", "body": "step 2" }),
        &lead_meta,
    )?;
    assert_eq!(first["wokenPanes"], json!([]));
    assert_eq!(first["wakePendingPanes"], json!(["p-busy"]));
    assert_eq!(second["wakePendingPanes"], json!(["p-busy"]));
    thread::sleep(Duration::from_millis(60));
    assert_eq!(h.pty.take_writes(), Vec::new());

    sync_bus_panes(&h.mirror, busy_panes(PaneStatus::Waiting));
    let mut writes = Vec::new();
    for _ in 0..40 {
        writes.extend(h.pty.take_writes());
        if writes.len() >= 2 {
            break;
        }
        thread::sleep(Duration::from_millis(30));
    }
    thread::sleep(Duration::from_millis(180));
    writes.extend(h.pty.take_writes());
    assert_eq!(writes.len(), 2);
    assert_eq!(writes[1].1, b"\r");
    assert_eq!(h.bus.check_or_reset_hops("main", None), 1);

    // If inbox is already read while Running, deferred wake cancels when Waiting arrives.
    let _ = h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_agent_inbox",
        &json!({ "unreadOnly": false }),
        &busy_meta,
    )?;
    h.bus.reset_hops("main", None);
    sync_bus_panes(&h.mirror, busy_panes(PaneStatus::Running));
    let third = h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_agent_send",
        &json!({ "to": "verifier", "kind": "task", "body": "step 3" }),
        &lead_meta,
    )?;
    assert_eq!(third["wakePendingPanes"], json!(["p-busy"]));
    let inbox =
        h.dispatcher
            .dispatch(h.host.as_ref(), "omni_agent_inbox", &json!({}), &busy_meta)?;
    assert!(!inbox["messages"].as_array().is_some_and(Vec::is_empty));
    sync_bus_panes(&h.mirror, busy_panes(PaneStatus::Waiting));
    thread::sleep(Duration::from_millis(200));
    assert_eq!(h.pty.take_writes(), Vec::new());
    assert_eq!(h.bus.check_or_reset_hops("main", None), 0);
    Ok(())
}

#[test]
fn deferred_wake_supports_cross_window_targets_and_brief_human_activity() -> Result<(), String> {
    let h = setup_bus_harness();
    h.mirror.sync_window(OmniWindowMirrorSyncRequest {
        window_label: "win-secondary".to_string(),
        workspace_kind: WorkspaceKind::LocalProject,
        project_root: None,
        window_focused: false,
        sidebar_view: "tree".to_string(),
        sidebar_collapsed: false,
        active_tab_id: Some("tab-2".to_string()),
        tabs: vec![OmniTabMirror {
            id: "tab-2".to_string(),
            title: "Secondary".to_string(),
            root: OmniSplitNode::Leaf {
                pane_id: "p-win2".to_string(),
            },
            focused_pane_id: "p-win2".to_string(),
            zoomed_pane_id: None,
            pane_ids: vec!["p-win2".to_string()],
        }],
        panes: vec![pane(
            "p-win2",
            Some("pty-win2"),
            PaneStatus::Running,
            false,
            None,
        )],
        glass: OmniGlassSnapshot::default(),
        synced_at_ms: 1_700_000_000_000,
    });
    let lead_meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-lead".to_string()),
        ..OmniRequestMeta::default()
    };
    let win2_meta = OmniRequestMeta {
        caller_window: Some("win-secondary".to_string()),
        caller_pane_id: Some("p-win2".to_string()),
        ..OmniRequestMeta::default()
    };
    h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_agent_register",
        &json!({ "role": "recheck" }),
        &win2_meta,
    )?;

    let approver = reply_next_hop_dialogue(&h, true);
    let sent = h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_agent_send",
        &json!({ "to": "recheck", "kind": "task", "body": "check across window" }),
        &lead_meta,
    )?;
    let _ = approver.join();
    assert_eq!(sent["wakePendingPanes"], json!(["p-win2"]));

    // Transition cross-window pane to Idle (as Codex OSC 7501 does once idle).
    h.mirror.sync_window(OmniWindowMirrorSyncRequest {
        window_label: "win-secondary".to_string(),
        workspace_kind: WorkspaceKind::LocalProject,
        project_root: None,
        window_focused: false,
        sidebar_view: "tree".to_string(),
        sidebar_collapsed: false,
        active_tab_id: Some("tab-2".to_string()),
        tabs: vec![OmniTabMirror {
            id: "tab-2".to_string(),
            title: "Secondary".to_string(),
            root: OmniSplitNode::Leaf {
                pane_id: "p-win2".to_string(),
            },
            focused_pane_id: "p-win2".to_string(),
            zoomed_pane_id: None,
            pane_ids: vec!["p-win2".to_string()],
        }],
        panes: vec![pane(
            "p-win2",
            Some("pty-win2"),
            PaneStatus::Idle,
            false,
            None,
        )],
        glass: OmniGlassSnapshot::default(),
        synced_at_ms: 1_700_000_001_000,
    });

    let mut writes = Vec::new();
    for _ in 0..40 {
        writes.extend(h.pty.take_writes());
        if writes.len() >= 2 {
            break;
        }
        thread::sleep(Duration::from_millis(30));
    }
    assert_eq!(writes.len(), 2);
    assert_eq!(writes[0].0, "pty-win2");
    assert_eq!(writes[1].1, b"\r");
    Ok(())
}

#[test]
fn dispatcher_routes_window_scoped_shared_context_set_get_list_delete() -> Result<(), String> {
    let h = setup_bus_harness();
    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-lead".to_string()),
        ..Default::default()
    };
    let set = h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_shared_context",
        &json!({ "action": "set", "key": "contract.addr", "value": "0xabc", "ttlSec": 120 }),
        &meta,
    )?;
    assert_eq!(set["entry"]["updatedByPaneId"], "p-lead");

    let list = h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_shared_context",
        &json!({ "action": "list", "prefix": "contract." }),
        &meta,
    )?;
    assert_eq!(list["entries"][0]["value"], "0xabc");

    let del = h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_shared_context",
        &json!({ "action": "delete", "key": "contract.addr" }),
        &meta,
    )?;
    assert_eq!(del["deleted"], true);

    // Cross-window shared_context access must trigger L2 confirmation
    let cross_err = h
        .dispatcher
        .dispatch(
            h.host.as_ref(),
            "omni_shared_context",
            &json!({ "action": "set", "windowLabel": "win-2", "key": "k", "value": "v" }),
            &meta,
        )
        .err()
        .unwrap_or_default();
    assert!(cross_err.contains("L2_TIMEOUT"), "got: {cross_err}");
    Ok(())
}

#[test]
fn external_tokens_and_cross_window_reads_are_isolated_and_cancels_share_registry() {
    let h = setup_bus_harness();
    let ext_meta = OmniRequestMeta {
        caller_window: None,
        caller_pane_id: None,
        is_external_token: true,
        mcp_request_id: Some("req-ext-1".to_string()),
        ..Default::default()
    };

    // External token cannot impersonate a focused pane in inbox without explicit paneId
    let ext_inbox_err = h
        .dispatcher
        .dispatch(h.host.as_ref(), "omni_agent_inbox", &json!({}), &ext_meta)
        .err()
        .unwrap_or_default();
    assert!(
        ext_inbox_err.contains("explicit `paneId`"),
        "got: {ext_inbox_err}"
    );

    // Cross-window board list & lease list must require L2 confirmation
    let other_meta = OmniRequestMeta {
        caller_window: Some("win-2".to_string()),
        caller_pane_id: Some("p-other".to_string()),
        ..Default::default()
    };
    let board_err = h
        .dispatcher
        .dispatch(
            h.host.as_ref(),
            "omni_board_task",
            &json!({ "action": "list", "windowLabel": "main" }),
            &other_meta,
        )
        .err()
        .unwrap_or_default();
    assert!(board_err.contains("L2_TIMEOUT"), "got: {board_err}");

    let lease_err = h
        .dispatcher
        .dispatch(
            h.host.as_ref(),
            "omni_file_lease",
            &json!({ "action": "list", "windowLabel": "main" }),
            &other_meta,
        )
        .err()
        .unwrap_or_default();
    assert!(lease_err.contains("L2_TIMEOUT"), "got: {lease_err}");

    let inspect_err = h
        .dispatcher
        .dispatch(
            h.host.as_ref(),
            "omni_context_inspect",
            &json!({ "windowLabel": "main", "includeGit": false, "includeDiagnostics": false }),
            &other_meta,
        )
        .err()
        .unwrap_or_default();
    assert!(inspect_err.contains("L2_TIMEOUT"), "got: {inspect_err}");
}

#[test]
fn cancels_share_registry_across_dispatchers() -> Result<(), String> {
    let h = setup_bus_harness();
    let cancels = crate::services::omni::new_cancel_registry();
    let d1 = Arc::new(
        OmniDispatcher::new(
            Arc::clone(&h.mirror),
            Arc::clone(&h.pty) as Arc<dyn PtyManager>,
            Arc::clone(&h.dispatcher.ssh_service),
            h.dispatcher.env_service.clone(),
            Arc::clone(&h.dispatcher.stop),
        )
        .with_dialogue(Arc::clone(&h.dialogue))
        .with_agent_bus(Arc::clone(&h.bus))
        .with_cancels(Arc::clone(&cancels)),
    );
    let d2 = Arc::new(
        OmniDispatcher::new(
            Arc::clone(&h.mirror),
            Arc::clone(&h.pty) as Arc<dyn PtyManager>,
            Arc::clone(&h.dispatcher.ssh_service),
            h.dispatcher.env_service.clone(),
            Arc::clone(&h.dispatcher.stop),
        )
        .with_dialogue(Arc::clone(&h.dialogue))
        .with_agent_bus(Arc::clone(&h.bus))
        .with_cancels(Arc::clone(&cancels)),
    );
    let cancel_host = Arc::clone(&h.host);
    let waiter = std::thread::spawn(move || {
        let m = OmniRequestMeta {
            caller_window: Some("main".to_string()),
            caller_pane_id: Some("p-lead".to_string()),
            mcp_request_id: Some("req-shared-99".to_string()),
            ..Default::default()
        };
        d1.dispatch(
            cancel_host.as_ref(),
            "omni_agent_inbox",
            &json!({ "paneId": "p-lead", "waitTimeoutSec": 5 }),
            &m,
        )
    });
    std::thread::sleep(std::time::Duration::from_millis(60));
    let cancelled = d2.dispatch(
        h.host.as_ref(),
        "omni_cancel_request",
        &json!({ "externalRequestId": "req-shared-99" }),
        &OmniRequestMeta::default(),
    )?;
    assert_eq!(cancelled["cancelled"], true);
    let wait_res = waiter.join().map_err(|_| "join failed")?;
    assert!(
        wait_res.err().is_some_and(|e| e.contains("CANCELLED")),
        "shared CancelRegistry must cancel wait on peer dispatcher"
    );
    Ok(())
}

#[test]
fn agent_role_sanitization_and_ai_only_wake_prevent_shell_injection() -> Result<(), String> {
    let h = setup_bus_harness();
    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-lead".to_string()),
        ..Default::default()
    };

    for bad_role in [";touch /tmp/pwn;", "$(whoami)", "a|b"] {
        let reg_err = h
            .dispatcher
            .dispatch(
                h.host.as_ref(),
                "omni_agent_register",
                &json!({ "role": bad_role }),
                &meta,
            )
            .err()
            .unwrap_or_default();
        assert!(reg_err.contains("INVALID_INPUT"), "got: {reg_err}");
    }

    // Idle plain `shell` pane must NOT be woken via `wakeIfIdle` (must use `omni_pane_send` L2).
    let now_ms = chrono::Utc::now().timestamp_millis();
    let mut shell_pane = pane(
        "p-shell",
        Some("pty-shell"),
        PaneStatus::Waiting,
        false,
        None,
    );
    shell_pane.preset_id = Some("shell".to_string());
    h.mirror.sync_window(OmniWindowMirrorSyncRequest {
        window_label: "main".to_string(),
        workspace_kind: WorkspaceKind::LocalProject,
        project_root: Some("/tmp/repo".to_string()),
        window_focused: true,
        sidebar_view: "tree".to_string(),
        sidebar_collapsed: false,
        active_tab_id: Some("tab-1".to_string()),
        tabs: vec![],
        panes: vec![
            pane("p-lead", Some("pty-lead"), PaneStatus::Running, false, None),
            shell_pane,
        ],
        glass: OmniGlassSnapshot::default(),
        synced_at_ms: now_ms,
    });

    let sent = h.dispatcher.dispatch(
        h.host.as_ref(),
        "omni_agent_send",
        &json!({ "to": "p-shell", "body": "ls", "wakeIfIdle": true }),
        &meta,
    )?;
    assert_eq!(sent["wokenPanes"], json!([]));
    assert!(h.pty.writes.lock().is_ok_and(|g| g.is_empty()));
    Ok(())
}
