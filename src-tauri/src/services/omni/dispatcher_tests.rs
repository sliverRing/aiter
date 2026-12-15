use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use chrono::Utc;
use serde_json::json;

use super::dispatcher::{OmniDispatcher, OmniHostBridge, OmniRequestMeta};
use super::{OmniDialogueBroker, WorkspaceMirrorRegistry};
use crate::contracts::{
    LayoutDirection, OmniActionEvent, OmniDialogueDismissEvent, OmniDialoguePromptEvent,
    OmniDialogueReplyRequest, OmniGlassSnapshot, OmniNotifyEvent, OmniPaneMirrorInput,
    OmniPaneMode, OmniPresetInfo, OmniReviewLineComment, OmniReviewPromptEvent,
    OmniReviewReplyRequest, OmniSplitNode, OmniTabMirror, OmniWindowMirrorSyncRequest, PaneStatus,
    PtySpawnRequest, PtySpawnResponse, PtyTailResponse, SshEnvTag, WorkspaceKind,
};
use crate::error::{AppError, ErrorCode};
use crate::services::env_probe::EnvService;
use crate::services::platform::secret_store::InMemorySecretStore;
use crate::services::pty_runner::{PtyEventSink, PtyOutputSink};
use crate::services::pty_service::{PtyManager, PtyReadSlice, PtyRuntimeSnapshot};
use crate::services::ssh_service::SshHostService;

#[derive(Default)]
struct DispatcherTestPty {
    writes: Mutex<Vec<(String, Vec<u8>)>>,
    runtimes: Mutex<HashMap<String, PtyRuntimeSnapshot>>,
    slices: Mutex<HashMap<String, PtyReadSlice>>,
}

impl DispatcherTestPty {
    fn set_runtime(&self, snap: PtyRuntimeSnapshot) {
        if let Ok(mut g) = self.runtimes.lock() {
            g.insert(snap.pty_id.clone(), snap);
        }
    }

    fn set_slice(&self, slice: PtyReadSlice) {
        if let Ok(mut g) = self.slices.lock() {
            g.insert(slice.pty_id.clone(), slice);
        }
    }

    fn take_writes(&self) -> Vec<(String, Vec<u8>)> {
        self.writes
            .lock()
            .map_or_default(|mut g| std::mem::take(&mut *g))
    }
}

impl PtyManager for DispatcherTestPty {
    fn spawn(
        &self,
        _: &PtySpawnRequest,
        _: Option<&str>,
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
    fn inspect_runtime(&self, pty_id: &str) -> Option<PtyRuntimeSnapshot> {
        self.runtimes.lock().ok()?.get(pty_id).cloned()
    }
    fn read_lines_since(
        &self,
        pty_id: &str,
        _: usize,
        _: Option<u64>,
    ) -> Result<PtyReadSlice, AppError> {
        self.slices
            .lock()
            .ok()
            .and_then(|g| g.get(pty_id).cloned())
            .ok_or_else(|| AppError::new(ErrorCode::PtyNotFound, "missing"))
    }
    fn kill_all(&self) {}
}

type PromptHandler = Box<dyn FnOnce(String) + Send>;

#[derive(Default)]
struct MockHostBridge {
    next_prompt: Mutex<Option<PromptHandler>>,
    emitted: Mutex<Vec<(String, OmniActionEvent)>>,
    dialogues: Mutex<Vec<(String, OmniDialoguePromptEvent)>>,
    dismissed: Mutex<Vec<(String, String)>>,
    reviews: Mutex<Vec<(String, OmniReviewPromptEvent)>>,
    notifies: Mutex<Vec<(String, OmniNotifyEvent)>>,
    focused: Mutex<Option<String>>,
    presets: Mutex<Vec<OmniPresetInfo>>,
}

impl OmniHostBridge for MockHostBridge {
    fn list_window_labels(&self) -> Vec<String> {
        vec!["main".to_string(), "win-2".to_string()]
    }
    fn focused_window_label(&self) -> Option<String> {
        self.focused.lock().ok()?.clone()
    }
    fn focus_window(&self, window_label: &str) -> Result<(), String> {
        if let Ok(mut g) = self.focused.lock() {
            *g = Some(window_label.to_string());
        }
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
        if let Some(reply) = self.next_prompt.lock().map_err(|_| "prompt hook")?.take() {
            reply(event.request_id.clone());
        }
        if let Ok(mut g) = self.dialogues.lock() {
            g.push((window_label.to_string(), event));
        }
        Ok(())
    }
    fn emit_omni_dialogue_dismissed(
        &self,
        window_label: &str,
        event: OmniDialogueDismissEvent,
    ) -> Result<(), String> {
        if let Ok(mut g) = self.dismissed.lock() {
            g.push((window_label.to_string(), event.request_id));
        }
        Ok(())
    }
    fn emit_omni_review(
        &self,
        window_label: &str,
        event: OmniReviewPromptEvent,
    ) -> Result<(), String> {
        if let Ok(mut g) = self.reviews.lock() {
            g.push((window_label.to_string(), event));
        }
        Ok(())
    }
    fn emit_omni_notify(&self, window_label: &str, event: OmniNotifyEvent) -> Result<(), String> {
        if let Ok(mut g) = self.notifies.lock() {
            g.push((window_label.to_string(), event));
        }
        Ok(())
    }
    fn resolve_window_project_root(&self, _: &str) -> Option<String> {
        None
    }
    fn has_project_preset(&self, label: &str, preset_id: &str) -> bool {
        label == "main" && preset_id == "CustomCli"
    }

