use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use super::*;
use crate::contracts::{
    LayoutDirection, OmniCommandBlock, OmniGlassSnapshot, OmniPaneMirrorInput, OmniPaneMode,
    OmniSplitNode, OmniTabMirror, PaneStatus, PtySpawnRequest, PtySpawnResponse, PtyTailResponse,
    WorkspaceKind,
};
use crate::error::{AppError, ErrorCode};
use crate::services::pty_runner::{PtyEventSink, PtyOutputSink};
use crate::services::pty_service::{PtyCommandReadSlice, PtyReadSlice, PtyRuntimeSnapshot};

#[derive(Default)]
struct MockPtyManager {
    inspections: Mutex<Vec<String>>,
    runtimes: Mutex<HashMap<String, PtyRuntimeSnapshot>>,
    slices: Mutex<HashMap<String, PtyReadSlice>>,
    cmd_slices: Mutex<HashMap<String, PtyCommandReadSlice>>,
}

impl MockPtyManager {
    fn insert_runtime(&self, snap: PtyRuntimeSnapshot) {
        if let Ok(mut guard) = self.runtimes.lock() {
            guard.insert(snap.pty_id.clone(), snap);
        }
    }

    fn insert_slice(&self, slice: PtyReadSlice) {
        if let Ok(mut guard) = self.slices.lock() {
            guard.insert(slice.pty_id.clone(), slice);
        }
    }

    fn insert_cmd_slice(&self, slice: PtyCommandReadSlice) {
        if let Ok(mut guard) = self.cmd_slices.lock() {
            guard.insert(slice.pty_id.clone(), slice);
        }
    }
}

impl PtyManager for MockPtyManager {
    fn spawn(
        &self,
        _req: &PtySpawnRequest,
        _project_root: Option<&str>,
        _output_sink: Arc<dyn PtyOutputSink>,
        _event_sink: Arc<dyn PtyEventSink>,
    ) -> Result<PtySpawnResponse, AppError> {
        Err(AppError::new(ErrorCode::InternalError, "unused"))
    }

    fn write(&self, _pty_id: &str, _data: &[u8]) -> Result<(), AppError> {
        Ok(())
    }

    fn resize(&self, _: &str, _: u16, _: u16, _: u16, _: u16) -> Result<(), AppError> {
        Ok(())
    }

    fn kill(&self, _pty_id: &str) -> Result<(), AppError> {
        Ok(())
    }

    fn ack(&self, _pty_id: &str, _bytes: usize) -> Result<(), AppError> {
        Ok(())
    }

    fn kill_by_window(&self, _window_label: &str) {}

    fn authorize_window(&self, _pty_id: &str, _window_label: &str) -> Result<(), AppError> {
        Ok(())
    }

    fn authorize_window_if_present(
        &self,
        _pty_id: &str,
        _window_label: &str,
    ) -> Result<(), AppError> {
        Ok(())
    }

    fn read_tail(&self, pty_id: &str, _lines: usize) -> Result<PtyTailResponse, AppError> {
        Ok(PtyTailResponse {
            pty_id: pty_id.to_string(),
            lines: Vec::new(),
            total_buffered: 0,
        })
    }

    fn inspect_runtime(&self, pty_id: &str) -> Option<PtyRuntimeSnapshot> {
        self.inspections.lock().ok()?.push(pty_id.to_owned());
        self.runtimes.lock().ok()?.get(pty_id).cloned()
    }

    fn read_lines_since(
        &self,
        pty_id: &str,
        _tail_lines: usize,
        _since_cursor: Option<u64>,
    ) -> Result<PtyReadSlice, AppError> {
        self.slices
            .lock()
            .ok()
            .and_then(|g| g.get(pty_id).cloned())
            .ok_or_else(|| AppError::new(ErrorCode::PtyNotFound, "missing"))
    }

    fn read_last_command(
        &self,
        pty_id: &str,
        _max_lines: usize,
    ) -> Result<Option<PtyCommandReadSlice>, AppError> {
        Ok(self
            .cmd_slices
            .lock()
            .ok()
            .and_then(|g| g.get(pty_id).cloned()))
    }

