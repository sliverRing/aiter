use std::time::Duration;

use serde_json::{json, Value};
use uuid::Uuid;

use crate::contracts::{
    OmniActionEvent, OmniDialogueAskResult, OmniDialogueKind, OmniDialogueOption,
    OmniDialoguePromptEvent, OmniNotifyEvent, OmniReviewPromptEvent, OmniReviewResult, PaneStatus,
};

use super::dispatcher::{
    non_empty_arg, opt_bool_default, require_non_empty_arg, to_json_value, OmniDispatcher,
    OmniHostBridge, OmniRequestMeta,
};

const DEFAULT_DIALOGUE_TIMEOUT_SECS: u64 = 300;
const MIN_DIALOGUE_TIMEOUT_SECS: u64 = 5;
const MAX_DIALOGUE_TIMEOUT_SECS: u64 = 600;

fn parse_dialogue_kind(raw: Option<&str>) -> Result<OmniDialogueKind, String> {
    match raw.unwrap_or("confirm") {
        "confirm" => Ok(OmniDialogueKind::Confirm),
        "choice" => Ok(OmniDialogueKind::Choice),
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

impl OmniDispatcher {
    pub(super) fn request_l2_confirmation(
        &self,
        host: &dyn OmniHostBridge,
        window_label: &str,
        grant_scope: &str,
        pane_id: Option<&str>,
        title: &str,
        body: &str,
    ) -> Result<(), String> {
        if self.dialogue.has_session_grant(window_label, grant_scope) {
            return Ok(());
        }
        let request_id = format!("l2-{}", &Uuid::new_v4().simple().to_string()[..12]);
        let rx = self
            .dialogue
            .register_ask_with_scope(&request_id, window_label, Some(grant_scope))
            .map_err(|e| format!("{:?}: {}", e.code, e.message))?;
        let prompt = OmniDialoguePromptEvent {
            request_id: request_id.clone(),
            pane_id: pane_id.map(str::to_string),
            window_label: window_label.to_string(),
            title: title.to_string(),
            body: body.to_string(),
            kind: OmniDialogueKind::Confirm,
            options: vec![
                OmniDialogueOption {
                    id: "allow".to_string(),
                    label: "Allow".to_string(),
                    description: None,
                    destructive: false,
                },
                OmniDialogueOption {
                    id: "deny".to_string(),
                    label: "Deny".to_string(),
                    description: None,
                    destructive: true,
                },
            ],
            default_option_id: Some("allow".to_string()),
            allow_free_text: false,
            is_l2_gate: true,
            timeout_ms: timeout_ms_u32(self.l2_timeout),
        };
        if let Err(err) = host.emit_omni_dialogue(window_label, prompt) {
            self.dialogue.finish_ask_timeout(&request_id);
            return Err(err);
        }
        match rx.recv_timeout(self.l2_timeout) {
            Ok(res) if res.approved => Ok(()),
            Ok(res) if res.cancelled => Err("CANCELLED: Operation cancelled by user".to_string()),
            Ok(_) => Err(format!("L2_DENIED: {title} was denied by user")),
            Err(_) => {
                self.dialogue.finish_ask_timeout(&request_id);
                Err(format!("L2_TIMEOUT: Confirmation timed out for {title}"))
            }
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
        let title = require_non_empty_arg(params, "title")?;
        let body = params
            .get("body")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let kind = parse_dialogue_kind(non_empty_arg(params, "kind").as_deref())?;
        let options = parse_dialogue_options(params);
        if kind == OmniDialogueKind::Choice && options.is_empty() {
            return Err("INVALID_INPUT: `options` is required when `kind` is `choice`".to_string());
        }
        let secs = parse_timeout_secs(params);
        let timeout = Duration::from_secs(secs);
        let request_id = format!("ask-{}", &Uuid::new_v4().simple().to_string()[..12]);
        let rx = self
            .dialogue
            .register_ask(&request_id, &target)
            .map_err(|e| format!("{:?}: {}", e.code, e.message))?;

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
        let path = require_non_empty_arg(params, "path")?;
        let base_ref = non_empty_arg(params, "baseRef");
        let summary = non_empty_arg(params, "summary");
        let diff_mode = opt_bool_default(params, "diffMode", base_ref.is_some());
        let secs = parse_timeout_secs(params);
        let timeout = Duration::from_secs(secs);
        let request_id = format!("rev-{}", &Uuid::new_v4().simple().to_string()[..12]);
        let rx = self
            .dialogue
            .register_review(&request_id, &target)
            .map_err(|e| format!("{:?}: {}", e.code, e.message))?;

        let prompt = OmniReviewPromptEvent {
            request_id: request_id.clone(),
            window_label: target.clone(),
            path,
            base_ref,
            summary,
            diff_mode,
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
        let title = require_non_empty_arg(params, "title")?;
        let body = params
            .get("body")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let level = non_empty_arg(params, "level").unwrap_or_else(|| "info".to_string());
        if !matches!(level.as_str(), "info" | "success" | "warning" | "error") {
            return Err(format!("INVALID_INPUT: Unsupported notify level `{level}`"));
        }
        let os_notify = opt_bool_default(params, "osNotify", false);
        let event = OmniNotifyEvent {
            window_label: target.clone(),
            pane_id: non_empty_arg(params, "paneId").or_else(|| meta.caller_pane_id.clone()),
            title,
            body,
            level: level.clone(),
            os_notify,
        };
        host.emit_omni_notify(&target, event)?;
        Ok(json!({
            "windowLabel": target,
            "notified": true,
            "level": level,
            "osNotify": os_notify,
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
                self.request_l2_confirmation(
                    host,
                    &target,
                    "l2:window_open",
                    meta.caller_pane_id.as_deref(),
                    "Open new workspace window",
                    "Agent requested permission to open a new workspace window.",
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

    pub(super) fn handle_pane_close(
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
            return Err("PROD_LOCKED: Production pane cannot be closed by AI".to_string());
        }
        self.ensure_same_window(
            host,
            &win.window_label,
            meta,
            Some(&pane_id),
            "Closing pane",
        )?;
        if pane.status == PaneStatus::Running {
            self.request_l2_confirmation(
                host,
                &win.window_label,
                &format!("l2:close_running_pane:{}", win.window_label),
                Some(&pane_id),
                "Close active running pane",
                "Target pane still has a running process. Allow agent to close it?",
            )?;
        }
        self.mirror
            .unregister_ai_spawned_pane(&win.window_label, &pane_id);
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
        }))
    }
}