    fn list_presets(&self) -> Vec<OmniPresetInfo> {
        self.presets.lock().map_or_default(|g| g.clone())
    }
}

fn pane(
    pane_id: &str,
    tab_id: &str,
    pty_id: Option<&str>,
    status: PaneStatus,
    prod: bool,
    human_ts: Option<i64>,
) -> OmniPaneMirrorInput {
    OmniPaneMirrorInput {
        pane_id: pane_id.to_string(),
        tab_id: tab_id.to_string(),
        mode: OmniPaneMode::Terminal,
        pty_id: pty_id.map(str::to_string),
        title: pane_id.to_string(),
        preset_id: Some("claude".to_string()),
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

struct TestHarness {
    dispatcher: Arc<OmniDispatcher>,
    pty: Arc<DispatcherTestPty>,
    host: Arc<MockHostBridge>,
    dialogue: Arc<OmniDialogueBroker>,
}

fn sync_default_test_windows(mirror: &WorkspaceMirrorRegistry) {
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
            root: OmniSplitNode::Split {
                id: "s1".to_string(),
                direction: LayoutDirection::Horizontal,
                ratio: 0.5,
                first: Box::new(OmniSplitNode::Leaf {
                    pane_id: "p-caller".to_string(),
                }),
                second: Box::new(OmniSplitNode::Leaf {
                    pane_id: "p-idle".to_string(),
                }),
            },
            focused_pane_id: "p-caller".to_string(),
            zoomed_pane_id: None,
            pane_ids: vec!["p-caller".to_string(), "p-idle".to_string()],
        }],
        panes: vec![
            pane(
                "p-caller",
                "tab-1",
                Some("pty-caller"),
                PaneStatus::Running,
                false,
                None,
            ),
            pane(
                "p-idle",
                "tab-1",
                Some("pty-idle"),
                PaneStatus::Idle,
                false,
                None,
            ),
            pane(
                "p-prod",
                "tab-prod",
                Some("pty-prod"),
                PaneStatus::Idle,
                true,
                None,
            ),
            pane(
                "p-human",
                "tab-human",
                Some("pty-human"),
                PaneStatus::Idle,
                false,
                Some(Utc::now().timestamp_millis()),
            ),
        ],
        glass: OmniGlassSnapshot::default(),
        synced_at_ms: 100,
    });
    mirror.sync_window(OmniWindowMirrorSyncRequest {
        window_label: "win-2".to_string(),
        workspace_kind: WorkspaceKind::LocalProject,
        project_root: None,
        window_focused: false,
        sidebar_view: "tree".to_string(),
        sidebar_collapsed: false,
        active_tab_id: Some("tab-2".to_string()),
        tabs: vec![],
        panes: vec![pane(
            "p-other",
            "tab-2",
            Some("pty-other"),
            PaneStatus::Idle,
            false,
            None,
        )],
        glass: OmniGlassSnapshot::default(),
        synced_at_ms: 100,
    });
}