    fn recent_commands(
        &self,
        pty_id: &str,
        _limit: usize,
    ) -> Result<Vec<OmniCommandBlock>, AppError> {
        Ok(self
            .cmd_slices
            .lock()
            .ok()
            .and_then(|g| g.get(pty_id).map(|s| vec![s.command.clone()]))
            .unwrap_or_default())
    }

    fn read_command_by_id(
        &self,
        pty_id: &str,
        command_id: &str,
        _max_lines: usize,
    ) -> Result<Option<PtyCommandReadSlice>, AppError> {
        Ok(self.cmd_slices.lock().ok().and_then(|g| {
            g.get(pty_id)
                .filter(|s| s.command.command_id.as_deref() == Some(command_id))
                .cloned()
        }))
    }

    fn kill_all(&self) {}
}

fn sample_window(
    label: &str,
    focused: bool,
    pane_id: &str,
    pty_id: Option<&str>,
    ssh_env_tag: Option<SshEnvTag>,
    human_ts: Option<i64>,
) -> OmniWindowMirrorSyncRequest {
    OmniWindowMirrorSyncRequest {
        window_label: label.to_string(),
        workspace_kind: WorkspaceKind::LocalProject,
        project_root: Some(format!("/repo/{label}")),
        window_focused: focused,
        sidebar_view: "tree".to_string(),
        sidebar_collapsed: false,
        active_tab_id: Some("tab-1".to_string()),
        tabs: vec![OmniTabMirror {
            id: "tab-1".to_string(),
            title: "Main".to_string(),
            root: OmniSplitNode::Split {
                id: "split-1".to_string(),
                direction: LayoutDirection::Horizontal,
                ratio: 0.5,
                first: Box::new(OmniSplitNode::Leaf {
                    pane_id: pane_id.to_string(),
                }),
                second: Box::new(OmniSplitNode::Leaf {
                    pane_id: format!("{pane_id}-b"),
                }),
            },
            focused_pane_id: pane_id.to_string(),
            zoomed_pane_id: None,
            pane_ids: vec![pane_id.to_string(), format!("{pane_id}-b")],
        }],
        panes: vec![OmniPaneMirrorInput {
            pane_id: pane_id.to_string(),
            tab_id: "tab-1".to_string(),
            mode: OmniPaneMode::Terminal,
            pty_id: pty_id.map(str::to_string),
            title: "Claude Code".to_string(),
            preset_id: Some("claude".to_string()),
            ai_session_id: None,
            status: PaneStatus::Running,
            live_cwd: Some(format!("/repo/{label}")),
            worktree_root: None,
            worktree_branch: Some("feat/omni".to_string()),
            ssh_host_id: ssh_env_tag.map(|_| "prod-host".to_string()),
            ssh_env_tag,
            docker_container_id: None,
            active_ports: vec![3000],
            exit_code: None,
            unread_attention: false,
            attention_kind: None,
            human_last_input_at_ms: human_ts,
            human_locked: false,
        }],
        glass: OmniGlassSnapshot::default(),
        synced_at_ms: 1_700_000_000_000,
    }
}

#[test]
fn snapshot_merges_pty_runtime_prod_lock_and_roles() {
    let registry = WorkspaceMirrorRegistry::default();
    let pty = MockPtyManager::default();
    pty.insert_runtime(PtyRuntimeSnapshot {
        pty_id: "pty-1".to_string(),
        window_label: "win-a".to_string(),
        pane_id: Some("pane-1".to_string()),
        preset_id: Some("claude".to_string()),
        ssh_host_id: Some("prod-host".to_string()),
        pid: Some(4242),
        live_cwd: Some("/repo/win-a/sub".to_string()),
        status: PaneStatus::Running,
        detected_ports: vec![5173, 3000],
        last_command_exit_code: Some(0),
        buffer_cursor: 88,
    });

    registry.sync_window(sample_window(
        "win-b",
        false,
        "pane-2",
        None,
        None,
        Some(1000),
    ));
    registry.sync_window(sample_window(
        "win-a",
        true,
        "pane-1",
        Some("pty-1"),
        Some(SshEnvTag::Prod),
        Some(2000),
    ));
    registry.set_pane_role("pane-1", Some("rust-backend".to_string()));

    let snap = registry.build_workspace_snapshot(&pty, None, None, true);
    assert_eq!(snap.focused_window_label.as_deref(), Some("win-a"));
    assert_eq!(snap.windows.len(), 2);
    assert_eq!(snap.windows[0].window_label, "win-a");
    let p1 = &snap.windows[0].panes[0];
    assert_eq!(p1.pid, Some(4242));
    assert_eq!(p1.live_cwd.as_deref(), Some("/repo/win-a/sub"));
    assert_eq!(p1.active_ports, vec![3000, 5173]);
    assert_eq!(p1.last_command_exit_code, Some(0));
    assert_eq!(p1.buffer_cursor, 88);
    assert!(p1.is_prod_locked);
    assert_eq!(p1.role.as_deref(), Some("rust-backend"));
}

