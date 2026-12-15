use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde_json::json;

use super::dispatcher::{OmniDispatcher, OmniHostBridge, OmniRequestMeta};
use super::{OmniDialogueBroker, WorkspaceMirrorRegistry};
use crate::contracts::{
    OmniActionEvent, OmniDialoguePromptEvent, OmniDialogueReplyRequest, OmniGlassSnapshot,
    OmniNotifyEvent, OmniPaneMirrorInput, OmniPaneMode, OmniReviewPromptEvent, OmniSplitNode,
    OmniTabMirror, OmniWindowMirrorSyncRequest, PaneStatus, PtySpawnRequest, PtySpawnResponse,
    PtyTailResponse, WorkspaceKind,
};
use crate::error::{AppError, ErrorCode};
use crate::services::env_probe::EnvService;
use crate::services::platform::secret_store::InMemorySecretStore;
use crate::services::pty_runner::{PtyEventSink, PtyOutputSink, PtyStreamState};
use crate::services::pty_service::{
    PtyCommandReadSlice, PtyManager, PtyReadSlice, PtyRuntimeSnapshot,
};
use crate::services::ssh_service::SshHostService;

#[derive(Default)]
struct PaneTestPty {
    writes: Mutex<Vec<(String, Vec<u8>)>>,
    runtimes: Mutex<HashMap<String, PtyRuntimeSnapshot>>,
    slices: Mutex<HashMap<String, PtyReadSlice>>,
    streams: Mutex<HashMap<String, Arc<PtyStreamState>>>,
}

impl PaneTestPty {
    fn ensure_stream(&self, pty_id: &str) -> Arc<PtyStreamState> {
        let mut g = self
            .streams
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        Arc::clone(
            g.entry(pty_id.to_string())
                .or_insert_with(|| Arc::new(PtyStreamState::with_size(24, 80))),
        )
    }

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

impl PtyManager for PaneTestPty {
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
    fn enqueue_command_id(
        &self,
        pty_id: &str,
        command_id: String,
        expected_cmdline: Option<String>,
    ) -> Result<(), AppError> {
        self.ensure_stream(pty_id)
            .enqueue_command_id(command_id, expected_cmdline);
        Ok(())
    }
    fn remove_pending_command_id(&self, pty_id: &str, command_id: &str) {
        self.ensure_stream(pty_id)
            .remove_pending_command_id(command_id);
    }
    fn has_pending_command_id(&self, pty_id: &str, command_id: &str) -> bool {
        self.ensure_stream(pty_id)
            .has_pending_command_id(command_id)
    }
    fn read_command_by_id(
        &self,
        pty_id: &str,
        command_id: &str,
        max_lines: usize,
    ) -> Result<Option<PtyCommandReadSlice>, AppError> {
        let stream = self.ensure_stream(pty_id);
        let Some((command, lines, next_cursor, truncated, total_buffered)) =
            stream.read_command_by_id(command_id, max_lines)
        else {
            return Ok(None);
        };
        Ok(Some(PtyCommandReadSlice {
            pty_id: pty_id.to_string(),
            command,
            lines,
            next_cursor,
            truncated,
            total_buffered,
        }))
    }
    fn kill_all(&self) {}
}

#[derive(Default)]
struct PaneTestHost {
    emitted: Mutex<Vec<(String, OmniActionEvent)>>,
    dialogues: Mutex<Vec<(String, OmniDialoguePromptEvent)>>,
}

impl OmniHostBridge for PaneTestHost {
    fn list_presets(&self) -> Vec<crate::contracts::OmniPresetInfo> {
        vec![crate::contracts::OmniPresetInfo {
            id: "shell".into(),
            name: "Shell".into(),
            short_label: "Shell".into(),
            command: String::new(),
            args: vec![],
            builtin: true,
            enabled: true,
            installed: true,
            resolved_path: None,
        }]
    }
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
}

fn make_pane(pane_id: &str, tab_id: &str, pty_id: Option<&str>) -> OmniPaneMirrorInput {
    OmniPaneMirrorInput {
        pane_id: pane_id.to_string(),
        tab_id: tab_id.to_string(),
        mode: if pty_id.is_some() {
            OmniPaneMode::Terminal
        } else {
            OmniPaneMode::Launcher
        },
        pty_id: pty_id.map(str::to_string),
        title: pane_id.to_string(),
        preset_id: pty_id.map(|_| "shell".to_string()),
        ai_session_id: None,
        status: PaneStatus::Idle,
        live_cwd: Some("/tmp/repo".to_string()),
        worktree_root: None,
        worktree_branch: None,
        ssh_host_id: None,
        ssh_env_tag: None,
        docker_container_id: None,
        active_ports: vec![],
        exit_code: None,
        unread_attention: false,
        attention_kind: None,
        human_last_input_at_ms: None,
        human_locked: false,
    }
}

type PaneDialogueHarness = (
    Arc<WorkspaceMirrorRegistry>,
    Arc<PaneTestPty>,
    Arc<PaneTestHost>,
    Arc<OmniDialogueBroker>,
    Arc<OmniDispatcher>,
);

fn sync_main_window(
    mirror: &WorkspaceMirrorRegistry,
    panes: Vec<OmniPaneMirrorInput>,
    synced_at_ms: i64,
) {
    let pane_ids: Vec<String> = panes.iter().map(|p| p.pane_id.clone()).collect();
    let focused = pane_ids.first().cloned().unwrap_or_default();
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
                pane_id: focused.clone(),
            },
            focused_pane_id: focused,
            zoomed_pane_id: None,
            pane_ids,
        }],
        panes,
        glass: OmniGlassSnapshot::default(),
        synced_at_ms,
    });
}

