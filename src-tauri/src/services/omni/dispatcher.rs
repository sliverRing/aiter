use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use chrono::Utc;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::contracts::{
    OmniActionEvent, OmniContextInspectResult, OmniDialoguePromptEvent, OmniNotifyEvent,
    OmniPaneSnapshot, OmniReviewPromptEvent, OmniWindowSnapshot, PaneStatus,
};
use crate::services::env_probe::EnvService;
use crate::services::git_service;
use crate::services::omni::{OmniAgentBus, OmniDialogueBroker, WorkspaceMirrorRegistry};
use crate::services::pty_service::PtyManager;
use crate::services::ssh_service::SshHostService;

pub(super) const HUMAN_ACTIVE_MUTEX_MS: i64 = 8_000;
const DEFAULT_TAIL_LINES: usize = 120;
const MAX_TAIL_LINES: usize = 500;
pub(super) const DEFAULT_WAIT_SECS: u64 = 30;
pub(super) const MAX_WAIT_SECS: u64 = 120;
pub(super) const WAIT_POLL_INTERVAL: Duration = Duration::from_millis(50);
const DEFAULT_L2_CONFIRM_TIMEOUT: Duration = Duration::from_secs(120);
const DEFAULT_SPAWN_READY_TIMEOUT: Duration = Duration::from_millis(2_000);
pub(super) const DEFAULT_DEFERRED_WAKE_TIMEOUT: Duration = Duration::from_secs(15);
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
    fn prefer_zh(&self) -> bool {
        false
    }
}

fn l2_op_label(op: &str, zh: bool) -> &str {
    if !zh {
        return op;
    }
    match op {
        "open workspace window" => "打开工作区窗口",
        "focus window" => "切换窗口焦点",
        "control tab" | "tab control" | "Controlling tabs" => "控制标签页",
        "control glass" | "glass control" => "控制 Glass 面板",
        "spawn pane" => "新建终端面板",
        "close pane" => "关闭终端面板",
        "send pane input" | "send input" => "向终端发送输入",
        "read pane" => "读取终端输出",
        "wait pane" => "等待终端状态",
        "inspect context" => "读取项目上下文",
        _ => op,
    }
}

#[derive(Debug, Clone, Default)]
pub struct OmniRequestMeta {
    pub caller_window: Option<String>,
    pub caller_pane_id: Option<String>,
    pub caller_cwd: Option<String>,
    pub caller_pids: Vec<u32>,
    pub mcp_request_id: Option<String>,
}

const CANCEL_RECENT_TTL: Duration = Duration::from_secs(10);
const CANCEL_RECENT_CAP: usize = 64;

#[derive(Default)]
struct CancelRegistry {
    active: HashMap<String, Arc<AtomicBool>>,
    recently_cancelled: VecDeque<(String, Instant)>,
}

impl CancelRegistry {
    fn prune_recent(&mut self, now: Instant) {
        while self
            .recently_cancelled
            .front()
            .is_some_and(|(_, ts)| now.saturating_duration_since(*ts) > CANCEL_RECENT_TTL)
        {
            self.recently_cancelled.pop_front();
        }
        while self.recently_cancelled.len() > CANCEL_RECENT_CAP {
            self.recently_cancelled.pop_front();
        }
    }
}

pub(super) struct RequestCancelGuard {
    registry: Arc<Mutex<CancelRegistry>>,
    ext_id: Option<String>,
    flag: Arc<AtomicBool>,
}

impl RequestCancelGuard {
    pub(super) fn flag(&self) -> &AtomicBool {
        &self.flag
    }
}

impl Drop for RequestCancelGuard {
    fn drop(&mut self) {
        if let Some(ref ext) = self.ext_id {
            if let Ok(mut guard) = self.registry.lock() {
                guard.active.remove(ext);
            }
        }
    }
}

pub struct OmniDispatcher {
    pub(super) mirror: Arc<WorkspaceMirrorRegistry>,
    pub(super) pty_manager: Arc<dyn PtyManager>,
    pub(super) ssh_service: Arc<SshHostService>,
    pub(super) env_service: EnvService,
    pub(super) stop: Arc<AtomicBool>,
    pub(super) dialogue: Arc<OmniDialogueBroker>,
    pub(super) bus: Arc<OmniAgentBus>,
    active_cancels: Arc<Mutex<CancelRegistry>>,
    pub(super) l2_timeout: Duration,
    pub(super) spawn_ready_timeout: Duration,
    pub(super) deferred_wake_timeout: Duration,
    pub(super) max_ai_spawned_panes: usize,
    pub(super) submit_delay: Duration,
}