#[test]
fn resolve_whoami_supports_exact_and_cwd_fallback() -> Result<(), Box<dyn std::error::Error>> {
    let registry = WorkspaceMirrorRegistry::default();
    let pty = MockPtyManager::default();
    registry.sync_window(sample_window(
        "main",
        true,
        "pane-9",
        Some("pty-9"),
        None,
        None,
    ));

    let exact = registry
        .resolve_whoami(&pty, Some("main"), Some("pane-9"), None)
        .ok_or("exact match should resolve")?;
    assert_eq!(exact.pane_id, "pane-9");
    assert_eq!(exact.pty_id.as_deref(), Some("pty-9"));

    let by_cwd = registry
        .resolve_whoami(&pty, None, None, Some("/repo/main/src"))
        .ok_or("cwd inside project root should resolve")?;
    assert_eq!(by_cwd.window_label, "main");
    assert_eq!(by_cwd.pane_id, "pane-9");
    Ok(())
}

#[test]
fn resolve_whoami_with_pids_picks_exact_pane_among_same_cwd_peers(
) -> Result<(), Box<dyn std::error::Error>> {
    use crate::contracts::{
        OmniGlassSnapshot, OmniPaneMirrorInput, OmniPaneMode, OmniSplitNode, OmniTabMirror,
        OmniWindowMirrorSyncRequest, PaneStatus, WorkspaceKind,
    };
    use crate::services::pty_service::PtyRuntimeSnapshot;

    let registry = WorkspaceMirrorRegistry::default();
    let pty = MockPtyManager::default();
    for (pty_id, pane_id, preset_id, pid) in [
        ("pty-shell", "p-shell", "shell", 1001_u32),
        ("pty-c1", "p-c1", "codex", 2002_u32),
        ("pty-c2", "p-c2", "codex", 3003_u32),
    ] {
        pty.insert_runtime(PtyRuntimeSnapshot {
            pty_id: pty_id.to_string(),
            window_label: "main".to_string(),
            pane_id: Some(pane_id.to_string()),
            preset_id: Some(preset_id.to_string()),
            ssh_host_id: None,
            pid: Some(pid),
            live_cwd: Some("/repo/shared".to_string()),
            status: PaneStatus::Running,
            detected_ports: vec![],
            last_command_exit_code: None,
            buffer_cursor: 0,
        });
    }
    let pane_input = |pane_id: &str, pty_id: &str, preset: &str| OmniPaneMirrorInput {
        pane_id: pane_id.to_string(),
        tab_id: "tab-1".to_string(),
        mode: OmniPaneMode::Terminal,
        pty_id: Some(pty_id.to_string()),
        title: pane_id.to_string(),
        preset_id: Some(preset.to_string()),
        ai_session_id: None,
        status: PaneStatus::Running,
        live_cwd: Some("/repo/shared".to_string()),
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
    };
    registry.sync_window(OmniWindowMirrorSyncRequest {
        window_label: "main".to_string(),
        workspace_kind: WorkspaceKind::LocalProject,
        project_root: Some("/repo/shared".to_string()),
        window_focused: true,
        sidebar_view: "tree".to_string(),
        sidebar_collapsed: false,
        active_tab_id: Some("tab-1".to_string()),
        tabs: vec![OmniTabMirror {
            id: "tab-1".to_string(),
            title: "Main".to_string(),
            root: OmniSplitNode::Leaf {
                pane_id: "p-shell".to_string(),
            },
            focused_pane_id: "p-shell".to_string(),
            zoomed_pane_id: None,
            pane_ids: vec![
                "p-shell".to_string(),
                "p-c1".to_string(),
                "p-c2".to_string(),
            ],
        }],
        panes: vec![
            pane_input("p-shell", "pty-shell", "shell"),
            pane_input("p-c1", "pty-c1", "codex"),
            pane_input("p-c2", "pty-c2", "codex"),
        ],
        glass: OmniGlassSnapshot::default(),
        synced_at_ms: 100,
    });

    let matched = registry
        .resolve_whoami_with_pids(&pty, None, None, Some("/repo/shared"), &[9999, 3003, 100])
        .ok_or("caller_pids should resolve p-c2")?;
    assert_eq!(matched.pane_id, "p-c2");
    assert_eq!(matched.pty_id.as_deref(), Some("pty-c2"));
    Ok(())
}