fn make_harness_with_dialogue(spawn_timeout: Duration) -> PaneDialogueHarness {
    let mirror = Arc::new(WorkspaceMirrorRegistry::default());
    let pty = Arc::new(PaneTestPty::default());
    let host = Arc::new(PaneTestHost::default());
    let dialogue = Arc::new(OmniDialogueBroker::new());
    let secrets = Arc::new(InMemorySecretStore::default());
    let ssh = Arc::new(SshHostService::new(
        std::env::temp_dir().join("aiter-pane-disp-test"),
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
        .with_l2_timeout(Duration::from_millis(400))
        .with_spawn_ready_timeout(spawn_timeout)
        .with_submit_delay(Duration::ZERO),
    );
    sync_main_window(
        &mirror,
        vec![OmniPaneMirrorInput {
            preset_id: Some("claude".to_string()),
            ..make_pane("p-1", "tab-1", Some("pty-1"))
        }],
        100,
    );
    (mirror, pty, host, dialogue, dispatcher)
}

fn make_harness(
    spawn_timeout: Duration,
) -> (
    Arc<WorkspaceMirrorRegistry>,
    Arc<PaneTestPty>,
    Arc<PaneTestHost>,
    Arc<OmniDispatcher>,
) {
    let (mirror, pty, host, _, dispatcher) = make_harness_with_dialogue(spawn_timeout);
    (mirror, pty, host, dispatcher)
}

fn resolve_next_dialogue(
    host: &Arc<PaneTestHost>,
    dialogue: &Arc<OmniDialogueBroker>,
    approved: bool,
    grant_for_session: bool,
) -> thread::JoinHandle<()> {
    let bg_host = Arc::clone(host);
    let bg_dialogue = Arc::clone(dialogue);
    let initial_len = bg_host.dialogues.lock().map_or(0, |g| g.len());
    thread::spawn(move || {
        for _ in 0..80 {
            let next_id = bg_host.dialogues.lock().ok().and_then(|g| {
                (g.len() > initial_len)
                    .then(|| g.last().map(|(_, d)| d.request_id.clone()))
                    .flatten()
            });
            if let Some(req_id) = next_id {
                let _ = bg_dialogue.resolve_ask(OmniDialogueReplyRequest {
                    request_id: req_id,
                    approved,
                    selected_option_id: Some(if approved { "allow" } else { "deny" }.to_string()),
                    grant_for_session,
                    ..Default::default()
                });
                return;
            }
            thread::sleep(Duration::from_millis(5));
        }
    })
}

#[test]
fn round2_sigquit_wait_early_exit_and_tab_create_limit() -> Result<(), String> {
    let (mirror, pty, host, dispatcher) = make_harness(Duration::ZERO);
    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-1".to_string()),
        ..OmniRequestMeta::default()
    };

    dispatcher.dispatch(
        host.as_ref(),
        "omni_pane_send",
        &json!({ "paneId": "p-1", "signal": "SIGQUIT" }),
        &meta,
    )?;
    dispatcher.dispatch(
        host.as_ref(),
        "omni_pane_send",
        &json!({ "paneId": "p-1", "signal": "EOF" }),
        &meta,
    )?;
    let writes = pty.take_writes();
    assert_eq!(writes[0].1, b"\x1c");
    assert_eq!(writes[1].1, b"\x04");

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
                pane_id: "p-1".to_string(),
            },
            focused_pane_id: "p-1".to_string(),
            zoomed_pane_id: None,
            pane_ids: vec!["p-1".to_string()],
        }],
        panes: vec![OmniPaneMirrorInput {
            status: PaneStatus::Exited,
            ..make_pane("p-1", "tab-1", Some("pty-1"))
        }],
        glass: OmniGlassSnapshot::default(),
        synced_at_ms: 200,
    });
    let wait_res = dispatcher.dispatch(
        host.as_ref(),
        "omni_pane_wait",
        &json!({ "paneId": "p-1", "until": "pattern", "pattern": "NEVER", "timeoutSec": 5 }),
        &meta,
    )?;
    assert_eq!(wait_res["matched"], false);
    assert_eq!(wait_res["timedOut"], false);

    for _ in 0..4 {
        dispatcher.dispatch(
            host.as_ref(),
            "omni_tab_control",
            &json!({ "action": "create", "windowLabel": "main" }),
            &meta,
        )?;
    }
    let over_limit = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_tab_control",
            &json!({ "action": "create", "windowLabel": "main" }),
            &meta,
        )
        .err()
        .unwrap_or_default();
    assert!(over_limit.contains("PANE_LIMIT_EXCEEDED"));
    Ok(())
}

