use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use chrono::Utc;
use regex::Regex;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::contracts::{
    GitWorktreeCreateRequest, OmniActionEvent, OmniContextInspectResult, OmniDialoguePromptEvent,
    OmniNotifyEvent, OmniPaneSendResult, OmniPaneSnapshot, OmniPaneSpawnResult, OmniPaneWaitResult,
    OmniReviewPromptEvent, OmniWindowSnapshot, PaneStatus,
};
use crate::services::env_probe::EnvService;
use crate::services::omni::{OmniDialogueBroker, WorkspaceMirrorRegistry};
use crate::services::pty_service::PtyManager;
use crate::services::ssh_service::SshHostService;
use crate::services::{git_ops, git_service};

const HUMAN_ACTIVE_MUTEX_MS: i64 = 8_000;
const DEFAULT_TAIL_LINES: usize = 120;
const MAX_TAIL_LINES: usize = 500;
const DEFAULT_WAIT_SECS: u64 = 30;
const MAX_WAIT_SECS: u64 = 120;
const WAIT_POLL_INTERVAL: Duration = Duration::from_millis(100);
const DEFAULT_L2_CONFIRM_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_GIT_PATHS: usize = 200;

pub const DEFAULT_MAX_AI_SPAWNED_PANES: usize = 4;

pub trait OmniHostBridge: Send + Sync {
    fn list_window_labels(&self) -> Vec<String>;
    fn focused_window_label(&self) -> Option<String>;
    fn focus_window(&self, window_label: &str) -> Result<(), String>;
    fn emit_omni_action(&self, window_label: &str, event: OmniActionEvent) -> Result<(), String>;
    fn emit_omni_dialogue(
        &self,
        window_label: &str,
        event: OmniDialoguePromptEvent,
    ) -> Result<(), String>;
    fn emit_omni_review(
        &self,
        window_label: &str,
        event: OmniReviewPromptEvent,
    ) -> Result<(), String>;
    fn emit_omni_notify(&self, window_label: &str, event: OmniNotifyEvent) -> Result<(), String>;
    fn resolve_window_project_root(&self, window_label: &str) -> Option<String>;
}

#[derive(Debug, Clone, Default)]
pub struct OmniRequestMeta {
    pub caller_window: Option<String>,
    pub caller_pane_id: Option<String>,
    pub caller_cwd: Option<String>,
}

pub struct OmniDispatcher {
    pub(super) mirror: Arc<WorkspaceMirrorRegistry>,
    pty_manager: Arc<dyn PtyManager>,
    ssh_service: Arc<SshHostService>,
    env_service: EnvService,
    stop: Arc<AtomicBool>,
    pub(super) dialogue: Arc<OmniDialogueBroker>,
    pub(super) l2_timeout: Duration,
    max_ai_spawned_panes: usize,
}