#[test]
fn human_activity_redaction_grep_and_cleanup_work() -> Result<(), Box<dyn std::error::Error>> {
    let registry = WorkspaceMirrorRegistry::default();
    let pty = MockPtyManager::default();
    pty.insert_slice(PtyReadSlice {
        pty_id: "pty-5".to_string(),
        lines: vec![
            "OK build passed".to_string(),
            "export API_KEY=supersecret123".to_string(),
            "Enter passphrase for key '/tmp/id': mypass999".to_string(),
            "error: failed compiling crate".to_string(),
        ],
        next_cursor: 12,
        truncated: false,
        total_buffered: 4,
    });

    registry.sync_window(sample_window(
        "main",
        true,
        "pane-5",
        Some("pty-5"),
        None,
        Some(5_000),
    ));

    assert!(registry.is_human_active_in_pane("pane-5", 10_000, 8_000));
    assert!(!registry.is_human_active_in_pane("pane-5", 20_000, 8_000));

    let all_read = registry.read_pane_buffer(&pty, "pane-5", 50, Some(8), None)?;
    assert_eq!(all_read.next_cursor, 12);
    assert_eq!(all_read.lines.len(), 4);
    assert!(!all_read.lines[1].contains("supersecret123"));
    assert!(!all_read.lines[2].contains("mypass999"));

    let filtered = registry.read_pane_buffer(&pty, "pane-5", 50, None, Some("failed"))?;
    assert_eq!(filtered.lines, vec!["error: failed compiling crate"]);

    registry.remove_window("main");
    assert!(!registry.is_human_active_in_pane("pane-5", 10_000, 8_000));
    assert!(registry
        .read_pane_buffer(&pty, "pane-5", 50, None, None)
        .is_err());
    Ok(())
}

fn make_pty_runtime(
    pty_id: &str,
    pane_id: &str,
    preset_id: &str,
    status: crate::contracts::PaneStatus,
) -> crate::services::pty_service::PtyRuntimeSnapshot {
    crate::services::pty_service::PtyRuntimeSnapshot {
        pty_id: pty_id.to_string(),
        window_label: "win-1".to_string(),
        pane_id: Some(pane_id.to_string()),
        preset_id: Some(preset_id.to_string()),
        ssh_host_id: None,
        pid: (status == crate::contracts::PaneStatus::Running).then_some(1234),
        live_cwd: Some("/repo/a".to_string()),
        status,
        detected_ports: vec![],
        last_command_exit_code: (status == crate::contracts::PaneStatus::Exited).then_some(0),
        buffer_cursor: 0,
    }
}