#[test]
fn paste_submit_delay_scales_and_sanitizes_bracketed_paste() -> Result<(), String> {
    let (mirror, pty, host, dispatcher) = make_harness(Duration::ZERO);
    let default_disp = OmniDispatcher::new(
        Arc::clone(&mirror),
        Arc::clone(&pty) as Arc<dyn PtyManager>,
        Arc::new(SshHostService::new(
            std::env::temp_dir().join("aiter-pane-delay-test"),
            Arc::new(InMemorySecretStore::default()),
        )),
        EnvService::new(),
        Arc::new(AtomicBool::new(false)),
    );
    assert_eq!(
        default_disp.paste_submit_delay(10, true),
        Duration::from_millis(200)
    );
    assert_eq!(
        default_disp.paste_submit_delay(5_000, true),
        Duration::from_millis(400)
    );
    assert_eq!(
        default_disp.paste_submit_delay(10, false),
        Duration::from_millis(40)
    );

    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-1".to_string()),
        ..OmniRequestMeta::default()
    };
    dispatcher.dispatch(
        host.as_ref(),
        "omni_pane_send",
        &json!({ "paneId": "p-1", "text": "hello\x1b[201~world" }),
        &meta,
    )?;
    let writes = pty.take_writes();
    assert_eq!(writes.len(), 2);
    assert_eq!(writes[0].1, b"\x1b[200~helloworld\x1b[201~");
    assert_eq!(writes[1].1, b"\r");
    Ok(())
}

#[test]
fn pane_send_composite_wait_and_fail_fast_validation() -> Result<(), String> {
    let (_mirror, pty, host, dispatcher) = make_harness(Duration::ZERO);
    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-1".to_string()),
        ..OmniRequestMeta::default()
    };

    let bad_wait = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_pane_send",
            &json!({ "paneId": "p-1", "text": "echo NO", "waitUntil": "bogus" }),
            &meta,
        )
        .err()
        .unwrap_or_default();
    assert!(bad_wait.contains("INVALID_INPUT"));
    assert_eq!(pty.take_writes().len(), 0);

    pty.set_runtime(PtyRuntimeSnapshot {
        pty_id: "pty-1".to_string(),
        window_label: "main".to_string(),
        pane_id: Some("p-1".to_string()),
        preset_id: Some("shell".to_string()),
        ssh_host_id: None,
        pid: Some(11),
        live_cwd: Some("/tmp/repo".to_string()),
        status: PaneStatus::Idle,
        detected_ports: vec![],
        last_command_exit_code: Some(0),
        buffer_cursor: 1,
    });
    pty.set_slice(PtyReadSlice {
        pty_id: "pty-1".to_string(),
        lines: vec!["COMP-OK-1".to_string()],
        next_cursor: 2,
        truncated: false,
        total_buffered: 2,
    });

    let res = dispatcher.dispatch(
        host.as_ref(),
        "omni_pane_send",
        &json!({
            "paneId": "p-1",
            "text": "echo COMP-OK-1",
            "waitUntil": "pattern",
            "pattern": "COMP-OK-1",
            "timeoutSec": 1
        }),
        &meta,
    )?;
    assert_eq!(res["wait"]["matched"], true);
    assert_eq!(res["wait"]["matchedLine"], "COMP-OK-1");

    let implicit_res = dispatcher.dispatch(
        host.as_ref(),
        "omni_pane_send",
        &json!({
            "paneId": "p-1",
            "text": "echo COMP-OK-1",
            "pattern": "COMP-OK-1",
            "timeoutSec": 1
        }),
        &meta,
    )?;
    assert_eq!(implicit_res["wait"]["matched"], true);
    Ok(())
}