fn setup_dispatcher() -> TestHarness {
    let mirror = Arc::new(WorkspaceMirrorRegistry::default());
    let pty = Arc::new(DispatcherTestPty::default());
    let dialogue = Arc::new(OmniDialogueBroker::new());
    let secrets = Arc::new(InMemorySecretStore::default());
    let ssh = Arc::new(SshHostService::new(
        std::env::temp_dir().join("aiter-disp-test"),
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
        .with_l2_timeout(Duration::from_millis(30))
        .with_spawn_ready_timeout(Duration::ZERO)
        .with_submit_delay(Duration::ZERO),
    );
    sync_default_test_windows(&mirror);
    TestHarness {
        dispatcher,
        pty,
        host: Arc::new(MockHostBridge {
            presets: Mutex::new(
                crate::services::presets_builtin::builtin_presets()
                    .into_iter()
                    .map(|p| OmniPresetInfo {
                        id: p.id,
                        name: p.name,
                        short_label: p.short_label,
                        command: p.command,
                        args: p.args,
                        builtin: true,
                        enabled: true,
                        installed: true,
                        resolved_path: None,
                    })
                    .collect(),
            ),
            ..MockHostBridge::default()
        }),
        dialogue,
    }
}

#[test]
fn dispatcher_enforces_prod_human_cross_window_destructive_and_spawn_limit_fuses(
) -> Result<(), String> {
    let TestHarness {
        dispatcher,
        pty,
        host,
        ..
    } = setup_dispatcher();
    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-caller".to_string()),
        ..OmniRequestMeta::default()
    };

    let prod_err = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_pane_send",
            &json!({ "paneId": "p-prod", "text": "rm -rf /" }),
            &meta,
        )
        .err()
        .unwrap_or_default();
    assert!(prod_err.contains("PROD_LOCKED"));

    let human_err = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_pane_send",
            &json!({ "paneId": "p-human", "text": "ls" }),
            &meta,
        )
        .err()
        .unwrap_or_default();
    assert!(human_err.contains("HUMAN_ACTIVE_IN_PANE"));

    let cross_err = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_pane_send",
            &json!({ "paneId": "p-other", "text": "ls" }),
            &meta,
        )
        .err()
        .unwrap_or_default();
    assert!(cross_err.contains("L2_TIMEOUT"));

    let close_err = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_tab_control",
            &json!({ "action": "close", "tabId": "tab-1" }),
            &meta,
        )
        .err()
        .unwrap_or_default();
    assert!(close_err.contains("L2_TIMEOUT"));

    dispatcher.dispatch(
        host.as_ref(),
        "omni_pane_send",
        &json!({ "paneId": "p-caller", "text": "pwd" }),
        &meta,
    )?;
    let writes = pty.take_writes();
    assert_eq!(writes.len(), 2);
    assert_eq!(writes[0].1, b"\x1b[200~pwd\x1b[201~");
    assert_eq!(writes[1].1, b"\r");

    for i in 0..4 {
        dispatcher.dispatch(
            host.as_ref(),
            "omni_pane_spawn",
            &json!({ "presetId": "codex", "role": format!("worker-{i}") }),
            &meta,
        )?;
    }
    let limit_err = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_pane_spawn",
            &json!({ "presetId": "codex" }),
            &meta,
        )
        .err()
        .unwrap_or_default();
    assert!(limit_err.contains("PANE_LIMIT_EXCEEDED"));
    Ok(())
}

#[test]
fn dispatcher_handles_pane_wait_and_glass_and_context_inspect() -> Result<(), String> {
    let TestHarness {
        dispatcher,
        pty,
        host,
        ..
    } = setup_dispatcher();
    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-caller".to_string()),
        ..OmniRequestMeta::default()
    };

    pty.set_runtime(PtyRuntimeSnapshot {
        pty_id: "pty-idle".to_string(),
        window_label: "main".to_string(),
        pane_id: Some("p-idle".to_string()),
        preset_id: Some("shell".to_string()),
        ssh_host_id: None,
        pid: Some(1234),
        live_cwd: Some("/tmp/repo".to_string()),
        status: PaneStatus::Idle,
        detected_ports: vec![3000],
        last_command_exit_code: Some(0),
        buffer_cursor: 2,
    });
    pty.set_slice(PtyReadSlice {
        pty_id: "pty-idle".to_string(),
        lines: vec!["Listening on :3000".to_string()],
        next_cursor: 2,
        truncated: false,
        total_buffered: 2,
    });

    let wait_res = dispatcher.dispatch(
        host.as_ref(),
        "omni_pane_wait",
        &json!({ "paneId": "p-idle", "until": "pattern", "pattern": "Listening on", "sinceCursor": 0, "timeoutSec": 1 }),
        &meta,
    )?;
    assert_eq!(wait_res["matched"], true);
    assert_eq!(wait_res["matchedLine"], "Listening on :3000");

    dispatcher.dispatch(
        host.as_ref(),
        "omni_glass_control",
        &json!({ "action": "preview", "title": "Arch", "markdown": "# Plan" }),
        &meta,
    )?;
    let emitted = host.emitted.lock().map_or_default(|g| g.clone());
    assert_eq!(emitted.len(), 1);
    assert_eq!(emitted[0].1.kind, "glass_preview");

    let ctx_res = dispatcher.dispatch(
        host.as_ref(),
        "omni_context_inspect",
        &json!({ "includeGit": false }),
        &meta,
    )?;
    assert_eq!(ctx_res["windowLabel"], "main");
    Ok(())
}