const DEFAULT_PASTE_SUBMIT_DELAY: Duration = Duration::from_millis(200);

pub(super) fn compute_paste_submit_delay(
    base: Duration,
    payload_len: usize,
    bracketed: bool,
) -> Duration {
    if base.is_zero() {
        return Duration::ZERO;
    }
    if !bracketed {
        return base.min(Duration::from_millis(40));
    }
    let extra_ms = u64::try_from(payload_len / 256)
        .unwrap_or(u64::MAX)
        .saturating_mul(15)
        .min(200);
    base.saturating_add(Duration::from_millis(extra_ms))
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
            bus: Arc::new(OmniAgentBus::new()),
            active_cancels: Arc::new(Mutex::new(CancelRegistry::default())),
            l2_timeout: DEFAULT_L2_CONFIRM_TIMEOUT,
            spawn_ready_timeout: DEFAULT_SPAWN_READY_TIMEOUT,
            deferred_wake_timeout: DEFAULT_DEFERRED_WAKE_TIMEOUT,
            max_ai_spawned_panes: DEFAULT_MAX_AI_SPAWNED_PANES,
            submit_delay: DEFAULT_PASTE_SUBMIT_DELAY,
        }
    }

    #[must_use]
    pub fn with_dialogue(mut self, dialogue: Arc<OmniDialogueBroker>) -> Self {
        self.dialogue = dialogue;
        self
    }

    #[must_use]
    pub fn with_agent_bus(mut self, bus: Arc<OmniAgentBus>) -> Self {
        self.bus = bus;
        self
    }

    #[must_use]
    pub fn with_l2_timeout(mut self, timeout: Duration) -> Self {
        self.l2_timeout = timeout;
        self
    }

    #[must_use]
    pub fn with_spawn_ready_timeout(mut self, timeout: Duration) -> Self {
        self.spawn_ready_timeout = timeout;
        self
    }

    #[must_use]
    pub fn with_deferred_wake_timeout(mut self, timeout: Duration) -> Self {
        self.deferred_wake_timeout = timeout;
        self
    }

    #[must_use]
    pub fn with_max_ai_spawned_panes(mut self, max: usize) -> Self {
        self.max_ai_spawned_panes = max;
        self
    }

    #[must_use]
    pub fn with_submit_delay(mut self, delay: Duration) -> Self {
        self.submit_delay = delay;
        self
    }

    #[must_use]
    pub fn paste_submit_delay(&self, payload_len: usize, bracketed: bool) -> Duration {
        compute_paste_submit_delay(self.submit_delay, payload_len, bracketed)
    }

    pub fn dispatch(
        &self,
        host: &dyn OmniHostBridge,
        action: &str,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        match action {
            "omni_whoami" => self.handle_whoami(params, meta),
            "omni_workspace_snapshot" => self.handle_workspace_snapshot(params),
            "omni_pane_read" => self.handle_pane_read(params),
            "omni_context_inspect" => self.handle_context_inspect(host, params, meta),
            "omni_pane_send" => self.handle_pane_send(host, params, meta),
            "omni_pane_wait" => self.handle_pane_wait(params, meta),
            "omni_window_control" => self.handle_window_control(host, params, meta),
            "omni_tab_control" => self.handle_tab_control(host, params, meta),
            "omni_pane_spawn" => self.handle_pane_spawn(host, params, meta),
            "omni_pane_close" => self.handle_pane_close(host, params, meta),
            "omni_glass_control" => self.handle_glass_control(host, params, meta),
            "omni_ui_ask" => self.handle_ui_ask(host, params, meta),
            "omni_ui_review" => self.handle_ui_review(host, params, meta),
            "omni_ui_notify" => self.handle_ui_notify(host, params, meta),
            "omni_agent_register" => self.handle_agent_register(host, params, meta),
            "omni_agent_send" => self.handle_agent_send(host, params, meta),
            "omni_agent_inbox" => self.handle_agent_inbox(host, params, meta),
            "omni_board_task" => self.handle_board_task(host, params, meta),
            "omni_file_lease" => self.handle_file_lease(host, params, meta),
            "omni_cancel_request" => {
                let ext = require_non_empty_arg(params, "externalRequestId")?;
                let dlg_cancelled = self.dialogue.cancel_by_external_id(&ext);
                let req_cancelled = self.cancel_active_request(&ext);
                Ok(json!({ "cancelled": dlg_cancelled || req_cancelled }))
            }
            other => Err(format!("INVALID_INPUT: Unsupported Omni action `{other}`")),
        }
    }

    pub(super) fn register_request_cancel(&self, external_id: Option<&str>) -> RequestCancelGuard {
        let Some(ext) = external_id.map(str::trim).filter(|s| !s.is_empty()) else {
            return RequestCancelGuard {
                registry: Arc::clone(&self.active_cancels),
                ext_id: None,
                flag: Arc::new(AtomicBool::new(false)),
            };
        };
        let now = Instant::now();
        let flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut guard) = self.active_cancels.lock() {
            guard.prune_recent(now);
            if guard.recently_cancelled.iter().any(|(id, _)| id == ext) {
                flag.store(true, Ordering::Release);
            } else {
                guard.active.insert(ext.to_string(), Arc::clone(&flag));
            }
        }
        RequestCancelGuard {
            registry: Arc::clone(&self.active_cancels),
            ext_id: Some(ext.to_string()),
            flag,
        }
    }

    fn cancel_active_request(&self, external_id: &str) -> bool {
        let hit = if let Ok(mut guard) = self.active_cancels.lock() {
            let now = Instant::now();
            guard.prune_recent(now);
            guard
                .recently_cancelled
                .push_back((external_id.to_string(), now));
            guard.prune_recent(now);
            if let Some(flag) = guard.active.get(external_id) {
                flag.store(true, Ordering::Release);
                true
            } else {
                false
            }
        } else {
            false
        };
        self.bus.notify_waiters();
        hit
    }

    pub(super) fn resolve_caller_window(&self, meta: &OmniRequestMeta) -> Option<String> {
        if let Some(ref win) = meta.caller_window {
            let trimmed = win.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
        self.mirror
            .resolve_whoami_with_pids(
                self.pty_manager.as_ref(),
                meta.caller_window.as_deref(),
                meta.caller_pane_id.as_deref(),
                meta.caller_cwd.as_deref(),
                &meta.caller_pids,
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
        let zh = host.prefer_zh();
        let op_label = l2_op_label(op, zh);
        match self.resolve_caller_window(meta) {
            Some(caller_win) if caller_win == target_window => Ok(()),
            Some(caller_win) => {
                let scope = format!("l2:cross_window:{caller_win}->{target_window}");
                let (title, body) = if zh {
                    (
                        format!("跨窗口操作：{op_label}"),
                        format!(
                            "来自 `{caller_win}` 的 Agent 请求在 `{target_window}` 中执行「{op_label}」，是否允许？"
                        ),
                    )
                } else {
                    (
                        format!("Cross-window: {op}"),
                        format!(
                            "Agent in `{caller_win}` requests permission to perform `{op}` in `{target_window}`."
                        ),
                    )
                };
                self.request_l2_confirmation(host, target_window, &scope, pane_id, &title, &body)
            }
            None => {
                let scope = format!("l2:external_window:{target_window}");
                let (title, body) = if zh {
                    (
                        format!("外部调用：{op_label}"),
                        format!(
                            "外部或未识别来源请求在 `{target_window}` 中执行「{op_label}」，是否允许？"
                        ),
                    )
                } else {
                    (
                        format!("External caller: {op}"),
                        format!(
                            "External or unidentified caller requests permission to perform `{op}` in `{target_window}`."
                        ),
                    )
                };
                self.request_l2_confirmation(host, target_window, &scope, pane_id, &title, &body)
            }
        }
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

    fn handle_whoami(&self, params: &Value, meta: &OmniRequestMeta) -> Result<Value, String> {
        let strict = opt_bool_default(params, "strictCallerMatch", false);
        let fallback_cwd = (!strict).then_some(meta.caller_cwd.as_deref()).flatten();
        let mut resp = self
            .mirror
            .resolve_whoami_with_pids(
                self.pty_manager.as_ref(),
                meta.caller_window.as_deref(),
                meta.caller_pane_id.as_deref(),
                fallback_cwd,
                &meta.caller_pids,
            )
            .ok_or_else(|| {
                "PANE_NOT_FOUND: Could not map caller to any active Aiter pane".to_string()
            })?;
        resp.held_leases = self.bus.list_pane_lease_globs(&resp.pane_id);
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

    fn handle_tab_control(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let action = require_non_empty_arg(params, "action")?;
        if !matches!(
            action.as_str(),
            "create" | "switch" | "rename" | "close" | "zoom"
        ) {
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
        let closed_tab_panes = if action == "close" {
            self.validate_tab_close_panes(host, &target, tab_id.as_deref(), meta)?
        } else {
            Vec::new()
        };

        let effective_tab_id = if action == "create" {
            Some(tab_id.clone().unwrap_or_else(|| {
                format!("omni-tab-{}", &Uuid::new_v4().simple().to_string()[..8])
            }))
        } else {
            tab_id
        };
        let created_pane_id = if action == "create" {
            let pid = format!("omni-pane-{}", &Uuid::new_v4().simple().to_string()[..8]);
            if !self
                .mirror
                .try_reserve_ai_spawned_pane(&target, &pid, self.max_ai_spawned_panes)
            {
                return Err(format!(
                    "PANE_LIMIT_EXCEEDED: Concurrent AI-spawned pane limit reached ({})",
                    self.max_ai_spawned_panes
                ));
            }
            Some(pid)
        } else if action == "zoom" {
            non_empty_arg(params, "paneId").or_else(|| meta.caller_pane_id.clone())
        } else {
            None
        };

        let require_pty = preset_id.is_some();
        if let Err(err) = host.emit_omni_action(
            &target,
            OmniActionEvent {
                kind: format!("tab_{action}"),
                tab_id: effective_tab_id.clone(),
                pane_id: created_pane_id.clone(),
                title,
                preset_id,
                ..Default::default()
            },
        ) {
            if action == "create" {
                if let Some(ref pid) = created_pane_id {
                    self.mirror.unregister_ai_spawned_pane(&target, pid);
                }
            }
            return Err(err);
        }
        for pid in &closed_tab_panes {
            self.mirror.unregister_ai_spawned_pane(&target, pid);
            self.mirror.set_pane_role(pid, None);
            self.bus.remove_pane(pid);
        }
        let (ready, pty_id) = match created_pane_id.as_deref() {
            Some(pid) if action == "create" && opt_bool_default(params, "waitReady", true) => {
                self.wait_for_pane_ready(pid, require_pty, self.spawn_ready_timeout)
            }
            _ => (false, None),
        };
        Ok(json!({
            "windowLabel": target,
            "action": action,
            "tabId": effective_tab_id,
            "paneId": created_pane_id,
            "ptyId": pty_id,
            "ready": ready,
        }))
    }

    fn validate_tab_close_panes(
        &self,
        host: &dyn OmniHostBridge,
        target: &str,
        tab_id: Option<&str>,
        meta: &OmniRequestMeta,
    ) -> Result<Vec<String>, String> {
        let snap = self.mirror.build_workspace_snapshot(
            self.pty_manager.as_ref(),
            Some(self.ssh_service.as_ref()),
            Some(target),
            false,
        );
        let Some(win) = snap.windows.first() else {
            return Ok(Vec::new());
        };
        let Some(target_tab) = tab_id.or(win.active_tab_id.as_deref()) else {
            return Ok(Vec::new());
        };
        let tab_panes: Vec<&OmniPaneSnapshot> = win
            .panes
            .iter()
            .filter(|p| p.tab_id == target_tab)
            .collect();
        if tab_panes.iter().any(|p| p.is_prod_locked) {
            return Err("PROD_LOCKED: Production pane in tab cannot be closed by AI".to_string());
        }
        let now_ms = Utc::now().timestamp_millis();
        if tab_panes.iter().any(|p| {
            self.mirror
                .is_human_active_in_pane(&p.pane_id, now_ms, HUMAN_ACTIVE_MUTEX_MS)
        }) {
            return Err(
                "HUMAN_ACTIVE_IN_PANE: Human recently typed in or locked a pane in this tab"
                    .to_string(),
            );
        }
        if tab_panes.iter().any(|p| p.status == PaneStatus::Running) {
            let (title, body) = if host.prefer_zh() {
                (
                    "关闭运行中的标签页",
                    "目标标签页中仍有进程正在运行，是否允许 Agent 关闭？",
                )
            } else {
                (
                    "Close active running tab",
                    "Target tab still has a running process. Allow agent to close it?",
                )
            };
            self.request_l2_confirmation(
                host,
                target,
                &format!("l2:close_running_tab:{target}"),
                meta.caller_pane_id.as_deref(),
                title,
                body,
            )?;
        }
        Ok(tab_panes.into_iter().map(|p| p.pane_id.clone()).collect())
    }
}