pub(super) fn non_empty_arg(params: &Value, key: &str) -> Option<String> {
    params
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub(super) fn require_non_empty_arg(params: &Value, key: &str) -> Result<String, String> {
    non_empty_arg(params, key).ok_or_else(|| format!("INVALID_INPUT: `{key}` is required"))
}

pub(super) fn opt_bool_default(params: &Value, key: &str, default_val: bool) -> bool {
    params
        .get(key)
        .and_then(Value::as_bool)
        .unwrap_or(default_val)
}

pub(super) fn to_json_value<T: serde::Serialize>(val: &T) -> Result<Value, String> {
    serde_json::to_value(val).map_err(|e| e.to_string())
}

impl OmniDispatcher {
    #[must_use]
    pub fn new(
        mirror: Arc<WorkspaceMirrorRegistry>,
        pty_manager: Arc<dyn PtyManager>,
        ssh_service: Arc<SshHostService>,
        env_service: EnvService,
        stop: Arc<AtomicBool>,
    ) -> Self {
        Self {
            mirror,
            pty_manager,
            ssh_service,
            env_service,
            stop,
            dialogue: Arc::new(OmniDialogueBroker::new()),
            l2_timeout: DEFAULT_L2_CONFIRM_TIMEOUT,
            max_ai_spawned_panes: DEFAULT_MAX_AI_SPAWNED_PANES,
        }
    }

    #[must_use]
    pub fn with_dialogue(mut self, dialogue: Arc<OmniDialogueBroker>) -> Self {
        self.dialogue = dialogue;
        self
    }

    #[must_use]
    pub fn with_l2_timeout(mut self, timeout: Duration) -> Self {
        self.l2_timeout = timeout;
        self
    }

    #[must_use]
    pub fn with_max_ai_spawned_panes(mut self, max: usize) -> Self {
        self.max_ai_spawned_panes = max;
        self
    }

    pub fn dispatch(
        &self,
        host: &dyn OmniHostBridge,
        action: &str,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        match action {
            "omni_whoami" => self.handle_whoami(meta),
            "omni_workspace_snapshot" => self.handle_workspace_snapshot(params),
            "omni_pane_read" => self.handle_pane_read(params),
            "omni_context_inspect" => self.handle_context_inspect(host, params, meta),
            "omni_pane_send" => self.handle_pane_send(host, params, meta),
            "omni_pane_wait" => self.handle_pane_wait(params),
            "omni_window_control" => self.handle_window_control(host, params, meta),
            "omni_tab_control" => self.handle_tab_control(host, params, meta),
            "omni_pane_spawn" => self.handle_pane_spawn(host, params, meta),
            "omni_pane_close" => self.handle_pane_close(host, params, meta),
            "omni_glass_control" => self.handle_glass_control(host, params, meta),
            "omni_ui_ask" => self.handle_ui_ask(host, params, meta),
            "omni_ui_review" => self.handle_ui_review(host, params, meta),
            "omni_ui_notify" => self.handle_ui_notify(host, params, meta),
            other => Err(format!("INVALID_INPUT: Unsupported Omni action `{other}`")),
        }
    }

    pub(super) fn resolve_caller_window(&self, meta: &OmniRequestMeta) -> Option<String> {
        if let Some(ref win) = meta.caller_window {
            let trimmed = win.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
        self.mirror
            .resolve_whoami(
                self.pty_manager.as_ref(),
                meta.caller_window.as_deref(),
                meta.caller_pane_id.as_deref(),
                meta.caller_cwd.as_deref(),
            )
            .map(|w| w.window_label)
    }

    pub(super) fn resolve_target_window(
        &self,
        host: &dyn OmniHostBridge,
        explicit: Option<&str>,
        meta: &OmniRequestMeta,
    ) -> Result<String, String> {
        if let Some(lbl) = explicit.map(str::trim).filter(|s| !s.is_empty()) {
            return Ok(lbl.to_string());
        }
        if let Some(caller) = self.resolve_caller_window(meta) {
            return Ok(caller);
        }
        if let Some(focused) = host.focused_window_label() {
            return Ok(focused);
        }
        let snap = self.mirror.build_workspace_snapshot(
            self.pty_manager.as_ref(),
            Some(self.ssh_service.as_ref()),
            None,
            true,
        );
        snap.focused_window_label
            .or_else(|| snap.windows.first().map(|w| w.window_label.clone()))
            .or_else(|| host.list_window_labels().into_iter().next())
            .ok_or_else(|| "WINDOW_NOT_FOUND: No open workspace window".to_string())
    }

    pub(super) fn ensure_same_window(
        &self,
        host: &dyn OmniHostBridge,
        target_window: &str,
        meta: &OmniRequestMeta,
        pane_id: Option<&str>,
        op: &str,
    ) -> Result<(), String> {
        if let Some(caller_win) = self.resolve_caller_window(meta) {
            if caller_win != target_window {
                let scope = format!("l2:cross_window:{caller_win}->{target_window}");
                let title = format!("Cross-window: {op}");
                let body = format!(
                    "Agent in `{caller_win}` requests permission to perform `{op}` in `{target_window}`."
                );
                self.request_l2_confirmation(host, target_window, &scope, pane_id, &title, &body)?;
            }
        }
        Ok(())
    }

    pub(super) fn find_pane_snapshot(
        &self,
        pane_id: &str,
    ) -> Option<(OmniWindowSnapshot, OmniPaneSnapshot)> {
        let snap = self.mirror.build_workspace_snapshot(
            self.pty_manager.as_ref(),
            Some(self.ssh_service.as_ref()),
            None,
            true,
        );
        for win in snap.windows {
            if let Some(pane) = win.panes.iter().find(|p| p.pane_id == pane_id).cloned() {
                return Some((win, pane));
            }
        }
        None
    }

    fn handle_whoami(&self, meta: &OmniRequestMeta) -> Result<Value, String> {
        let resp = self
            .mirror
            .resolve_whoami(
                self.pty_manager.as_ref(),
                meta.caller_window.as_deref(),
                meta.caller_pane_id.as_deref(),
                meta.caller_cwd.as_deref(),
            )
            .ok_or_else(|| {
                "PANE_NOT_FOUND: Could not map caller to any active Aiter pane".to_string()
            })?;
        to_json_value(&resp)
    }

    fn handle_workspace_snapshot(&self, params: &Value) -> Result<Value, String> {
        let window_filter = non_empty_arg(params, "windowLabel");
        let include_all = opt_bool_default(params, "includeAllWindows", true);
        let snap = self.mirror.build_workspace_snapshot(
            self.pty_manager.as_ref(),
            Some(self.ssh_service.as_ref()),
            window_filter.as_deref(),
            include_all,
        );
        to_json_value(&snap)
    }

    fn handle_pane_read(&self, params: &Value) -> Result<Value, String> {
        let pane_id = require_non_empty_arg(params, "paneId")?;
        let tail_lines = params
            .get("tailLines")
            .and_then(Value::as_u64)
            .and_then(|n| usize::try_from(n).ok())
            .map_or(DEFAULT_TAIL_LINES, |n| n.clamp(1, MAX_TAIL_LINES));
        let since_cursor = params.get("sinceCursor").and_then(Value::as_u64);
        let grep = non_empty_arg(params, "grep");
        let result = self
            .mirror
            .read_pane_buffer(
                self.pty_manager.as_ref(),
                &pane_id,
                tail_lines,
                since_cursor,
                grep.as_deref(),
            )
            .map_err(|e| format!("{:?}: {}", e.code, e.message))?;
        to_json_value(&result)
    }

    fn handle_context_inspect(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let target_label = self.resolve_target_window(
            host,
            non_empty_arg(params, "windowLabel").as_deref(),
            meta,
        )?;
        let include_diag = opt_bool_default(params, "includeDiagnostics", true);
        let include_git = opt_bool_default(params, "includeGit", true);

        let snap = self.mirror.build_workspace_snapshot(
            self.pty_manager.as_ref(),
            None,
            Some(&target_label),
            false,
        );
        let win = snap.windows.into_iter().next();
        let project_root = win
            .as_ref()
            .and_then(|w| w.project_root.clone())
            .or_else(|| host.resolve_window_project_root(&target_label));
        let glass = win.map_or_default(|w| w.glass);

        let (git_branch, git_staged_count, git_unstaged_count, git_changed_paths) = if include_git {
            if let Some(ref root) = project_root {
                let env_map = &self.env_service.get_or_probe().env_map;
                if let Ok(git) = git_service::get_status_with_env(root, Some(env_map)) {
                    let mut paths: Vec<String> = git.entries.keys().cloned().collect();
                    paths.sort();
                    paths.truncate(MAX_GIT_PATHS);
                    (
                        git.branch,
                        git.staged_entries.len(),
                        git.unstaged_entries.len(),
                        paths,
                    )
                } else {
                    (None, 0, 0, Vec::new())
                }
            } else {
                (None, 0, 0, Vec::new())
            }
        } else {
            (None, 0, 0, Vec::new())
        };

        let result = OmniContextInspectResult {
            window_label: target_label,
            project_root,
            active_file: glass.active_file,
            selection: glass.selection,
            selected_text: glass.selected_text,
            diagnostics: if include_diag {
                glass.diagnostics
            } else {
                Vec::new()
            },
            git_branch,
            git_staged_count,
            git_unstaged_count,
            git_changed_paths,
        };
        to_json_value(&result)
    }

    fn handle_pane_send(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let pane_id = require_non_empty_arg(params, "paneId")?;
        let (win, pane) = self
            .find_pane_snapshot(&pane_id)
            .ok_or_else(|| format!("PANE_NOT_FOUND: Pane `{pane_id}` does not exist"))?;

        if pane.is_prod_locked {
            return Err("PROD_LOCKED: Production pane is read-only".to_string());
        }
        self.ensure_same_window(
            host,
            &win.window_label,
            meta,
            Some(&pane_id),
            "Sending input to pane",
        )?;
        if self.mirror.is_human_active_in_pane(
            &pane_id,
            Utc::now().timestamp_millis(),
            HUMAN_ACTIVE_MUTEX_MS,
        ) {
            return Err(
                "HUMAN_ACTIVE_IN_PANE: Human recently typed in or locked this pane".to_string(),
            );
        }

        let pty_id = pane
            .pty_id
            .filter(|id| !id.trim().is_empty())
            .ok_or_else(|| format!("PANE_NO_PTY: Pane `{pane_id}` has no active PTY"))?;
        let before_cursor = self
            .pty_manager
            .inspect_runtime(&pty_id)
            .map_or(pane.buffer_cursor, |r| r.buffer_cursor);
        self.mirror
            .record_ai_send_cursor(&pane_id, before_cursor, Utc::now().timestamp_millis());

        if let Some(sig) = non_empty_arg(params, "signal") {
            let normalized = sig.to_ascii_uppercase();
            let seq: &[u8] = match normalized.as_str() {
                "SIGINT" | "INT" => b"\x03",
                "EOF" | "SIGQUIT" | "QUIT" => b"\x04",
                "SIGTSTP" | "TSTP" => b"\x1a",
                _ => return Err(format!("INVALID_INPUT: Unsupported signal `{sig}`")),
            };
            self.pty_manager
                .write(&pty_id, seq)
                .map_err(|e| format!("{:?}: {}", e.code, e.message))?;
            return to_json_value(&OmniPaneSendResult {
                pane_id,
                pty_id,
                bytes_written: seq.len(),
                signal_sent: Some(normalized),
                cursor: before_cursor,
            });
        }

        let text = params
            .get("text")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "INVALID_INPUT: `text` or `signal` is required".to_string())?;
        let bracketed = opt_bool_default(params, "bracketedPaste", true);
        let submit = opt_bool_default(params, "submit", true);
        let payload = if bracketed {
            format!("\x1b[200~{text}\x1b[201~")
        } else {
            text.to_string()
        };

        self.pty_manager
            .write(&pty_id, payload.as_bytes())
            .map_err(|e| format!("{:?}: {}", e.code, e.message))?;
        let mut bytes_written = payload.len();
        if submit {
            thread::sleep(Duration::from_millis(25));
            self.pty_manager
                .write(&pty_id, b"\r")
                .map_err(|e| format!("{:?}: {}", e.code, e.message))?;
            bytes_written += 1;
        }

        to_json_value(&OmniPaneSendResult {
            pane_id,
            pty_id,
            bytes_written,
            signal_sent: None,
            cursor: before_cursor,
        })
    }

    fn handle_pane_wait(&self, params: &Value) -> Result<Value, String> {
        let pane_id = require_non_empty_arg(params, "paneId")?;
        let until = non_empty_arg(params, "until").unwrap_or_else(|| "idle".to_string());
        if !matches!(until.as_str(), "idle" | "waiting" | "exited" | "pattern") {
            return Err(format!("INVALID_INPUT: Unsupported wait target `{until}`"));
        }
        let pattern_raw = non_empty_arg(params, "pattern");
        if until == "pattern" && pattern_raw.is_none() {
            return Err(
                "INVALID_INPUT: `pattern` is required when `until` is `pattern`".to_string(),
            );
        }
        let regex = pattern_raw.as_deref().and_then(|p| Regex::new(p).ok());
        let timeout_secs = params
            .get("timeoutSec")
            .and_then(Value::as_u64)
            .map_or(DEFAULT_WAIT_SECS, |s| s.clamp(1, MAX_WAIT_SECS));

        let (_, initial_pane) = self
            .find_pane_snapshot(&pane_id)
            .ok_or_else(|| format!("PANE_NOT_FOUND: Pane `{pane_id}` does not exist"))?;
        let default_cursor = if until == "pattern" {
            self.mirror
                .recent_ai_send_cursor(&pane_id, Utc::now().timestamp_millis(), 15_000)
                .unwrap_or(initial_pane.buffer_cursor)
        } else {
            initial_pane.buffer_cursor
        };
        let mut cursor = params
            .get("sinceCursor")
            .and_then(Value::as_u64)
            .unwrap_or(default_cursor);
        let deadline = Instant::now() + Duration::from_secs(timeout_secs);

        loop {
            let pane_opt = self.find_pane_snapshot(&pane_id).map(|(_, p)| p);
            let mut matched_line: Option<String> = None;

            if pane_opt.as_ref().is_some_and(|p| p.pty_id.is_some()) {
                if let Ok(slice) = self.mirror.read_pane_buffer(
                    self.pty_manager.as_ref(),
                    &pane_id,
                    200,
                    Some(cursor),
                    None,
                ) {
                    cursor = slice.next_cursor;
                    if let Some(ref needle) = pattern_raw {
                        matched_line = slice.lines.into_iter().find(|line| {
                            regex
                                .as_ref()
                                .map_or_else(|| line.contains(needle), |re| re.is_match(line))
                        });
                    }
                }
            }

            let matched = match (until.as_str(), pane_opt.as_ref()) {
                ("pattern", _) => matched_line.is_some(),
                ("exited", None) => true,
                ("exited", Some(p)) => p.status == PaneStatus::Exited || p.pty_id.is_none(),
                ("waiting", Some(p)) => {
                    matches!(p.status, PaneStatus::Waiting | PaneStatus::Attention)
                }
                ("idle", Some(p)) => p.status == PaneStatus::Idle,
                _ => false,
            };

            if matched || Instant::now() >= deadline || self.stop.load(Ordering::Acquire) {
                let tail_lines = self
                    .mirror
                    .read_pane_buffer(self.pty_manager.as_ref(), &pane_id, 20, None, None)
                    .map_or_default(|r| r.lines);
                let final_status = pane_opt.as_ref().map_or(PaneStatus::Exited, |p| p.status);
                return to_json_value(&OmniPaneWaitResult {
                    pane_id,
                    matched,
                    timed_out: !matched,
                    status: final_status,
                    exit_code: pane_opt.as_ref().and_then(|p| p.exit_code),
                    last_command_exit_code: pane_opt
                        .as_ref()
                        .and_then(|p| p.last_command_exit_code),
                    matched_line,
                    next_cursor: cursor,
                    tail_lines,
                });
            }

            let remaining = deadline.saturating_duration_since(Instant::now());
            thread::sleep(remaining.min(WAIT_POLL_INTERVAL));
        }
    }

    fn handle_tab_control(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let action = require_non_empty_arg(params, "action")?;
        if !matches!(action.as_str(), "create" | "switch" | "rename" | "close") {
            return Err(format!("INVALID_INPUT: Unsupported tab action `{action}`"));
        }
        let target = self.resolve_target_window(
            host,
            non_empty_arg(params, "windowLabel").as_deref(),
            meta,
        )?;
        self.ensure_same_window(
            host,
            &target,
            meta,
            meta.caller_pane_id.as_deref(),
            "Controlling tabs",
        )?;

        let tab_id = non_empty_arg(params, "tabId");
        let title = non_empty_arg(params, "title");
        let preset_id = non_empty_arg(params, "presetId");

        if matches!(action.as_str(), "switch" | "close") && tab_id.is_none() {
            return Err(format!("INVALID_INPUT: `tabId` is required for `{action}`"));
        }
        if action == "rename" && title.is_none() {
            return Err("INVALID_INPUT: `title` is required for `rename`".to_string());
        }
        if action == "close" {
            let snap = self.mirror.build_workspace_snapshot(
                self.pty_manager.as_ref(),
                None,
                Some(&target),
                false,
            );
            if let Some(win) = snap.windows.first() {
                let target_tab = tab_id.as_deref().or(win.active_tab_id.as_deref());
                let has_running = target_tab.is_some_and(|tid| {
                    win.panes
                        .iter()
                        .any(|p| p.tab_id == tid && p.status == PaneStatus::Running)
                });
                if has_running {
                    self.request_l2_confirmation(
                        host,
                        &target,
                        &format!("l2:close_running_tab:{target}"),
                        meta.caller_pane_id.as_deref(),
                        "Close active running tab",
                        "Target tab still has a running process. Allow agent to close it?",
                    )?;
                }
            }
        }

        let effective_tab_id = if action == "create" {
            Some(tab_id.clone().unwrap_or_else(|| {
                format!("omni-tab-{}", &Uuid::new_v4().simple().to_string()[..8])
            }))
        } else {
            tab_id
        };
        let created_pane_id = if action == "create" {
            Some(format!(
                "omni-pane-{}",
                &Uuid::new_v4().simple().to_string()[..8]
            ))
        } else {
            None
        };

        host.emit_omni_action(
            &target,
            OmniActionEvent {
                kind: format!("tab_{action}"),
                tab_id: effective_tab_id.clone(),
                pane_id: created_pane_id.clone(),
                title,
                preset_id,
                ..Default::default()
            },
        )?;
        Ok(json!({
            "windowLabel": target,
            "action": action,
            "tabId": effective_tab_id,
            "paneId": created_pane_id,
        }))
    }

    fn handle_pane_spawn(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let target = self.resolve_target_window(
            host,
            non_empty_arg(params, "windowLabel").as_deref(),
            meta,
        )?;
        self.ensure_same_window(
            host,
            &target,
            meta,
            meta.caller_pane_id.as_deref(),
            "Spawning a pane",
        )?;

        if self.mirror.count_ai_spawned_panes(&target) >= self.max_ai_spawned_panes {
            return Err(format!(
                "PANE_LIMIT_EXCEEDED: Concurrent AI-spawned pane limit reached ({})",
                self.max_ai_spawned_panes
            ));
        }

        let direction = non_empty_arg(params, "direction").unwrap_or_else(|| "horizontal".into());
        if !matches!(direction.as_str(), "horizontal" | "vertical") {
            return Err(format!(
                "INVALID_INPUT: Unsupported direction `{direction}`"
            ));
        }
        let preset_id = non_empty_arg(params, "presetId").unwrap_or_else(|| "shell".into());
        let role = non_empty_arg(params, "role");
        let worktree_branch_req = non_empty_arg(params, "worktreeBranch");

        let project_root = host.resolve_window_project_root(&target).or_else(|| {
            self.mirror
                .build_workspace_snapshot(self.pty_manager.as_ref(), None, Some(&target), false)
                .windows
                .first()
                .and_then(|w| w.project_root.clone())
        });

        let (worktree_root, worktree_branch) = if let Some(branch) = worktree_branch_req {
            let root = project_root.as_deref().ok_or_else(|| {
                "INVALID_INPUT: Worktree creation requires an open local project".to_string()
            })?;
            let env_map = &self.env_service.get_or_probe().env_map;
            let created = git_ops::create_worktree_with_env(
                &GitWorktreeCreateRequest {
                    project_root: root.to_string(),
                    branch_name: branch,
                    base_ref: None,
                },
                Some(env_map),
            )
            .map_err(|e| format!("{:?}: {}", e.code, e.message))?;
            (Some(created.path), Some(created.branch))
        } else {
            (None, None)
        };

        let pane_id = format!("omni-pane-{}", &Uuid::new_v4().simple().to_string()[..8]);
        self.mirror.register_ai_spawned_pane(&target, &pane_id);
        if let Some(ref r) = role {
            self.mirror.set_pane_role(&pane_id, Some(r.clone()));
        }

        host.emit_omni_action(
            &target,
            OmniActionEvent {
                kind: "pane_spawn".to_string(),
                pane_id: Some(pane_id.clone()),
                target_pane_id: non_empty_arg(params, "targetPaneId")
                    .or_else(|| meta.caller_pane_id.clone()),
                preset_id: Some(preset_id.clone()),
                direction: Some(direction.clone()),
                cwd: non_empty_arg(params, "cwd"),
                worktree_root: worktree_root.clone(),
                worktree_branch: worktree_branch.clone(),
                role,
                initial_prompt: non_empty_arg(params, "initialPrompt"),
                ..Default::default()
            },
        )?;

        to_json_value(&OmniPaneSpawnResult {
            window_label: target,
            pane_id,
            direction,
            preset_id,
            worktree_path: worktree_root,
            worktree_branch,
        })
    }
}