#[test]
fn pane_send_cursor_prevents_fast_wait_race_and_tab_create_plus_pane_close_work(
) -> Result<(), String> {
    let TestHarness {
        dispatcher,
        pty,
        host,
        ..
    } = setup_dispatcher();
    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-caller".to_string()),
        ..OmniRequestMeta::default()
    };

    pty.set_runtime(PtyRuntimeSnapshot {
        pty_id: "pty-caller".to_string(),
        window_label: "main".to_string(),
        pane_id: Some("p-caller".to_string()),
        preset_id: Some("shell".to_string()),
        ssh_host_id: None,
        pid: Some(1234),
        live_cwd: Some("/tmp/repo".to_string()),
        status: PaneStatus::Idle,
        detected_ports: vec![],
        last_command_exit_code: Some(0),
        buffer_cursor: 5,
    });

    let send_res = dispatcher.dispatch(
        host.as_ref(),
        "omni_pane_send",
        &json!({ "paneId": "p-caller", "text": "echo FAST" }),
        &meta,
    )?;
    assert_eq!(send_res["cursor"], 5);

    // Simulate command finishing and mirror cursor jumping to 6 before `pane_wait` starts.
    pty.set_slice(PtyReadSlice {
        pty_id: "pty-caller".to_string(),
        lines: vec!["FAST-DONE".to_string()],
        next_cursor: 6,
        truncated: false,
        total_buffered: 6,
    });
    let wait_res = dispatcher.dispatch(
        host.as_ref(),
        "omni_pane_wait",
        &json!({ "paneId": "p-caller", "until": "pattern", "pattern": "FAST-DONE", "timeoutSec": 1 }),
        &meta,
    )?;
    assert_eq!(wait_res["matched"], true);
    assert_eq!(wait_res["matchedLine"], "FAST-DONE");

    let tab_res = dispatcher.dispatch(
        host.as_ref(),
        "omni_tab_control",
        &json!({ "action": "create", "title": "WorkerTab" }),
        &meta,
    )?;
    assert!(tab_res["tabId"]
        .as_str()
        .is_some_and(|s| s.starts_with("omni-tab-")));
    assert!(tab_res["paneId"]
        .as_str()
        .is_some_and(|s| s.starts_with("omni-pane-")));

    let close_idle = dispatcher.dispatch(
        host.as_ref(),
        "omni_pane_close",
        &json!({ "paneId": "p-idle" }),
        &meta,
    )?;
    assert_eq!(close_idle["closed"], true);

    let prod_err = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_pane_close",
            &json!({ "paneId": "p-prod" }),
            &meta,
        )
        .err()
        .unwrap_or_default();
    assert!(prod_err.contains("PROD_LOCKED"));
    Ok(())
}

#[test]
fn ui_ask_and_notify_roundtrip() -> Result<(), String> {
    let TestHarness {
        dispatcher,
        host,
        dialogue,
        ..
    } = setup_dispatcher();
    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-caller".to_string()),
        ..OmniRequestMeta::default()
    };

    let d_clone = Arc::clone(&dispatcher);
    let h_clone = Arc::clone(&host);
    let m_clone = meta.clone();
    let ask_handle = thread::spawn(move || {
        d_clone.dispatch(
            h_clone.as_ref(),
            "omni_ui_ask",
            &json!({
                "title": "Deploy staging?",
                "kind": "choice",
                "options": [
                    { "id": "yes", "label": "Yes" },
                    { "id": "no", "label": "No", "destructive": true }
                ],
                "timeoutSec": 5
            }),
            &m_clone,
        )
    });

    let ask_req_id = loop {
        let maybe = host
            .dialogues
            .lock()
            .ok()
            .and_then(|g| g.last().map(|(_, e)| e.request_id.clone()));
        if let Some(id) = maybe {
            break id;
        }
        thread::sleep(Duration::from_millis(5));
    };
    dialogue
        .resolve_ask(OmniDialogueReplyRequest {
            request_id: ask_req_id,
            approved: true,
            selected_option_id: Some("yes".to_string()),
            ..Default::default()
        })
        .map_err(|e| format!("{e:?}"))?;
    let ask_res = ask_handle
        .join()
        .map_err(|_| "ask join failed".to_string())??;
    assert_eq!(ask_res["approved"], true);
    assert_eq!(ask_res["selectedOptionId"], "yes");

    let notify_res = dispatcher.dispatch(
        host.as_ref(),
        "omni_ui_notify",
        &json!({ "title": "Build done", "body": "All green", "level": "success", "osNotify": true }),
        &meta,
    )?;
    assert_eq!(notify_res["notified"], true);
    Ok(())
}