#[test]
fn pane_spawn_waits_for_pty_runs_command_and_tab_create_waits_for_ready() -> Result<(), String> {
    let (mirror, pty, host, dialogue, dispatcher) =
        make_harness_with_dialogue(Duration::from_millis(800));
    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-1".to_string()),
        ..OmniRequestMeta::default()
    };

    let approver = resolve_next_dialogue(&host, &dialogue, true, false);
    let bg_mirror = Arc::clone(&mirror);
    let bg_pty = Arc::clone(&pty);
    let bg_host = Arc::clone(&host);
    let syncer = thread::spawn(move || {
        for _ in 0..80 {
            let spawned = bg_host
                .emitted
                .lock()
                .ok()
                .and_then(|g| g.last().map(|(_, evt)| evt.clone()));
            if let Some(evt) = spawned {
                if let Some(pid) = evt.pane_id.as_deref() {
                    let pty_id = format!("pty-for-{pid}");
                    bg_pty.set_runtime(PtyRuntimeSnapshot {
                        pty_id: pty_id.clone(),
                        window_label: "main".to_string(),
                        pane_id: Some(pid.to_string()),
                        preset_id: Some("shell".to_string()),
                        ssh_host_id: None,
                        pid: Some(99),
                        live_cwd: Some("/tmp/repo".to_string()),
                        status: PaneStatus::Idle,
                        detected_ports: vec![],
                        last_command_exit_code: Some(0),
                        buffer_cursor: 1,
                    });
                    bg_pty.set_slice(PtyReadSlice {
                        pty_id: pty_id.clone(),
                        lines: vec!["SPAWN-DONE-42".to_string()],
                        next_cursor: 2,
                        truncated: false,
                        total_buffered: 2,
                    });
                    bg_mirror.sync_window(OmniWindowMirrorSyncRequest {
                        window_label: "main".to_string(),
                        workspace_kind: WorkspaceKind::LocalProject,
                        project_root: None,
                        window_focused: true,
                        sidebar_view: "tree".to_string(),
                        sidebar_collapsed: false,
                        active_tab_id: Some("tab-1".to_string()),
                        tabs: vec![],
                        panes: vec![
                            make_pane("p-1", "tab-1", Some("pty-1")),
                            make_pane(pid, "tab-1", Some(&pty_id)),
                        ],
                        glass: OmniGlassSnapshot::default(),
                        synced_at_ms: 200,
                    });
                    return;
                }
            }
            thread::sleep(Duration::from_millis(10));
        }
    });

    let spawn_res = dispatcher.dispatch(
        host.as_ref(),
        "omni_pane_spawn",
        &json!({
            "command": "echo SPAWN-DONE-42",
            "pattern": "SPAWN-DONE-42",
            "timeoutSec": 1
        }),
        &meta,
    )?;
    let _ = approver.join();
    let _ = syncer.join();
    let expected_pid = spawn_res["paneId"].as_str().unwrap_or("");
    let expected_pty = format!("pty-for-{expected_pid}");
    assert_eq!(spawn_res["ready"], true);
    assert_eq!(spawn_res["ptyId"], expected_pty);
    assert_eq!(spawn_res["wait"]["matched"], true);
    assert_eq!(spawn_res["wait"]["matchedLine"], "SPAWN-DONE-42");
    let writes = pty.take_writes();
    assert!(writes
        .iter()
        .any(|(id, bytes)| id == &expected_pty && bytes == b"echo SPAWN-DONE-42"));
    Ok(())
}

