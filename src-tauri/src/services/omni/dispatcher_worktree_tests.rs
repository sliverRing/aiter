use std::collections::HashMap;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde_json::json;
use tempfile::TempDir;

use super::dispatcher::{OmniDispatcher, OmniHostBridge, OmniRequestMeta};
use super::{OmniDialogueBroker, WorkspaceMirrorRegistry};
use crate::contracts::{
    GitWorktreeCreateRequest, IdeDiagnosticItem, OmniActionEvent, OmniDialoguePromptEvent,
    OmniDialogueReplyRequest, OmniGlassSnapshot, OmniLspLocationItem, OmniLspQueryEvent,
    OmniLspQueryKind, OmniLspQueryReplyRequest, OmniNotifyEvent, OmniPaneMirrorInput, OmniPaneMode,
    OmniReviewPromptEvent, OmniSplitNode, OmniTabMirror, OmniWindowMirrorSyncRequest, PaneStatus,
    PtySpawnRequest, PtySpawnResponse, PtyTailResponse, WorkspaceKind,
};
use crate::error::{AppError, ErrorCode};
use crate::services::env_probe::EnvService;
use crate::services::git_ops;
use crate::services::platform::secret_store::InMemorySecretStore;
use crate::services::pty_runner::{PtyEventSink, PtyOutputSink};
use crate::services::pty_service::{PtyManager, PtyReadSlice, PtyRuntimeSnapshot};
use crate::services::ssh_service::SshHostService;

#[derive(Default)]
struct OpsTestPty {
    writes: Mutex<Vec<(String, Vec<u8>)>>,
    runtimes: Mutex<HashMap<String, PtyRuntimeSnapshot>>,
}