#[test]
fn ui_review_roundtrip() -> Result<(), String> {
    let TestHarness {
        dispatcher,
        host,
        dialogue,
        ..
    } = setup_dispatcher();
    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-caller".to_string()),
        ..OmniRequestMeta::default()
    };

    let rev_handle = thread::spawn({
        let d_rev = Arc::clone(&dispatcher);
        let h_rev = Arc::clone(&host);
        let m_rev = meta.clone();
        move || {
            d_rev.dispatch(
                h_rev.as_ref(),
                "omni_ui_review",
                &json!({ "path": "src/main.rs", "summary": "Check refactor", "timeoutSec": 5 }),
                &m_rev,
            )
        }
    });
    let rev_req_id = loop {
        let maybe = host
            .reviews
            .lock()
            .ok()
            .and_then(|g| g.last().map(|(_, e)| e.request_id.clone()));
        if let Some(id) = maybe {
            break id;
        }
        thread::sleep(Duration::from_millis(5));
    };
    dialogue
        .resolve_review(OmniReviewReplyRequest {
            request_id: rev_req_id,
            approved: true,
            summary_comment: Some("LGTM".to_string()),
            line_comments: vec![OmniReviewLineComment {
                file_path: None,
                line: 10,
                side: "new".to_string(),
                comment: "clean".to_string(),
            }],
        })
        .map_err(|e| format!("{e:?}"))?;
    let rev_res = rev_handle
        .join()
        .map_err(|_| "rev join failed".to_string())??;
    assert_eq!(rev_res["approved"], true);
    assert_eq!(rev_res["summaryComment"], "LGTM");
    Ok(())
}

#[test]
fn tab_zoom_and_close_worktree_flag_work() -> Result<(), String> {
    let TestHarness {
        dispatcher, host, ..
    } = setup_dispatcher();
    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-caller".to_string()),
        ..OmniRequestMeta::default()
    };

    let zoom_res = dispatcher.dispatch(
        host.as_ref(),
        "omni_tab_control",
        &json!({ "action": "zoom", "paneId": "p-idle" }),
        &meta,
    )?;
    assert_eq!(zoom_res["action"], "zoom");
    assert_eq!(zoom_res["paneId"], "p-idle");

    let close_res = dispatcher.dispatch(
        host.as_ref(),
        "omni_pane_close",
        &json!({ "paneId": "p-idle", "removeWorktree": true }),
        &meta,
    )?;
    assert_eq!(close_res["closed"], true);
    assert_eq!(close_res["worktreeRemoved"], false);
    Ok(())
}

#[test]
fn ui_ask_multi_context_file_and_progress_notify_work() -> Result<(), String> {
    let TestHarness {
        dispatcher,
        host,
        dialogue,
        ..
    } = setup_dispatcher();
    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-caller".to_string()),
        ..OmniRequestMeta::default()
    };

    let ask_handle = thread::spawn({
        let d_ask = Arc::clone(&dispatcher);
        let h_ask = Arc::clone(&host);
        let m_ask = meta.clone();
        move || {
            d_ask.dispatch(
                h_ask.as_ref(),
                "omni_ui_ask",
                &json!({
                    "title": "Select modules",
                    "kind": "multi",
                    "options": [{ "id": "a", "label": "A" }, { "id": "b", "label": "B" }],
                    "contextFile": "src/App.tsx",
                    "timeoutSec": 5
                }),
                &m_ask,
            )
        }
    });
    let ask_req_id = loop {
        let maybe = host
            .dialogues
            .lock()
            .ok()
            .and_then(|g| g.last().map(|(_, e)| e.request_id.clone()));
        if let Some(id) = maybe {
            break id;
        }
        thread::sleep(Duration::from_millis(5));
    };
    dialogue
        .resolve_ask(OmniDialogueReplyRequest {
            request_id: ask_req_id,
            approved: true,
            selected_option_ids: vec!["a".to_string(), "b".to_string()],
            ..Default::default()
        })
        .map_err(|e| format!("{e:?}"))?;
    let ask_res = ask_handle
        .join()
        .map_err(|_| "ask join failed".to_string())??;
    assert_eq!(ask_res["selectedOptionIds"], json!(["a", "b"]));

    let emitted = host.emitted.lock().map_or_default(|g| g.clone());
    assert!(emitted
        .iter()
        .any(|(_, e)| e.kind == "glass_open" && e.path.as_deref() == Some("src/App.tsx")));

    let prog_res = dispatcher.dispatch(
        host.as_ref(),
        "omni_ui_notify",
        &json!({
            "title": "Running cargo test",
            "level": "progress",
            "paneId": "p-idle",
            "stepCurrent": 2,
            "stepTotal": 4
        }),
        &meta,
    )?;
    assert_eq!(prog_res["stepCurrent"], 2);
    assert_eq!(prog_res["stepTotal"], 4);
    Ok(())
}

