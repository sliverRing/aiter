use std::time::Duration;

use chrono::Utc;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::contracts::{
    OmniActionEvent, OmniDialogueAskResult, OmniDialogueDismissEvent, OmniDialogueKind,
    OmniDialogueOption, OmniDialoguePromptEvent, OmniNotifyEvent, OmniPaneSnapshot,
    OmniReviewPromptEvent, OmniReviewResult, OmniWindowSnapshot, PaneStatus,
};
use crate::services::{git_ops, git_service};

use super::dispatcher::{
    non_empty_arg, opt_bool_default, require_non_empty_arg, to_json_value, OmniDispatcher,
    OmniHostBridge, OmniRequestMeta, HUMAN_ACTIVE_MUTEX_MS,
};

const DEFAULT_DIALOGUE_TIMEOUT_SECS: u64 = 300;
const MIN_DIALOGUE_TIMEOUT_SECS: u64 = 5;
const MAX_DIALOGUE_TIMEOUT_SECS: u64 = 600;

fn parse_dialogue_kind(raw: Option<&str>) -> Result<OmniDialogueKind, String> {
    match raw.unwrap_or("confirm") {
        "confirm" => Ok(OmniDialogueKind::Confirm),
        "choice" => Ok(OmniDialogueKind::Choice),
        "multi" | "multi_choice" => Ok(OmniDialogueKind::Multi),
        "text_input" | "text" => Ok(OmniDialogueKind::TextInput),
        other => Err(format!(
            "INVALID_INPUT: Unsupported dialogue kind `{other}`"
        )),
    }
}

fn parse_dialogue_options(params: &Value) -> Vec<OmniDialogueOption> {
    let Some(items) = params.get("options").and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            if let Some(s) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                return Some(OmniDialogueOption {
                    id: s.to_string(),
                    label: s.to_string(),
                    description: None,
                    destructive: false,
                });
            }
            let obj = item.as_object()?;
            let id = obj
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())?
                .to_string();
            let label = obj
                .get("label")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&id)
                .to_string();
            let description = obj
                .get("description")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let destructive = obj
                .get("destructive")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            Some(OmniDialogueOption {
                id,
                label,
                description,
                destructive,
            })
        })
        .collect()
}

fn parse_timeout_secs(params: &Value) -> u64 {
    params
        .get("timeoutSec")
        .and_then(Value::as_u64)
        .map_or(DEFAULT_DIALOGUE_TIMEOUT_SECS, |s| {
            s.clamp(MIN_DIALOGUE_TIMEOUT_SECS, MAX_DIALOGUE_TIMEOUT_SECS)
        })
}

fn opt_u32_arg(params: &Value, key: &str) -> Option<u32> {
    params
        .get(key)
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok())
}

fn timeout_ms_u32(duration: Duration) -> u32 {
    u32::try_from(duration.as_millis()).unwrap_or(600_000)
}

struct ConfirmDialogueSpec<'a> {
    window_label: &'a str,
    request_id: String,
    rx: &'a std::sync::mpsc::Receiver<OmniDialogueAskResult>,
    pane_id: Option<&'a str>,
    title: &'a str,
    body: &'a str,
    allow_label: &'a str,
    deny_label: &'a str,
    external_id: Option<&'a str>,
}