fn spawn_tab_syncer(
    mirror: Arc<WorkspaceMirrorRegistry>,
    host: Arc<PaneTestHost>,
    preset_filter: Option<&'static str>,
    attached_pty: Option<&'static str>,
) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        for _ in 0..40 {
            let created = host.emitted.lock().ok().and_then(|g| {
                g.iter()
                    .rev()
                    .find(|(_, e)| {
                        e.kind == "tab_create"
                            && preset_filter.is_none_or(|p| e.preset_id.as_deref() == Some(p))
                    })
                    .map(|(_, e)| e.clone())
            });
            if let Some(evt) = created {
                if let (Some(tid), Some(pid)) = (evt.tab_id.as_deref(), evt.pane_id.as_deref()) {
                    mirror.sync_window(OmniWindowMirrorSyncRequest {
                        window_label: "main".to_string(),
                        workspace_kind: WorkspaceKind::LocalProject,
                        project_root: None,
                        window_focused: true,
                        sidebar_view: "tree".to_string(),
                        sidebar_collapsed: false,
                        active_tab_id: Some(tid.to_string()),
                        tabs: vec![],
                        panes: vec![make_pane(pid, tid, attached_pty)],
                        glass: OmniGlassSnapshot::default(),
                        synced_at_ms: 300,
                    });
                    return;
                }
            }
            thread::sleep(Duration::from_millis(10));
        }
    })
}

#[test]
fn tab_create_waits_for_ready_with_and_without_preset() -> Result<(), String> {
    let (mirror, _pty, host, dispatcher) = make_harness(Duration::from_millis(800));
    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-1".to_string()),
        ..OmniRequestMeta::default()
    };

    let tab_syncer = spawn_tab_syncer(Arc::clone(&mirror), Arc::clone(&host), None, None);
    let tab_launcher = dispatcher.dispatch(
        host.as_ref(),
        "omni_tab_control",
        &json!({ "action": "create", "title": "LauncherTab" }),
        &meta,
    )?;
    let _ = tab_syncer.join();
    assert_eq!(tab_launcher["ready"], true);
    assert!(tab_launcher["ptyId"].is_null());

    let tab_pty_syncer = spawn_tab_syncer(
        Arc::clone(&mirror),
        Arc::clone(&host),
        Some("shell"),
        Some("pty-tab-shell"),
    );
    let tab_shell = dispatcher.dispatch(
        host.as_ref(),
        "omni_tab_control",
        &json!({ "action": "create", "title": "ShellTab", "presetId": "shell" }),
        &meta,
    )?;
    let _ = tab_pty_syncer.join();
    assert_eq!(tab_shell["ready"], true);
    assert_eq!(tab_shell["ptyId"], "pty-tab-shell");
    Ok(())
}

#[test]
fn pane_send_requires_l2_for_unspawned_sibling_and_shell_but_skips_for_ai_cli() -> Result<(), String>
{
    let (mirror, _, host, dialogue, dispatcher) = make_harness_with_dialogue(Duration::ZERO);
    let ai_child = OmniPaneMirrorInput {
        preset_id: Some("codex".to_string()),
        ..make_pane("p-child-ai", "tab-1", Some("pty-ai"))
    };
    sync_main_window(
        &mirror,
        vec![
            make_pane("p-1", "tab-1", Some("pty-1")),
            make_pane("p-ext", "tab-1", Some("pty-ext")),
            ai_child,
            make_pane("p-child-shell", "tab-1", Some("pty-sh")),
        ],
        100,
    );
    mirror.register_ai_spawned_pane("main", "p-child-ai");
    mirror.register_ai_spawned_pane("main", "p-child-shell");

    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-1".to_string()),
        ..OmniRequestMeta::default()
    };

    // AI-spawned built-in AI CLI pane bypasses L2
    dispatcher.dispatch(
        host.as_ref(),
        "omni_pane_send",
        &json!({ "paneId": "p-child-ai", "text": "status" }),
        &meta,
    )?;
    assert_eq!(host.dialogues.lock().map_or(0, |g| g.len()), 0);

    for input in [
        json!({"paneId":"p-child-ai", "text":"draft", "submit":false}),
        json!({"paneId":"p-child-ai", "signal":"SIGINT"}),
    ] {
        dispatcher.dispatch(host.as_ref(), "omni_pane_send", &input, &meta)?;
    }
    {
        let events = host.emitted.lock().map_err(|e| e.to_string())?;
        assert_eq!(events.len(), 1);
        let (window, event) = &events[0];
        assert_eq!(window, "main");
        assert_eq!(event.kind, "pane_submitted");
        assert_eq!(event.pane_id.as_deref(), Some("p-child-ai"));
        assert_eq!(event.pty_id.as_deref(), Some("pty-ai"));
        assert_eq!(event.initial_prompt.as_deref(), Some("status"));
    }

    // AI-spawned shell pane requires L2; denying blocks, approving caches grant for window session
    let shell_denier = resolve_next_dialogue(&host, &dialogue, false, false);
    let sh_deny = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_pane_send",
            &json!({ "paneId": "p-child-shell", "text": "whoami" }),
            &meta,
        )
        .err()
        .unwrap_or_default();
    let _ = shell_denier.join();
    assert!(sh_deny.contains("L2_DENIED"));

    let shell_approver = resolve_next_dialogue(&host, &dialogue, true, true);
    dispatcher.dispatch(
        host.as_ref(),
        "omni_pane_send",
        &json!({ "paneId": "p-child-shell", "text": "whoami" }),
        &meta,
    )?;
    let _ = shell_approver.join();
    let dlg_count_after_grant = host.dialogues.lock().map_or(0, |g| g.len());
    let spawn_after_grant = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_pane_spawn",
            &json!({ "command": "echo ok" }),
            &meta,
        )
        .err()
        .unwrap_or_default();
    assert!(spawn_after_grant.contains("PANE_NOT_READY"));
    assert_eq!(
        host.dialogues.lock().map_or(0, |g| g.len()),
        dlg_count_after_grant
    );

    // Unspawned sibling still requires separate L2 confirmation
    let ext_denier = resolve_next_dialogue(&host, &dialogue, false, false);
    let err = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_pane_send",
            &json!({ "paneId": "p-ext", "text": "ls" }),
            &meta,
        )
        .err()
        .unwrap_or_default();
    let _ = ext_denier.join();
    assert!(err.contains("L2_DENIED"));
    Ok(())
}