#[test]
fn snapshot_isolates_to_caller_window_by_default_and_exposes_presets() -> Result<(), String> {
    let TestHarness {
        dispatcher, host, ..
    } = setup_dispatcher();
    if let Ok(mut f) = host.focused.lock() {
        *f = Some("win-2".to_string());
    }

    if let Ok(mut presets) = host.presets.lock() {
        *presets = vec![
            OmniPresetInfo {
                id: "codex".to_string(),
                name: "Codex".to_string(),
                short_label: "Codex".to_string(),
                command: "codex".to_string(),
                args: vec![],
                builtin: true,
                enabled: true,
                installed: true,
                resolved_path: Some("/usr/local/bin/codex".to_string()),
            },
            OmniPresetInfo {
                id: "opencode".to_string(),
                name: "OpenCode".to_string(),
                short_label: "OC".to_string(),
                command: "opencode".to_string(),
                args: vec![],
                builtin: true,
                enabled: true,
                installed: false,
                resolved_path: None,
            },
        ];
    }

    let caller_meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-idle".to_string()),
        ..Default::default()
    };

    // Default snapshot must strictly isolate to caller's `main` window even though `win-2` is focused.
    let isolated = dispatcher.dispatch(
        host.as_ref(),
        "omni_workspace_snapshot",
        &json!({}),
        &caller_meta,
    )?;
    let win_labels: Vec<&str> = isolated["windows"]
        .as_array()
        .ok_or("windows array")?
        .iter()
        .filter_map(|w| w["windowLabel"].as_str())
        .collect();
    assert_eq!(win_labels, vec!["main"]);

    let who = dispatcher.dispatch(host.as_ref(), "omni_whoami", &json!({}), &caller_meta)?;
    assert_eq!(who["availablePresets"], json!(["codex"]));

    let presets = dispatcher.dispatch(
        host.as_ref(),
        "omni_list_presets",
        &json!({ "installedOnly": true }),
        &caller_meta,
    )?;
    assert_eq!(presets["presets"].as_array().map(Vec::len), Some(1));
    assert_eq!(presets["presets"][0]["id"], "codex");
    Ok(())
}

#[test]
fn snapshot_include_all_windows_requires_l2_confirmation() -> Result<(), String> {
    let TestHarness {
        dispatcher, host, ..
    } = setup_dispatcher();
    let caller_meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-idle".to_string()),
        ..Default::default()
    };

    let unapproved_all = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_workspace_snapshot",
            &json!({ "includeAllWindows": true }),
            &caller_meta,
        )
        .err()
        .unwrap_or_default();
    assert!(
        unapproved_all.contains("L2_TIMEOUT"),
        "got: {unapproved_all}"
    );

    let mirror = Arc::clone(&dispatcher.mirror);
    let broker = Arc::clone(&dispatcher.dialogue);
    *host.next_prompt.lock().map_err(|_| "prompt hook")? = Some(Box::new(move |id| {
        mirror.sync_window(OmniWindowMirrorSyncRequest {
            window_label: "win-3".into(),
            workspace_kind: WorkspaceKind::LocalProject,
            project_root: None,
            window_focused: false,
            sidebar_view: "tree".into(),
            sidebar_collapsed: false,
            active_tab_id: None,
            tabs: vec![],
            panes: vec![],
            glass: OmniGlassSnapshot::default(),
            synced_at_ms: 100,
        });
        approve_snapshot(&broker, id);
    }));
    let all = dispatcher.dispatch(
        host.as_ref(),
        "omni_workspace_snapshot",
        &json!({ "includeAllWindows": true }),
        &caller_meta,
    )?;
    assert_eq!(all["windows"].as_array().map(Vec::len), Some(2));
    Ok(())
}