fn make_session_pane(
    pane_id: &str,
    mode: crate::contracts::OmniPaneMode,
    pty_id: Option<&str>,
    preset: &str,
    sid: &str,
) -> crate::contracts::OmniPaneMirrorInput {
    crate::contracts::OmniPaneMirrorInput {
        pane_id: pane_id.to_string(),
        tab_id: "t-1".to_string(),
        mode,
        pty_id: pty_id.map(str::to_string),
        title: pane_id.to_string(),
        preset_id: Some(preset.to_string()),
        ai_session_id: Some(sid.to_string()),
        status: crate::contracts::PaneStatus::Running,
        live_cwd: Some("/repo/a".to_string()),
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

#[test]
fn list_active_ai_sessions_reports_live_and_skeleton_and_excludes_exited() {
    use crate::contracts::{
        OmniGlassSnapshot, OmniPaneMode, OmniSplitNode, OmniTabMirror, OmniWindowMirrorSyncRequest,
        PaneStatus, SessionCliKind, WorkspaceKind,
    };

    let registry = WorkspaceMirrorRegistry::default();
    let pty = MockPtyManager::default();
    pty.insert_runtime(make_pty_runtime(
        "pty-live",
        "p-live",
        "codex",
        PaneStatus::Running,
    ));
    pty.insert_runtime(make_pty_runtime(
        "pty-dead",
        "p-dead",
        "claude",
        PaneStatus::Exited,
    ));

    registry.sync_window(OmniWindowMirrorSyncRequest {
        window_label: "win-1".to_string(),
        workspace_kind: WorkspaceKind::LocalProject,
        project_root: Some("/repo/a".to_string()),
        window_focused: true,
        sidebar_view: "tree".to_string(),
        sidebar_collapsed: false,
        active_tab_id: Some("t-1".to_string()),
        tabs: vec![OmniTabMirror {
            id: "t-1".to_string(),
            title: "Main".to_string(),
            root: OmniSplitNode::Leaf {
                pane_id: "p-live".to_string(),
            },
            focused_pane_id: "p-live".to_string(),
            zoomed_pane_id: None,
            pane_ids: vec![
                "p-live".to_string(),
                "p-dead".to_string(),
                "p-skel".to_string(),
            ],
        }],
        panes: vec![
            make_session_pane(
                "p-live",
                OmniPaneMode::Terminal,
                Some("pty-live"),
                "codex",
                "sid-live",
            ),
            make_session_pane(
                "p-dead",
                OmniPaneMode::Terminal,
                Some("pty-dead"),
                "claude",
                "sid-dead",
            ),
            make_session_pane(
                "p-skel",
                OmniPaneMode::ResumeSkeleton,
                None,
                "antigravity",
                "sid-skel",
            ),
        ],
        glass: OmniGlassSnapshot::default(),
        synced_at_ms: 100,
    });

    let active = registry.list_active_ai_sessions(&pty);
    assert_eq!(active.len(), 2);
    assert!(active
        .iter()
        .any(|a| a.session_id == "sid-live" && a.running));
    assert!(active
        .iter()
        .any(|a| a.session_id == "sid-skel" && !a.running));
    assert!(registry
        .find_active_ai_session(&pty, SessionCliKind::Claude, "sid-dead")
        .is_none());
    assert!(registry
        .find_active_ai_session(&pty, SessionCliKind::Codex, "sid-live")
        .is_some());
    assert!(registry
        .find_active_ai_session(&pty, SessionCliKind::Claude, "sid-live")
        .is_none());
}

#[test]
fn read_pane_buffer_supports_grep_context_and_command_blocks() -> Result<(), AppError> {
    let registry = WorkspaceMirrorRegistry::default();
    let pty = MockPtyManager::default();
    registry.sync_window(sample_window(
        "main",
        false,
        "p-1",
        Some("pty-1"),
        None,
        None,
    ));
    pty.insert_slice(PtyReadSlice {
        pty_id: "pty-1".to_string(),
        lines: vec![
            "ctx-top".to_string(),
            "ERR-1: TOKEN=secret123".to_string(),
            "ctx-bottom-1".to_string(),
            "unrelated-middle".to_string(),
            "ctx-before-2".to_string(),
            "ERR-2: second failure".to_string(),
        ],
        next_cursor: 6,
        truncated: false,
        total_buffered: 6,
    });
    pty.insert_cmd_slice(PtyCommandReadSlice {
        pty_id: "pty-1".to_string(),
        command: OmniCommandBlock {
            command_id: Some("cmd-99".to_string()),
            cmdline: Some("AUTH_TOKEN=topsecret cargo test".to_string()),
            exit_code: Some(101),
            running: false,
            start_cursor: 0,
            end_cursor: Some(2),
            started_at_ms: 100,
            finished_at_ms: Some(250),
            duration_ms: Some(150),
        },
        lines: vec!["compiling".to_string(), "ERR-cmd".to_string()],
        next_cursor: 2,
        truncated: false,
        total_buffered: 6,
    });

    let grep_ctx = registry.read_pane_buffer_with_query(
        &pty,
        "p-1",
        &PaneReadQuery {
            tail_lines: 50,
            since_cursor: None,
            grep: Some("ERR-"),
            context_lines: 1,
            last_command: false,
            recent_commands: 0,
            command_id: None,
        },
    )?;
    assert_eq!(grep_ctx.lines[0], "ctx-top");
    assert!(!grep_ctx.lines[1].contains("secret123"));
    assert_eq!(grep_ctx.lines[2], "ctx-bottom-1");
    assert_eq!(grep_ctx.lines[3], "--");
    assert_eq!(grep_ctx.lines[4], "ctx-before-2");
    assert_eq!(grep_ctx.lines[5], "ERR-2: second failure");

    let cmd_res = registry.read_pane_buffer_with_query(
        &pty,
        "p-1",
        &PaneReadQuery {
            tail_lines: 50,
            since_cursor: None,
            grep: None,
            context_lines: 0,
            last_command: true,
            recent_commands: 2,
            command_id: None,
        },
    )?;
    let cmd = cmd_res
        .command
        .as_ref()
        .ok_or_else(|| AppError::new(ErrorCode::InternalError, "missing cmd"))?;
    assert!(!cmd.cmdline.as_deref().unwrap_or("").contains("topsecret"));
    assert_eq!(cmd.exit_code, Some(101));
    assert_eq!(cmd_res.recent_commands.len(), 1);
    assert_eq!(
        cmd_res.lines,
        vec!["compiling".to_string(), "ERR-cmd".to_string()]
    );

    let by_id = registry.read_pane_buffer_with_query(
        &pty,
        "p-1",
        &PaneReadQuery {
            tail_lines: 50,
            command_id: Some("cmd-99"),
            ..Default::default()
        },
    )?;
    assert_eq!(
        by_id.command.as_ref().and_then(|c| c.command_id.as_deref()),
        Some("cmd-99")
    );
    Ok(())
}

#[test]
fn stale_mirror_sync_does_not_overwrite_newer_pane_topology() {
    let registry = WorkspaceMirrorRegistry::default();
    let mut newer = sample_window("main", true, "p-new", Some("pty-new"), None, None);
    newer.synced_at_ms = 200;
    assert_eq!(registry.sync_window(newer), Vec::<String>::new());

    let mut stale = sample_window("main", true, "p-old", Some("pty-old"), None, None);
    stale.synced_at_ms = 150;
    let removed = registry.sync_window(stale);
    assert_eq!(removed, Vec::<String>::new());
    assert!(registry.find_pane_owner("p-new").is_some());
    assert!(registry.find_pane_owner("p-old").is_none());
}

#[test]
fn waits_inspect_only_target_and_exited_panes_release_session_once() -> Result<(), String> {
    let registry = WorkspaceMirrorRegistry::default();
    let pty = MockPtyManager::default();
    registry.sync_window(sample_window(
        "other",
        false,
        "p2",
        Some("pty2"),
        Some(SshEnvTag::Prod),
        None,
    ));
    registry.sync_window(sample_window("main", true, "p1", Some("pty1"), None, None));
    let pane = registry.wait_snapshot(&pty, "p1").ok_or("missing target")?;
    assert_eq!(pane.pty_id.as_deref(), Some("pty1"));
    assert_eq!(
        *pty.inspections.lock().map_err(|_| "inspections")?,
        vec!["pty1"]
    );
    let mut exited = sample_window("main", true, "p1", None, None, None);
    exited.panes[0].status = PaneStatus::Exited;
    assert_eq!(registry.sync_window(exited.clone()), vec!["p1"]);
    assert_eq!(registry.sync_window(exited), Vec::<String>::new());
    Ok(())
}