#[test]
fn cancel_request_aborts_pane_wait_and_agent_inbox_promptly() {
    let (_, _, host, dispatcher) = make_harness(Duration::ZERO);
    let cancel_meta = |id: &str| OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-1".to_string()),
        mcp_request_id: Some(id.to_string()),
        ..OmniRequestMeta::default()
    };

    let specs = [
        (
            "omni_pane_wait",
            json!({ "paneId": "p-1", "until": "waiting", "timeoutSec": 30 }),
            "mcp:sess1:n:1",
        ),
        (
            "omni_agent_inbox",
            json!({ "paneId": "p-1", "waitTimeoutSec": 30 }),
            "mcp:sess1:n:2",
        ),
    ];
    for (action, params, ext_id) in specs {
        let disp_bg = Arc::clone(&dispatcher);
        let host_bg = Arc::clone(&host);
        let target = ext_id.to_string();
        let canceller = thread::spawn(move || {
            thread::sleep(Duration::from_millis(40));
            let _ = disp_bg.dispatch(
                host_bg.as_ref(),
                "omni_cancel_request",
                &json!({ "externalRequestId": target }),
                &OmniRequestMeta::default(),
            );
        });
        let started = std::time::Instant::now();
        let err = dispatcher
            .dispatch(host.as_ref(), action, &params, &cancel_meta(ext_id))
            .err()
            .unwrap_or_default();
        let elapsed = started.elapsed();
        let _ = canceller.join();
        assert!(
            err.contains("CANCELLED") && elapsed < Duration::from_secs(1),
            "{action}: {err} ({elapsed:?})"
        );
    }
}

#[test]
fn pane_wait_treats_idle_and_waiting_compatibly() -> Result<(), String> {
    let (mirror, pty, host, dispatcher) = make_harness(Duration::ZERO);
    for (pty_id, pane_id, status) in [
        ("pty-idle", "p-idle", PaneStatus::Idle),
        ("pty-wait", "p-wait", PaneStatus::Waiting),
    ] {
        pty.set_runtime(PtyRuntimeSnapshot {
            pty_id: pty_id.to_string(),
            window_label: "main".to_string(),
            pane_id: Some(pane_id.to_string()),
            preset_id: Some("codex".to_string()),
            ssh_host_id: None,
            pid: Some(100),
            live_cwd: Some("/tmp".to_string()),
            status,
            detected_ports: vec![],
            last_command_exit_code: None,
            buffer_cursor: 1,
        });
    }
    let mut p_idle = make_pane("p-idle", "tab-1", Some("pty-idle"));
    p_idle.status = PaneStatus::Idle;
    let mut p_wait = make_pane("p-wait", "tab-1", Some("pty-wait"));
    p_wait.status = PaneStatus::Waiting;
    sync_main_window(&mirror, vec![p_idle, p_wait], 1_700_000_000_000);

    for (pane_id, until) in [
        ("p-idle", "idle"),
        ("p-wait", "idle"),
        ("p-wait", "waiting"),
    ] {
        let res = dispatcher.dispatch(
            host.as_ref(),
            "omni_pane_wait",
            &json!({ "paneId": pane_id, "until": until, "timeoutSec": 1 }),
            &OmniRequestMeta {
                caller_window: Some("main".to_string()),
                caller_pane_id: Some("p-idle".to_string()),
                ..OmniRequestMeta::default()
            },
        )?;
        assert_eq!(res["matched"], true, "{pane_id} -> {until}");
    }
    Ok(())
}