impl OmniDispatcher {
    fn emit_confirm_dialogue(
        &self,
        host: &dyn OmniHostBridge,
        spec: &ConfirmDialogueSpec<'_>,
    ) -> Result<bool, String> {
        let _wait_guard = self.acquire_blocking_wait()?;
        let cancel_guard = self.register_request_cancel(spec.external_id);
        if cancel_guard
            .flag()
            .load(std::sync::atomic::Ordering::Acquire)
        {
            self.dialogue.finish_ask_timeout(&spec.request_id);
            return Err("CANCELLED: Operation cancelled by user".to_string());
        }
        if let Some(ext) = spec.external_id {
            self.dialogue.bind_external_id(ext, &spec.request_id);
        }
        let prompt = OmniDialoguePromptEvent {
            request_id: spec.request_id.clone(),
            pane_id: spec.pane_id.map(str::to_string),
            window_label: spec.window_label.to_string(),
            title: spec.title.to_string(),
            body: spec.body.to_string(),
            kind: OmniDialogueKind::Confirm,
            options: vec![
                OmniDialogueOption {
                    id: "allow".to_string(),
                    label: spec.allow_label.to_string(),
                    description: None,
                    destructive: false,
                },
                OmniDialogueOption {
                    id: "deny".to_string(),
                    label: spec.deny_label.to_string(),
                    description: None,
                    destructive: true,
                },
            ],
            default_option_id: Some("allow".to_string()),
            allow_free_text: false,
            is_l2_gate: true,
            timeout_ms: timeout_ms_u32(self.l2_timeout),
        };
        if let Err(err) = host.emit_omni_dialogue(spec.window_label, prompt) {
            self.dialogue.finish_ask_timeout(&spec.request_id);
            return Err(err);
        }
        match spec.rx.recv_timeout(self.l2_timeout) {
            Ok(res) if res.approved => Ok(true),
            Ok(res) if res.cancelled => Err("CANCELLED: Operation cancelled by user".to_string()),
            Ok(_) => Ok(false),
            Err(_) => {
                self.dialogue.finish_ask_timeout(&spec.request_id);
                let _ = host.emit_omni_dialogue_dismissed(
                    spec.window_label,
                    OmniDialogueDismissEvent {
                        request_id: spec.request_id.clone(),
                    },
                );
                Err(format!(
                    "L2_TIMEOUT: Confirmation timed out for {}",
                    spec.title
                ))
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn request_l2_confirmation(
        &self,
        host: &dyn OmniHostBridge,
        window_label: &str,
        grant_scope: &str,
        pane_id: Option<&str>,
        title: &str,
        body: &str,
        external_id: Option<&str>,
    ) -> Result<(), String> {
        if self.dialogue.has_session_grant(window_label, grant_scope) {
            return Ok(());
        }
        let request_id = format!("l2-{}", &Uuid::new_v4().simple().to_string()[..12]);
        let rx = self
            .dialogue
            .register_ask_with_scope(&request_id, window_label, Some(grant_scope))
            .map_err(|e| format!("{:?}: {}", e.code, e.message))?;
        let (allow_label, deny_label) = if host.prefer_zh() {
            ("允许", "拒绝")
        } else {
            ("Allow", "Deny")
        };
        let approved = self.emit_confirm_dialogue(
            host,
            &ConfirmDialogueSpec {
                window_label,
                request_id,
                rx: &rx,
                pane_id,
                title,
                body,
                allow_label,
                deny_label,
                external_id,
            },
        )?;
        if approved {
            Ok(())
        } else {
            Err(format!("L2_DENIED: {title} was denied by user"))
        }
    }

    pub(super) fn request_hop_continue_confirmation(
        &self,
        host: &dyn OmniHostBridge,
        window_label: &str,
        pane_id: Option<&str>,
        current_hops: u32,
        external_id: Option<&str>,
    ) -> Result<(), String> {
        let request_id = format!("hop-{}", &Uuid::new_v4().simple().to_string()[..12]);
        let rx = self
            .dialogue
            .register_ask(&request_id, window_label)
            .map_err(|e| format!("{:?}: {}", e.code, e.message))?;
        let zh = host.prefer_zh();
        let title = if zh {
            format!("多 Agent 接力已达 {current_hops} 跳")
        } else {
            format!("Multi-agent handoff reached {current_hops} hops")
        };
        let body = if zh {
            "在无人工输入的情况下，AI 自动唤醒接力已达上限。允许再继续 6 跳还是暂停？"
        } else {
            "Autonomous AI wake handoffs reached the limit without human input. Allow 6 more hops or pause?"
        };
        let (allow_label, deny_label) = if zh {
            ("继续 (+6)", "暂停")
        } else {
            ("Continue (+6)", "Pause")
        };
        let approved = self.emit_confirm_dialogue(
            host,
            &ConfirmDialogueSpec {
                window_label,
                request_id,
                rx: &rx,
                pane_id,
                title: &title,
                body,
                allow_label,
                deny_label,
                external_id,
            },
        )?;
        if approved {
            Ok(())
        } else {
            Err(
                "HOP_LIMIT_EXCEEDED: Multi-agent autonomous wake paused after reaching hop limit"
                    .to_string(),
            )
        }
    }

    pub(super) fn handle_ui_ask(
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
        let pane_id = non_empty_arg(params, "paneId").or_else(|| meta.caller_pane_id.clone());
        self.ensure_same_window(
            host,
            &target,
            meta,
            pane_id.as_deref(),
            "Prompting user dialogue",
        )?;
        let title = require_non_empty_arg(params, "title")?;
        let body = params
            .get("body")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let kind = parse_dialogue_kind(non_empty_arg(params, "kind").as_deref())?;
        let options = parse_dialogue_options(params);
        if matches!(kind, OmniDialogueKind::Choice | OmniDialogueKind::Multi) && options.is_empty()
        {
            return Err(
                "INVALID_INPUT: `options` is required when `kind` is `choice` or `multi`"
                    .to_string(),
            );
        }
        if let Some(context_file) = non_empty_arg(params, "contextFile") {
            let _ = host.emit_omni_action(
                &target,
                OmniActionEvent {
                    kind: "glass_open".to_string(),
                    path: Some(context_file),
                    ..Default::default()
                },
            );
        }
        let _wait_guard = self.acquire_blocking_wait()?;
        let secs = parse_timeout_secs(params);
        let timeout = Duration::from_secs(secs);
        let request_id = format!("ask-{}", &Uuid::new_v4().simple().to_string()[..12]);
        let rx = self
            .dialogue
            .register_ask(&request_id, &target)
            .map_err(|e| format!("{:?}: {}", e.code, e.message))?;
        if let Some(ref ext) = meta.mcp_request_id {
            self.dialogue.bind_external_id(ext, &request_id);
        }

        let prompt = OmniDialoguePromptEvent {
            request_id: request_id.clone(),
            pane_id: non_empty_arg(params, "paneId").or_else(|| meta.caller_pane_id.clone()),
            window_label: target.clone(),
            title,
            body,
            kind,
            options,
            default_option_id: non_empty_arg(params, "defaultOptionId"),
            allow_free_text: opt_bool_default(params, "allowFreeText", true),
            is_l2_gate: false,
            timeout_ms: timeout_ms_u32(timeout),
        };
        if let Err(err) = host.emit_omni_dialogue(&target, prompt) {
            self.dialogue.finish_ask_timeout(&request_id);
            return Err(err);
        }

        let res = if let Ok(reply) = rx.recv_timeout(timeout) {
            reply
        } else {
            self.dialogue.finish_ask_timeout(&request_id);
            let _ = host.emit_omni_dialogue_dismissed(
                &target,
                OmniDialogueDismissEvent {
                    request_id: request_id.clone(),
                },
            );
            OmniDialogueAskResult {
                request_id,
                timed_out: true,
                ..Default::default()
            }
        };
        to_json_value(&res)
    }

    pub(super) fn handle_ui_review(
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
        self.ensure_same_window(host, &target, meta, None, "Opening user review panel")?;
        let spec = self.resolve_review_targets(host, &target, params)?;
        let _wait_guard = self.acquire_blocking_wait()?;
        let summary = non_empty_arg(params, "summary");
        let secs = parse_timeout_secs(params);
        let timeout = Duration::from_secs(secs);
        let request_id = format!("rev-{}", &Uuid::new_v4().simple().to_string()[..12]);
        let rx = self
            .dialogue
            .register_review(&request_id, &target)
            .map_err(|e| format!("{:?}: {}", e.code, e.message))?;
        if let Some(ref ext) = meta.mcp_request_id {
            self.dialogue.bind_external_id(ext, &request_id);
        }

        let prompt = OmniReviewPromptEvent {
            request_id: request_id.clone(),
            window_label: target.clone(),
            path: spec.primary_path,
            paths: spec.paths,
            scope_label: spec.scope_label,
            worktree_root: spec.worktree_root,
            base_ref: spec.base_ref,
            summary,
            diff_mode: spec.diff_mode,
            timeout_ms: timeout_ms_u32(timeout),
        };
        if let Err(err) = host.emit_omni_review(&target, prompt) {
            self.dialogue.finish_review_timeout(&request_id);
            return Err(err);
        }

        let res = if let Ok(reply) = rx.recv_timeout(timeout) {
            reply
        } else {
            self.dialogue.finish_review_timeout(&request_id);
            let _ = host.emit_omni_dialogue_dismissed(
                &target,
                OmniDialogueDismissEvent {
                    request_id: request_id.clone(),
                },
            );
            OmniReviewResult {
                request_id,
                timed_out: true,
                ..Default::default()
            }
        };
        to_json_value(&res)
    }

    pub(super) fn handle_ui_notify(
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
        let pane_id = non_empty_arg(params, "paneId").or_else(|| meta.caller_pane_id.clone());
        self.ensure_same_window(
            host,
            &target,
            meta,
            pane_id.as_deref(),
            "Sending notification",
        )?;
        let title = require_non_empty_arg(params, "title")?;
        let body = params
            .get("body")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let level = non_empty_arg(params, "level").unwrap_or_else(|| "info".to_string());
        if !matches!(
            level.as_str(),
            "info" | "success" | "warning" | "error" | "progress"
        ) {
            return Err(format!("INVALID_INPUT: Unsupported notify level `{level}`"));
        }
        let step_current = opt_u32_arg(params, "stepCurrent");
        let step_total = opt_u32_arg(params, "stepTotal");
        let os_notify = opt_bool_default(params, "osNotify", false);
        let event = OmniNotifyEvent {
            window_label: target.clone(),
            pane_id: non_empty_arg(params, "paneId").or_else(|| meta.caller_pane_id.clone()),
            title,
            body,
            level: level.clone(),
            os_notify,
            step_current,
            step_total,
        };
        host.emit_omni_notify(&target, event)?;
        Ok(json!({
            "windowLabel": target,
            "notified": true,
            "level": level,
            "osNotify": os_notify,
            "stepCurrent": step_current,
            "stepTotal": step_total,
        }))
    }

    pub(super) fn handle_window_control(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let action = require_non_empty_arg(params, "action")?;
        match action.as_str() {
            "focus" => {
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
                    "focus window",
                )?;
                host.focus_window(&target)?;
                Ok(json!({ "windowLabel": target, "action": "focus" }))
            }
            "sidebar" => {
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
                    "Switching sidebar",
                )?;
                let tab = require_non_empty_arg(params, "sidebarTab")?;
                let normalized = match tab.as_str() {
                    "tree" => "tree",
                    "git" | "changes" => "changes",
                    "search" => "search",
                    "db" | "database" => "database",
                    _ => return Err(format!("INVALID_INPUT: Unsupported sidebarTab `{tab}`")),
                };
                host.emit_omni_action(
                    &target,
                    OmniActionEvent {
                        kind: "window_sidebar".to_string(),
                        sidebar_tab: Some(normalized.to_string()),
                        ..Default::default()
                    },
                )?;
                Ok(json!({ "windowLabel": target, "action": "sidebar", "sidebarTab": normalized }))
            }
            "open" => {
                let target = self.resolve_target_window(
                    host,
                    non_empty_arg(params, "windowLabel").as_deref(),
                    meta,
                )?;
                let (title, body) = if host.prefer_zh() {
                    (
                        "打开新的工作区窗口",
                        "Agent 请求打开一个新的工作区窗口，是否允许？",
                    )
                } else {
                    (
                        "Open new workspace window",
                        "Agent requested permission to open a new workspace window.",
                    )
                };
                self.request_l2_confirmation(
                    host,
                    &target,
                    "l2:window_open",
                    meta.caller_pane_id.as_deref(),
                    title,
                    body,
                    meta.mcp_request_id.as_deref(),
                )?;
                host.emit_omni_action(
                    &target,
                    OmniActionEvent {
                        kind: "window_open".to_string(),
                        path: non_empty_arg(params, "path")
                            .or_else(|| non_empty_arg(params, "cwd")),
                        ..Default::default()
                    },
                )?;
                Ok(json!({ "windowLabel": target, "action": "open" }))
            }
            _ => Err(format!(
                "INVALID_INPUT: Unsupported window action `{action}`"
            )),
        }
    }

    pub(super) fn handle_glass_control(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let action = require_non_empty_arg(params, "action")?;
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
            "Controlling Glass",
        )?;

        let mut event = OmniActionEvent {
            kind: format!("glass_{action}"),
            title: non_empty_arg(params, "title"),
            start_line: opt_u32_arg(params, "startLine"),
            end_line: opt_u32_arg(params, "endLine"),
            base_ref: non_empty_arg(params, "baseRef"),
            ..Default::default()
        };

        match action.as_str() {
            "open" | "diff" => {
                event.path = Some(require_non_empty_arg(params, "path")?);
            }
            "preview" => {
                let md = params
                    .get("markdown")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| {
                        "INVALID_INPUT: `markdown` is required for `glass preview`".to_string()
                    })?;
                event.markdown = Some(md.to_string());
            }
            "mode" => {
                let pres = require_non_empty_arg(params, "presentation")?;
                if !matches!(pres.as_str(), "overlay" | "pinned" | "expanded" | "close") {
                    return Err(format!("INVALID_INPUT: Unsupported presentation `{pres}`"));
                }
                event.presentation = Some(pres);
            }
            _ => {
                return Err(format!(
                    "INVALID_INPUT: Unsupported glass action `{action}`"
                ))
            }
        }