#[test]
fn external_snapshot_rejects_partial_approval() -> Result<(), String> {
    let TestHarness {
        dispatcher, host, ..
    } = setup_dispatcher();
    let external = OmniRequestMeta {
        is_external_token: true,
        ..Default::default()
    };
    let before = host.dialogues.lock().map_or(0, |g| g.len());
    let broker = Arc::clone(&dispatcher.dialogue);
    *host.next_prompt.lock().map_err(|_| "prompt hook")? = Some(Box::new(move |id| {
        approve_snapshot(&broker, id);
    }));
    let partial = dispatcher.dispatch(
        host.as_ref(),
        "omni_workspace_snapshot",
        &json!({"includeAllWindows":true}),
        &external,
    );
    assert!(partial.is_err_and(|err| err.contains("L2_TIMEOUT")));
    assert_eq!(host.dialogues.lock().map_or(0, |g| g.len()), before + 2);
    Ok(())
}

fn approve_snapshot(broker: &OmniDialogueBroker, request_id: String) {
    assert!(broker
        .resolve_ask(OmniDialogueReplyRequest {
            request_id,
            approved: true,
            selected_option_id: Some("allow".into()),
            selected_option_ids: vec![],
            text: None,
            grant_for_session: false,
            grant_scope: None,
            ..Default::default()
        })
        .is_ok());
}