#[test]
fn external_token_blocks_self_target_spoof_and_self_shell_requires_l2() {
    let (mirror, _pty, host, dialogue, dispatcher) = make_harness_with_dialogue(Duration::ZERO);
    sync_main_window(
        &mirror,
        vec![make_pane("p-shell", "tab-1", Some("pty-shell"))],
        150,
    );

    // 1. External token trying to spoof `caller_pane_id = p-shell` must be gated by L2 external check
    let spoof_meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-shell".to_string()),
        is_external_token: true,
        ..OmniRequestMeta::default()
    };
    let denier = resolve_next_dialogue(&host, &dialogue, false, false);
    let spoof_err = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_pane_send",
            &json!({ "paneId": "p-shell", "text": "whoami" }),
            &spoof_meta,
        )
        .err()
        .unwrap_or_default();
    let _ = denier.join();
    assert!(spoof_err.contains("L2_DENIED"), "got: {spoof_err}");

    // 2. Even authentic self-target on a native `shell` pane must still require l2:shell_exec
    let self_shell_meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-shell".to_string()),
        is_external_token: false,
        ..OmniRequestMeta::default()
    };
    let shell_denier = resolve_next_dialogue(&host, &dialogue, false, false);
    let self_err = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_pane_send",
            &json!({ "paneId": "p-shell", "text": "rm -rf /tmp/x" }),
            &self_shell_meta,
        )
        .err()
        .unwrap_or_default();
    let _ = shell_denier.join();
    assert!(self_err.contains("L2_DENIED"), "got: {self_err}");
}

#[test]
fn pane_read_and_wait_enforce_prod_lock_cross_window_and_busy_cap() -> Result<(), String> {
    let (mirror, _pty, host, dialogue, dispatcher) = make_harness_with_dialogue(Duration::ZERO);
    let mut prod_pane = make_pane("p-prod", "tab-1", Some("pty-prod"));
    prod_pane.ssh_env_tag = Some(crate::contracts::SshEnvTag::Prod);
    let caller_pane = OmniPaneMirrorInput {
        preset_id: Some("claude".to_string()),
        ..make_pane("p-ai", "tab-1", Some("pty-ai"))
    };
    sync_main_window(&mirror, vec![caller_pane, prod_pane], 150);

    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-ai".to_string()),
        ..OmniRequestMeta::default()
    };
    let read_err = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_pane_read",
            &json!({ "paneId": "p-prod" }),
            &meta,
        )
        .err()
        .unwrap_or_default();
    assert!(read_err.contains("PROD_PANE_LOCKED"), "got: {read_err}");

    let wait_err = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_pane_wait",
            &json!({ "paneId": "p-prod", "until": "idle", "timeoutSec": 1 }),
            &meta,
        )
        .err()
        .unwrap_or_default();
    assert!(wait_err.contains("PROD_PANE_LOCKED"), "got: {wait_err}");

    let cross_meta = OmniRequestMeta {
        caller_window: Some("other-win".to_string()),
        caller_pane_id: Some("p-other".to_string()),
        ..OmniRequestMeta::default()
    };
    let denier = resolve_next_dialogue(&host, &dialogue, false, false);
    let cross_err = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_pane_read",
            &json!({ "paneId": "p-ai" }),
            &cross_meta,
        )
        .err()
        .unwrap_or_default();
    let _ = denier.join();
    assert!(cross_err.contains("L2_DENIED"), "got: {cross_err}");

    let mut guards = Vec::new();
    for _ in 0..super::dispatcher::MAX_BLOCKING_WAITS {
        guards.push(
            dialogue
                .try_acquire_blocking_wait(super::dispatcher::MAX_BLOCKING_WAITS)
                .ok_or("expected blocking wait slot")?,
        );
    }
    let busy_err = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_pane_wait",
            &json!({ "paneId": "p-ai", "until": "idle", "timeoutSec": 1 }),
            &meta,
        )
        .err()
        .unwrap_or_default();
    assert!(busy_err.contains("BUSY"), "got: {busy_err}");
    drop(guards);
    Ok(())
}