        host.emit_omni_action(&target, event)?;
        Ok(json!({ "windowLabel": target, "action": action }))
    }

    fn maybe_remove_pane_worktree(
        &self,
        host: &dyn OmniHostBridge,
        win: &OmniWindowSnapshot,
        pane: &OmniPaneSnapshot,
        pane_id: &str,
        external_id: Option<&str>,
    ) -> Result<bool, String> {
        let Some(wt_root) = pane
            .worktree_root
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            return Ok(false);
        };
        let project_root = host
            .resolve_window_project_root(&win.window_label)
            .or_else(|| win.project_root.clone())
            .ok_or_else(|| {
                "INVALID_INPUT: Removing a worktree requires an open local project".to_string()
            })?;
        let env_map = &self.env_service.get_or_probe().env_map;
        let is_dirty = git_service::get_status_with_env(wt_root, Some(env_map))
            .is_ok_and(|s| !s.entries.is_empty());
        if is_dirty {
            let (title, body) = if host.prefer_zh() {
                (
                    "移除有未提交更改的 Worktree",
                    "该 Worktree 仍有未提交的修改，是否允许 Agent 强制移除？",
                )
            } else {
                (
                    "Remove dirty worktree",
                    "Worktree has uncommitted changes. Allow agent to force-remove it?",
                )
            };
            self.request_l2_confirmation(
                host,
                &win.window_label,
                &format!("l2:remove_dirty_worktree:{}", win.window_label),
                Some(pane_id),
                title,
                body,
                external_id,
            )?;
        }
        git_ops::remove_worktree_with_env(&project_root, wt_root, is_dirty, Some(env_map))
            .map_err(|e| format!("{:?}: {}", e.code, e.message))?;
        Ok(true)
    }

    pub(super) fn handle_pane_close(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let pane_id = require_non_empty_arg(params, "paneId")?;
        let remove_worktree = opt_bool_default(params, "removeWorktree", false);
        let (win, pane) = self
            .find_pane_snapshot(&pane_id)
            .ok_or_else(|| format!("PANE_NOT_FOUND: Pane `{pane_id}` does not exist"))?;
        if pane.is_prod_locked {
            return Err("PROD_LOCKED: Production pane cannot be closed by AI".to_string());
        }
        self.ensure_same_window(
            host,
            &win.window_label,
            meta,
            Some(&pane_id),
            "Closing pane",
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
        if pane.status == PaneStatus::Running {
            let (title, body) = if host.prefer_zh() {
                (
                    "关闭运行中的终端面板",
                    "目标面板中仍有进程正在运行，是否允许 Agent 关闭？",
                )
            } else {
                (
                    "Close active running pane",
                    "Target pane still has a running process. Allow agent to close it?",
                )
            };
            self.request_l2_confirmation(
                host,
                &win.window_label,
                &format!("l2:close_running_pane:{}", win.window_label),
                Some(&pane_id),
                title,
                body,
                meta.mcp_request_id.as_deref(),
            )?;
        }
        let worktree_removed = if remove_worktree {
            self.maybe_remove_pane_worktree(
                host,
                &win,
                &pane,
                &pane_id,
                meta.mcp_request_id.as_deref(),
            )?
        } else {
            false
        };
        self.mirror
            .unregister_ai_spawned_pane(&win.window_label, &pane_id);
        self.mirror.set_pane_role(&pane_id, None);
        self.bus.remove_pane(&pane_id);
        host.emit_omni_action(
            &win.window_label,
            OmniActionEvent {
                kind: "pane_close".to_string(),
                pane_id: Some(pane_id.clone()),
                ..Default::default()
            },
        )?;
        Ok(json!({
            "windowLabel": win.window_label,
            "paneId": pane_id,
            "closed": true,
            "worktreeRemoved": worktree_removed,
        }))
    }
}