#[test]
fn window_focus_enforces_cross_window_and_cancel_emits_dismiss_event() -> Result<(), String> {
    let TestHarness {
        dispatcher, host, ..
    } = setup_dispatcher();
    let main_meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-caller".to_string()),
        ..Default::default()
    };
    let focus_err = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_window_control",
            &json!({ "action": "focus", "windowLabel": "win-2" }),
            &main_meta,
        )
        .err()
        .unwrap_or_default();
    assert!(focus_err.contains("L2_TIMEOUT"), "got: {focus_err}");

    let disp_bg = Arc::clone(&dispatcher);
    let host_bg = Arc::clone(&host);
    let ask_thread = std::thread::spawn(move || {
        disp_bg.dispatch(
            host_bg.as_ref(),
            "omni_ui_ask",
            &json!({ "title": "Proceed?", "kind": "confirm", "timeoutSec": 10 }),
            &OmniRequestMeta {
                caller_window: Some("main".to_string()),
                caller_pane_id: Some("p-caller".to_string()),
                mcp_request_id: Some("mcp:ask:dismiss".to_string()),
                ..Default::default()
            },
        )
    });
    for _ in 0..40 {
        let len = host.dialogues.lock().map_or(0, |g| g.len());
        if len >= 2 {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let cancel_res = dispatcher.dispatch(
        host.as_ref(),
        "omni_cancel_request",
        &json!({ "externalRequestId": "mcp:ask:dismiss" }),
        &main_meta,
    )?;
    assert_eq!(cancel_res["cancelled"], true);
    let ask_res = ask_thread.join().map_err(|_| "ask thread panicked")??;
    assert_eq!(ask_res["cancelled"], true);
    let dismissed = host.dismissed.lock().map_err(|_| "lock")?;
    assert!(
        dismissed
            .iter()
            .any(|(win, id)| win == "main" && id.starts_with("ask-")),
        "expected omni-dialogue-dismissed emission, got {dismissed:?}"
    );
    Ok(())
}

#[test]
fn context_inspect_distinguishes_non_git_dir_and_missing_project_root() -> Result<(), String> {
    let mirror = Arc::new(WorkspaceMirrorRegistry::default());
    let pty = Arc::new(DispatcherTestPty::default());
    let secrets = Arc::new(InMemorySecretStore::default());
    let ssh = Arc::new(SshHostService::new(
        std::env::temp_dir().join("aiter-disp-ctx-test"),
        secrets,
    ));
    let dispatcher = OmniDispatcher::new(
        Arc::clone(&mirror),
        pty as Arc<dyn PtyManager>,
        ssh,
        EnvService::new(),
        Arc::new(AtomicBool::new(false)),
    );
    let host = Arc::new(MockHostBridge::default());
    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-caller".to_string()),
        ..OmniRequestMeta::default()
    };

    let tmp_dir = std::env::temp_dir().join(format!("aiter-non-git-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&tmp_dir).map_err(|e| e.to_string())?;
    let tmp_str = tmp_dir.to_string_lossy().to_string();

    mirror.sync_window(OmniWindowMirrorSyncRequest {
        window_label: "main".to_string(),
        workspace_kind: WorkspaceKind::LocalProject,
        project_root: Some(tmp_str),
        window_focused: true,
        sidebar_view: "tree".to_string(),
        sidebar_collapsed: false,
        active_tab_id: Some("t-1".to_string()),
        tabs: vec![],
        panes: vec![pane(
            "p-caller",
            "t-1",
            Some("pty-caller"),
            PaneStatus::Idle,
            false,
            None,
        )],
        glass: OmniGlassSnapshot::default(),
        synced_at_ms: 200,
    });

    let non_git = dispatcher.dispatch(
        host.as_ref(),
        "omni_context_inspect",
        &json!({ "includeDiagnostics": false }),
        &meta,
    )?;
    assert_eq!(non_git["gitIsRepo"], false);
    assert!(non_git["gitStatusReason"]
        .as_str()
        .unwrap_or("")
        .contains("not_a_git_repository"));
    assert!(non_git["gitStagedCount"].is_null());
    assert!(non_git["gitUnstagedCount"].is_null());
    let _ = std::fs::remove_dir_all(&tmp_dir);

    mirror.sync_window(OmniWindowMirrorSyncRequest {
        window_label: "main".to_string(),
        workspace_kind: WorkspaceKind::ScratchHome,
        project_root: None,
        window_focused: true,
        sidebar_view: "tree".to_string(),
        sidebar_collapsed: false,
        active_tab_id: Some("t-1".to_string()),
        tabs: vec![],
        panes: vec![pane(
            "p-caller",
            "t-1",
            Some("pty-caller"),
            PaneStatus::Idle,
            false,
            None,
        )],
        glass: OmniGlassSnapshot::default(),
        synced_at_ms: 201,
    });
    let no_root = dispatcher.dispatch(
        host.as_ref(),
        "omni_context_inspect",
        &json!({ "includeDiagnostics": false }),
        &meta,
    )?;
    assert_eq!(no_root["gitIsRepo"], false);
    assert!(no_root["gitStatusReason"]
        .as_str()
        .unwrap_or("")
        .contains("no_project_root"));
    Ok(())
}

#[test]
fn spawn_normalizes_builtin_and_rejects_unknown_or_disabled_before_reserving() -> Result<(), String>
{
    let TestHarness {
        dispatcher, host, ..
    } = setup_dispatcher();
    let meta = OmniRequestMeta {
        caller_window: Some("main".into()),
        ..Default::default()
    };
    let spawn = |id: &str| {
        dispatcher.dispatch(
            host.as_ref(),
            "omni_pane_spawn",
            &json!({"presetId": id,"initialPrompt":"Review","waitReady":false}),
            &meta,
        )
    };
    assert!(spawn("CustomCli").is_err_and(|err| err.contains("L2_TIMEOUT")));
    assert!(spawn("customcli").is_err_and(|err| err.contains("INVALID_INPUT")));
    assert_eq!(spawn("CoDeX")?["presetId"], "codex");
    assert_eq!(
        host.emitted
            .lock()
            .ok()
            .and_then(|g| g.first()?.1.preset_id.clone())
            .as_deref(),
        Some("codex")
    );
    if let Ok(mut presets) = host.presets.lock() {
        for preset in &mut *presets {
            preset.enabled = false;
        }
    }
    for id in ["codex", "missing"] {
        assert!(spawn(id).is_err_and(|err| err.contains("INVALID_INPUT")));
    }
    assert_eq!(dispatcher.mirror.count_ai_spawned_panes("main"), 1);
    Ok(())
}

#[test]
fn validates_desktop_requests_before_dispatch() {
    let TestHarness {
        dispatcher, host, ..
    } = setup_dispatcher();
    let meta = OmniRequestMeta {
        caller_window: Some("main".into()),
        caller_pane_id: Some("p-caller".into()),
        ..Default::default()
    };
    for (tool, params) in [
        (
            "omni_tab_control",
            json!({"action":"create","presetId":"codxe","waitReady":false}),
        ),
        (
            "omni_glass_control",
            json!({"action":"open","path":"missing-audit.md"}),
        ),
        (
            "omni_glass_control",
            json!({"action":"diff","path":"a.rs","startLine":6,"endLine":2}),
        ),
        (
            "omni_ui_notify",
            json!({"level":"progress","title":"Build","stepCurrent":4,"stepTotal":3}),
        ),
    ] {
        assert!(
            dispatcher
                .dispatch(host.as_ref(), tool, &params, &meta)
                .is_err_and(|e| e.contains("INVALID_INPUT")),
            "{tool}"
        );
    }
    assert!(host.emitted.lock().is_ok_and(|events| events.is_empty()));
}