impl PtyManager for OpsTestPty {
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
    fn inspect_runtime(&self, pty_id: &str) -> Option<PtyRuntimeSnapshot> {
        self.runtimes.lock().ok()?.get(pty_id).cloned()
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
struct OpsTestHost {
    project_root: Mutex<Option<String>>,
    emitted: Mutex<Vec<(String, OmniActionEvent)>>,
    dialogues: Mutex<Vec<(String, OmniDialoguePromptEvent)>>,
    reviews: Mutex<Vec<(String, OmniReviewPromptEvent)>>,
    lsp_queries: Mutex<Vec<(String, OmniLspQueryEvent)>>,
}

impl OmniHostBridge for OpsTestHost {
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
    fn emit_omni_lsp_query(
        &self,
        window_label: &str,
        event: OmniLspQueryEvent,
    ) -> Result<(), String> {
        if let Ok(mut g) = self.lsp_queries.lock() {
            g.push((window_label.to_string(), event));
        }
        Ok(())
    }
    fn emit_omni_notify(&self, _: &str, _: OmniNotifyEvent) -> Result<(), String> {
        Ok(())
    }
    fn resolve_window_project_root(&self, _: &str) -> Option<String> {
        self.project_root.lock().ok()?.clone()
    }
}

fn make_pane(
    pane_id: &str,
    tab_id: &str,
    mode: OmniPaneMode,
    pty_id: Option<&str>,
) -> OmniPaneMirrorInput {
    OmniPaneMirrorInput {
        pane_id: pane_id.to_string(),
        tab_id: tab_id.to_string(),
        mode,
        pty_id: pty_id.map(str::to_string),
        title: pane_id.to_string(),
        preset_id: Some("codex".to_string()),
        ai_session_id: Some("sess-1".to_string()),
        status: if pty_id.is_some() {
            PaneStatus::Idle
        } else {
            PaneStatus::Exited
        },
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

fn sync_two_tabs(mirror: &WorkspaceMirrorRegistry, project_root: Option<&str>) {
    mirror.sync_window(OmniWindowMirrorSyncRequest {
        window_label: "main".to_string(),
        workspace_kind: WorkspaceKind::LocalProject,
        project_root: project_root.map(str::to_string),
        window_focused: true,
        sidebar_view: "tree".to_string(),
        sidebar_collapsed: false,
        active_tab_id: Some("tab-1".to_string()),
        tabs: vec![
            OmniTabMirror {
                id: "tab-1".to_string(),
                title: "Tab 1".to_string(),
                root: OmniSplitNode::Leaf {
                    pane_id: "p-caller".to_string(),
                },
                focused_pane_id: "p-caller".to_string(),
                zoomed_pane_id: None,
                pane_ids: vec!["p-caller".to_string()],
            },
            OmniTabMirror {
                id: "tab-2".to_string(),
                title: "Tab 2".to_string(),
                root: OmniSplitNode::Leaf {
                    pane_id: "p-skel".to_string(),
                },
                focused_pane_id: "p-skel".to_string(),
                zoomed_pane_id: None,
                pane_ids: vec!["p-skel".to_string()],
            },
        ],
        panes: vec![
            make_pane(
                "p-caller",
                "tab-1",
                OmniPaneMode::Terminal,
                Some("pty-caller"),
            ),
            make_pane("p-skel", "tab-2", OmniPaneMode::ResumeSkeleton, None),
        ],
        glass: OmniGlassSnapshot::default(),
        synced_at_ms: 1000,
    });
}

struct OpsTestHarness {
    mirror: Arc<WorkspaceMirrorRegistry>,
    host: Arc<OpsTestHost>,
    dialogue: Arc<OmniDialogueBroker>,
    dispatcher: Arc<OmniDispatcher>,
}

fn build_harness(project_root: Option<&str>) -> OpsTestHarness {
    let mirror = Arc::new(WorkspaceMirrorRegistry::default());
    sync_two_tabs(&mirror, project_root);
    let pty = Arc::new(OpsTestPty::default());
    let ssh = Arc::new(SshHostService::new(
        std::env::temp_dir().join("aiter-ops-test-ssh"),
        Arc::new(InMemorySecretStore::default()),
    ));
    let dialogue = Arc::new(OmniDialogueBroker::new());
    let dispatcher = Arc::new(
        OmniDispatcher::new(
            Arc::clone(&mirror),
            pty as Arc<dyn PtyManager>,
            ssh,
            EnvService::default(),
            Arc::new(AtomicBool::new(false)),
        )
        .with_dialogue(Arc::clone(&dialogue))
        .with_spawn_ready_timeout(Duration::from_millis(80))
        .with_submit_delay(Duration::ZERO),
    );
    let host = Arc::new(OpsTestHost {
        project_root: Mutex::new(project_root.map(str::to_string)),
        ..OpsTestHost::default()
    });
    OpsTestHarness {
        mirror,
        host,
        dialogue,
        dispatcher,
    }
}

#[test]
fn hydrates_resume_skeleton_on_explicit_hydrate_send_and_agent_wake() -> Result<(), String> {
    let OpsTestHarness {
        mirror,
        host,
        dispatcher,
        ..
    } = build_harness(None);
    mirror.register_ai_spawned_pane("main", "p-skel");
    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-caller".to_string()),
        ..OmniRequestMeta::default()
    };

    // Simulate frontend completing pane_hydrate asynchronously
    let mirror_worker = Arc::clone(&mirror);
    let host_ref = Arc::clone(&host);
    let worker = thread::spawn(move || {
        for _ in 0..80 {
            let requested = host_ref
                .emitted
                .lock()
                .is_ok_and(|g| g.iter().any(|(_, e)| e.kind == "pane_hydrate"));
            if requested {
                mirror_worker.sync_window(OmniWindowMirrorSyncRequest {
                    window_label: "main".to_string(),
                    workspace_kind: WorkspaceKind::LocalProject,
                    project_root: None,
                    window_focused: true,
                    sidebar_view: "tree".to_string(),
                    sidebar_collapsed: false,
                    active_tab_id: Some("tab-1".to_string()),
                    tabs: vec![],
                    panes: vec![
                        make_pane(
                            "p-caller",
                            "tab-1",
                            OmniPaneMode::Terminal,
                            Some("pty-caller"),
                        ),
                        make_pane(
                            "p-skel",
                            "tab-2",
                            OmniPaneMode::Terminal,
                            Some("pty-hydrated"),
                        ),
                    ],
                    glass: OmniGlassSnapshot::default(),
                    synced_at_ms: 1001,
                });
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
    });

    let res = dispatcher.dispatch(
        host.as_ref(),
        "omni_pane_hydrate",
        &json!({ "paneId": "p-skel", "timeoutSec": 1 }),
        &meta,
    )?;
    worker.join().map_err(|_| "worker panic".to_string())?;
    assert_eq!(res["ready"], true);
    assert_eq!(res["alreadyHydrated"], false);
    assert_eq!(res["ptyId"], "pty-hydrated");

    // Calling hydrate again reports alreadyHydrated: true immediately
    let res2 = dispatcher.dispatch(
        host.as_ref(),
        "omni_pane_hydrate",
        &json!({ "paneId": "p-skel" }),
        &meta,
    )?;
    assert_eq!(res2["alreadyHydrated"], true);
    assert_eq!(res2["ptyId"], "pty-hydrated");
    Ok(())
}

fn run_git(dir: &Path, args: &[&str]) -> Result<(), String> {
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).to_string());
    }
    Ok(())
}

fn trigger_worktree_review(
    dispatcher: &Arc<OmniDispatcher>,
    host: &Arc<OpsTestHost>,
    dialogue: &Arc<OmniDialogueBroker>,
    meta: &OmniRequestMeta,
) -> Result<(), String> {
    let d_rev = Arc::clone(dispatcher);
    let h_rev = Arc::clone(host);
    let m_rev = meta.clone();
    let rev_thread = thread::spawn(move || {
        d_rev.dispatch(
            h_rev.as_ref(),
            "omni_ui_review",
            &json!({ "worktreeBranch": "feat/batch", "summary": "Review batch", "timeoutSec": 5 }),
            &m_rev,
        )
    });
    let rev_evt = loop {
        if let Some(evt) = host
            .reviews
            .lock()
            .ok()
            .and_then(|g| g.first().map(|(_, e)| e.clone()))
        {
            break evt;
        }
        thread::sleep(Duration::from_millis(5));
    };
    assert_eq!(
        rev_evt.paths,
        vec!["one.ts".to_string(), "two.ts".to_string()]
    );
    assert_eq!(rev_evt.scope_label.as_deref(), Some("worktree:feat/batch"));
    dialogue
        .resolve_review(crate::contracts::OmniReviewReplyRequest {
            request_id: rev_evt.request_id,
            approved: true,
            summary_comment: Some("Ship it".to_string()),
            line_comments: vec![],
        })
        .map_err(|e| e.message)?;
    let rev_res = rev_thread.join().map_err(|_| "rev panic".to_string())??;
    assert_eq!(rev_res["approved"], true);
    Ok(())
}

#[test]
fn worktree_manage_and_multi_file_review_work_end_to_end() -> Result<(), String> {
    let dir = TempDir::new().map_err(|e| e.to_string())?;
    let root_buf = dir.path().join("repo");
    std::fs::create_dir_all(&root_buf).map_err(|e| e.to_string())?;
    let root = root_buf.as_path();
    run_git(root, &["init", "-b", "main"])?;
    run_git(root, &["config", "user.email", "test@aiter.local"])?;
    run_git(root, &["config", "user.name", "Aiter Test"])?;
    std::fs::write(root.join("a.txt"), "base\n").map_err(|e| e.to_string())?;
    run_git(root, &["add", "a.txt"])?;
    run_git(root, &["commit", "-m", "init"])?;

    let root_str = root.to_string_lossy().to_string();
    let wt = git_ops::create_worktree_with_env::<std::collections::hash_map::RandomState>(
        &GitWorktreeCreateRequest {
            project_root: root_str.clone(),
            branch_name: "feat/batch".to_string(),
            base_ref: None,
        },
        None,
    )
    .map_err(|e| e.message)?;
    let wt_path = Path::new(&wt.path);
    std::fs::write(wt_path.join("one.ts"), "export const a = 1;\n").map_err(|e| e.to_string())?;
    std::fs::write(wt_path.join("two.ts"), "export const b = 2;\n").map_err(|e| e.to_string())?;
    run_git(wt_path, &["add", "one.ts", "two.ts"])?;
    run_git(wt_path, &["commit", "-m", "feat files"])?;

    let OpsTestHarness {
        host,
        dialogue,
        dispatcher,
        ..
    } = build_harness(Some(&root_str));
    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-caller".to_string()),
        ..OmniRequestMeta::default()
    };

    let list = dispatcher.dispatch(
        host.as_ref(),
        "omni_worktree_manage",
        &json!({ "action": "list" }),
        &meta,
    )?;
    let wt_items = list["worktrees"].as_array().ok_or("missing worktrees")?;
    assert!(wt_items
        .iter()
        .any(|w| w["branch"] == "feat/batch" && w["aheadCount"] == 1));

    let check = dispatcher.dispatch(
        host.as_ref(),
        "omni_worktree_manage",
        &json!({ "action": "check_merge", "branch": "feat/batch" }),
        &meta,
    )?;
    assert_eq!(check["canMergeCleanly"], true);

    trigger_worktree_review(&dispatcher, &host, &dialogue, &meta)?;

    let d_merge = Arc::clone(&dispatcher);
    let h_merge = Arc::clone(&host);
    let m_merge = meta;
    let merge_thread = thread::spawn(move || {
        d_merge.dispatch(
            h_merge.as_ref(),
            "omni_worktree_manage",
            &json!({ "action": "merge", "branch": "feat/batch", "removeWorktree": true }),
            &m_merge,
        )
    });
    let dlg_id = loop {
        if let Some(id) = host
            .dialogues
            .lock()
            .ok()
            .and_then(|g| g.first().map(|(_, e)| e.request_id.clone()))
        {
            break id;
        }
        thread::sleep(Duration::from_millis(5));
    };
    dialogue
        .resolve_ask(OmniDialogueReplyRequest {
            request_id: dlg_id,
            approved: true,
            ..OmniDialogueReplyRequest::default()
        })
        .map_err(|e| e.message)?;
    let merge_res = merge_thread
        .join()
        .map_err(|_| "merge panic".to_string())??;
    assert_eq!(merge_res["worktreeRemoved"], true);
    assert!(root.join("one.ts").exists());
    Ok(())
}

#[test]
fn headless_lsp_inspect_and_context_inspect_paths_resolve_cleanly() -> Result<(), String> {
    let OpsTestHarness {
        host,
        dialogue,
        dispatcher,
        ..
    } = build_harness(Some("/tmp/repo"));
    let meta = OmniRequestMeta {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-caller".to_string()),
        ..OmniRequestMeta::default()
    };

    let d_lsp = Arc::clone(&dispatcher);
    let h_lsp = Arc::clone(&host);
    let m_lsp = meta.clone();
    let lsp_thread = thread::spawn(move || {
        d_lsp.dispatch(
            h_lsp.as_ref(),
            "omni_lsp_inspect",
            &json!({
                "action": "references",
                "path": "src/main.ts",
                "line": 12,
                "column": 4,
                "timeoutSec": 5
            }),
            &m_lsp,
        )
    });
    let query_evt = loop {
        if let Some(evt) = host
            .lsp_queries
            .lock()
            .ok()
            .and_then(|g| g.first().map(|(_, e)| e.clone()))
        {
            break evt;
        }
        thread::sleep(Duration::from_millis(5));
    };
    assert_eq!(query_evt.kind, OmniLspQueryKind::References);
    assert_eq!(query_evt.path.as_deref(), Some("src/main.ts"));
    dialogue
        .resolve_lsp_query(OmniLspQueryReplyRequest {
            request_id: query_evt.request_id,
            diagnostics: vec![],
            locations: vec![OmniLspLocationItem {
                rel_path: "src/app.ts".to_string(),
                line: 8,
                column: 3,
                end_line: Some(8),
                end_column: Some(9),
            }],
            queried_paths: vec!["src/main.ts".to_string()],
            unavailable_paths: vec![],
            error: None,
        })
        .map_err(|e| e.message)?;
    let refs = lsp_thread.join().map_err(|_| "lsp panic".to_string())??;
    assert_eq!(refs["locations"][0]["relPath"], "src/app.ts");

    // omni_context_inspect with paths delegates diagnostics even with closed Glass
    let d_ctx = Arc::clone(&dispatcher);
    let h_ctx = Arc::clone(&host);
    let ctx_thread = thread::spawn(move || {
        d_ctx.dispatch(
            h_ctx.as_ref(),
            "omni_context_inspect",
            &json!({ "paths": ["src/err.rs"], "includeGit": false, "timeoutSec": 5 }),
            &meta,
        )
    });
    let diag_evt = loop {
        if let Some(evt) = host
            .lsp_queries
            .lock()
            .ok()
            .and_then(|g| g.get(1).map(|(_, e)| e.clone()))
        {
            break evt;
        }
        thread::sleep(Duration::from_millis(5));
    };
    assert_eq!(diag_evt.kind, OmniLspQueryKind::Diagnostics);
    dialogue
        .resolve_lsp_query(OmniLspQueryReplyRequest {
            request_id: diag_evt.request_id,
            diagnostics: vec![IdeDiagnosticItem {
                rel_path: "src/err.rs".to_string(),
                line: 4,
                severity: "error".to_string(),
                message: "mismatched types".to_string(),
            }],
            locations: vec![],
            queried_paths: vec!["src/err.rs".to_string()],
            unavailable_paths: vec![],
            error: None,
        })
        .map_err(|e| e.message)?;
    let ctx_res = ctx_thread.join().map_err(|_| "ctx panic".to_string())??;
    assert_eq!(ctx_res["diagnostics"][0]["message"], "mismatched types");
    Ok(())
}