#[test]
fn pane_send_wait_and_read_correlate_exact_command_id() -> Result<(), String> {
    let (mirror, pty, host, _dialogue, dispatcher) = make_harness_with_dialogue(Duration::ZERO);
    let mut ai_pane = make_pane("p-ai", "tab-1", Some("pty-ai"));
    ai_pane.preset_id = Some("codex".to_string());
    sync_main_window(&mirror, vec![ai_pane], 160);
    pty.set_runtime(PtyRuntimeSnapshot {
        pty_id: "pty-ai".to_string(),
        window_label: "main".to_string(),
        pane_id: Some("p-ai".to_string()),
        preset_id: Some("codex".to_string()),
        ssh_host_id: None,
        pid: Some(42),
        live_cwd: Some("/tmp/repo".to_string()),
        status: PaneStatus::Running,
        detected_ports: vec![],
        last_command_exit_code: None,
        buffer_cursor: 0,
    });
    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-ai".to_string()),
        ..OmniRequestMeta::default()
    };

    let send_res = dispatcher.dispatch(
        host.as_ref(),
        "omni_pane_send",
        &json!({ "paneId": "p-ai", "text": "exit 7" }),
        &meta,
    )?;
    let cmd_id = send_res["commandId"]
        .as_str()
        .ok_or("expected commandId on omni_pane_send")?
        .to_string();

    let stream = pty.ensure_stream("pty-ai");
    let bg_stream = Arc::clone(&stream);
    let bg = thread::spawn(move || {
        use crate::services::ansi_line::TerminalLineOp;
        thread::sleep(Duration::from_millis(30));
        let mut ops = vec![TerminalLineOp::CommandStart {
            cmdline: Some("exit 7".to_string()),
        }];
        ops.extend("boom-out".chars().map(TerminalLineOp::Text));
        ops.push(TerminalLineOp::Newline);
        ops.push(TerminalLineOp::CommandEnd { exit_code: Some(7) });
        bg_stream.apply_terminal_ops(&ops);
    });

    let wait_res = dispatcher.dispatch(
        host.as_ref(),
        "omni_pane_wait",
        &json!({ "paneId": "p-ai", "commandId": &cmd_id, "timeoutSec": 5 }),
        &meta,
    )?;
    let _ = bg.join();
    assert_eq!(wait_res["matched"], true);
    assert_eq!(wait_res["commandId"], cmd_id);
    assert_eq!(wait_res["lastCommandExitCode"], 7);
    assert_eq!(wait_res["command"]["exitCode"], 7);
    assert_eq!(wait_res["tailLines"], json!(["boom-out"]));

    let read_res = dispatcher.dispatch(
        host.as_ref(),
        "omni_pane_read",
        &json!({ "paneId": "p-ai", "commandId": &cmd_id }),
        &meta,
    )?;
    assert_eq!(read_res["command"]["commandId"], cmd_id);
    assert_eq!(read_res["command"]["exitCode"], 7);
    assert_eq!(read_res["lines"], json!(["boom-out"]));

    let missing_err = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_pane_read",
            &json!({ "paneId": "p-ai", "commandId": "cmd-does-not-exist" }),
            &meta,
        )
        .err()
        .unwrap_or_default();
    assert!(
        missing_err.contains("COMMAND_NOT_FOUND"),
        "got: {missing_err}"
    );
    Ok(())
}

#[test]
fn spawn_with_initial_prompt_on_shell_requires_l2_and_validates_role() {
    let (_, _, host, dispatcher) = make_harness(Duration::ZERO);
    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-1".to_string()),
        ..Default::default()
    };

    let bad_role = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_pane_spawn",
            &json!({ "presetId": "codex", "role": ";id;" }),
            &meta,
        )
        .err()
        .unwrap_or_default();
    assert!(bad_role.contains("INVALID_INPUT"), "got: {bad_role}");

    let l2_err = dispatcher
        .dispatch(
            host.as_ref(),
            "omni_pane_spawn",
            &json!({ "presetId": "shell", "initialPrompt": "id > /tmp/pwned" }),
            &meta,
        )
        .err()
        .unwrap_or_default();
    assert!(l2_err.contains("L2_TIMEOUT"), "got: {l2_err}");
}
