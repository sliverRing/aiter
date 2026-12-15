use std::collections::BTreeSet;
use std::sync::atomic::Ordering;
use std::time::Duration;

use chrono::Utc;
use serde_json::Value;
use uuid::Uuid;

use crate::contracts::{
    OmniActionEvent, OmniAgentMessage, OmniAgentMessageKind, OmniAgentSendResult,
    OmniBoardTaskResult, OmniBoardTaskStatus, OmniPaneMode, OmniPaneSnapshot, OmniWhoamiResponse,
};
use crate::services::omni::agent_bus::DEFAULT_LEASE_TTL_SECS;

use super::dispatcher::{
    non_empty_arg, opt_bool_default, require_non_empty_arg, to_json_value, OmniDispatcher,
    OmniHostBridge, OmniRequestMeta, MAX_WAIT_SECS,
};
use super::dispatcher_bus_wake::format_wake_payload;

const MAX_ROLE_CHARS: usize = 32;

pub(super) fn validate_agent_role(raw: &str) -> Result<String, String> {
    let role = raw.trim();
    if role.is_empty() {
        return Err("INVALID_INPUT: `role` must not be empty".to_string());
    }
    if role.chars().count() > MAX_ROLE_CHARS {
        return Err(format!(
            "INVALID_INPUT: `role` must be at most {MAX_ROLE_CHARS} characters"
        ));
    }
    if !role
        .chars()
        .all(|c| !c.is_control() && (c.is_alphanumeric() || matches!(c, '.' | '_' | '-' | ' ')))
    {
        return Err(
            "INVALID_INPUT: `role` may only contain letters, numbers, spaces, `.`, `_`, or `-`"
                .to_string(),
        );
    }
    Ok(role.to_string())
}

fn parse_string_array(params: &Value, key: &str) -> Vec<String> {
    params
        .get(key)
        .and_then(Value::as_array)
        .map_or_default(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect()
        })
}

fn parse_message_kind(raw: Option<&str>) -> Result<(OmniAgentMessageKind, &'static str), String> {
    match raw.unwrap_or("info") {
        "task" => Ok((OmniAgentMessageKind::Task, "task")),
        "handoff" => Ok((OmniAgentMessageKind::Handoff, "handoff")),
        "review_req" | "review" => Ok((OmniAgentMessageKind::ReviewReq, "review_req")),
        "reply" => Ok((OmniAgentMessageKind::Reply, "reply")),
        "info" => Ok((OmniAgentMessageKind::Info, "info")),
        other => Err(format!("INVALID_INPUT: Unsupported message kind `{other}`")),
    }
}

fn parse_board_status(raw: Option<&str>) -> Result<Option<OmniBoardTaskStatus>, String> {
    match raw {
        None => Ok(None),
        Some("todo") => Ok(Some(OmniBoardTaskStatus::Todo)),
        Some("claimed") => Ok(Some(OmniBoardTaskStatus::Claimed)),
        Some("review") => Ok(Some(OmniBoardTaskStatus::Review)),
        Some("done") => Ok(Some(OmniBoardTaskStatus::Done)),
        Some("cancelled") => Ok(Some(OmniBoardTaskStatus::Cancelled)),
        Some(other) => Err(format!("INVALID_INPUT: Unsupported task status `{other}`")),
    }
}

struct SendEnvelope<'a> {
    sender_pane: &'a str,
    sender_role: Option<&'a str>,
    kind: OmniAgentMessageKind,
    body: &'a str,
    paths: &'a [String],
    in_reply_to: Option<&'a str>,
    sent_ms: i64,
}

impl OmniDispatcher {
    fn resolve_caller_pane(&self, meta: &OmniRequestMeta) -> Result<OmniWhoamiResponse, String> {
        if meta.is_external_token {
            return Err(
                "INVALID_INPUT: External token caller must specify an explicit `paneId`"
                    .to_string(),
            );
        }
        self.mirror
            .resolve_whoami_with_pids(
                self.pty_manager.as_ref(),
                meta.caller_window.as_deref(),
                meta.caller_pane_id.as_deref(),
                meta.caller_cwd.as_deref(),
                &meta.caller_pids,
            )
            .ok_or_else(|| {
                "PANE_NOT_FOUND: Could not map caller to any active Aiter pane".to_string()
            })
    }

    fn resolve_target_pane_identity(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
        op: &str,
    ) -> Result<(String, String), String> {
        if let Some(explicit_pane) = non_empty_arg(params, "paneId") {
            let (win, _) = self
                .find_pane_snapshot(&explicit_pane)
                .ok_or_else(|| format!("PANE_NOT_FOUND: Pane `{explicit_pane}` does not exist"))?;
            self.ensure_same_window(host, &win.window_label, meta, Some(&explicit_pane), op)?;
            return Ok((explicit_pane, win.window_label));
        }
        let whoami = self.resolve_caller_pane(meta)?;
        Ok((whoami.pane_id, whoami.window_label))
    }

    fn resolve_broadcast_targets(
        &self,
        host: &dyn OmniHostBridge,
        from_window: &str,
        from_pane_id: &str,
        external_id: Option<&str>,
    ) -> Result<Vec<(String, OmniPaneSnapshot)>, String> {
        let snap = self.mirror.build_workspace_snapshot(
            self.pty_manager.as_ref(),
            Some(self.ssh_service.as_ref()),
            Some(from_window),
            false,
        );
        let list: Vec<(String, OmniPaneSnapshot)> = snap
            .windows
            .into_iter()
            .flat_map(|win| {
                win.panes
                    .into_iter()
                    .filter(|p| {
                        p.pane_id != from_pane_id
                            && (p.pty_id.is_some() || self.bus.get_profile(&p.pane_id).is_some())
                    })
                    .map(move |p| (win.window_label.clone(), p))
            })
            .collect();
        if list.is_empty() {
            return Err("TARGET_NOT_FOUND: No peer panes available for broadcast".to_string());
        }
        let (title, body) = if host.prefer_zh() {
            (
                "向当前窗口全员广播消息",
                "Agent 请求向当前窗口的所有同行面板广播协作消息，是否允许？",
            )
        } else {
            (
                "Broadcast message to all window panes",
                "Agent requested permission to broadcast a message to every peer pane in this window.",
            )
        };
        self.request_l2_confirmation(
            host,
            from_window,
            &format!("l2:agent_broadcast:{from_window}"),
            Some(from_pane_id),
            title,
            body,
            external_id,
        )?;
        Ok(list)
    }

    fn resolve_agent_targets(
        &self,
        host: &dyn OmniHostBridge,
        to: &str,
        from_window: &str,
        from_pane_id: &str,
        meta: &OmniRequestMeta,
    ) -> Result<Vec<(String, OmniPaneSnapshot)>, String> {
        if to.eq_ignore_ascii_case("broadcast") || to.eq_ignore_ascii_case("all") {
            return self.resolve_broadcast_targets(
                host,
                from_window,
                from_pane_id,
                meta.mcp_request_id.as_deref(),
            );
        }

        if let Some((win, pane)) = self.find_pane_snapshot(to) {
            self.ensure_same_window(
                host,
                &win.window_label,
                meta,
                Some(&pane.pane_id),
                "Sending agent message",
            )?;
            return Ok(vec![(win.window_label, pane)]);
        }

        let mut profiles = self.bus.find_panes_by_role(to, Some(from_window));
        if profiles.is_empty() {
            profiles = self.bus.find_panes_by_role(to, None);
        }
        let mut seen = BTreeSet::new();
        let mut resolved = Vec::new();
        for profile in profiles {
            if !seen.insert(profile.pane_id.clone()) {
                continue;
            }
            if let Some((win, pane)) = self.find_pane_snapshot(&profile.pane_id) {
                self.ensure_same_window(
                    host,
                    &win.window_label,
                    meta,
                    Some(&pane.pane_id),
                    "Sending agent message",
                )?;
                resolved.push((win.window_label, pane));
            }
        }
        if !resolved.is_empty() {
            return Ok(resolved);
        }

        let all_snap = self.mirror.build_workspace_snapshot(
            self.pty_manager.as_ref(),
            Some(self.ssh_service.as_ref()),
            None,
            true,
        );
        let role_lower = to.to_ascii_lowercase();
        for win in all_snap.windows {
            for pane in win.panes {
                let role_match = pane
                    .role
                    .as_deref()
                    .is_some_and(|r| r.to_ascii_lowercase() == role_lower);
                if role_match && seen.insert(pane.pane_id.clone()) {
                    self.ensure_same_window(
                        host,
                        &win.window_label,
                        meta,
                        Some(&pane.pane_id),
                        "Sending agent message",
                    )?;
                    resolved.push((win.window_label.clone(), pane));
                }
            }
        }
        if resolved.is_empty() {
            return Err(format!(
                "TARGET_NOT_FOUND: No active pane or role matching `{to}`"
            ));
        }
        Ok(resolved)
    }

    pub(super) fn handle_agent_register(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let role = validate_agent_role(&require_non_empty_arg(params, "role")?)?;
        let (pane_id, window_label) =
            self.resolve_target_pane_identity(host, params, meta, "Registering agent role")?;
        let capabilities = parse_string_array(params, "capabilities");
        let summary = non_empty_arg(params, "summary");
        let profile =
            self.bus
                .register_agent(&pane_id, &window_label, role.clone(), capabilities, summary);
        self.mirror.set_pane_role(&pane_id, Some(role.clone()));
        host.emit_omni_action(
            &window_label,
            OmniActionEvent {
                kind: "pane_role".to_string(),
                pane_id: Some(pane_id),
                role: Some(role),
                ..Default::default()
            },
        )?;
        to_json_value(&profile)
    }

    fn build_agent_messages(
        &self,
        targets: &[(String, OmniPaneSnapshot)],
        env: &SendEnvelope<'_>,
    ) -> (Vec<OmniAgentMessage>, Vec<String>, Vec<String>) {
        let mut messages = Vec::with_capacity(targets.len());
        let mut message_ids = Vec::with_capacity(targets.len());
        let mut delivered_panes = Vec::with_capacity(targets.len());
        for (win_label, pane) in targets {
            let msg_id = format!("msg-{}", &Uuid::new_v4().simple().to_string()[..10]);
            let to_role = self
                .bus
                .get_profile(&pane.pane_id)
                .map(|p| p.role)
                .or_else(|| pane.role.clone());
            message_ids.push(msg_id.clone());
            delivered_panes.push(pane.pane_id.clone());
            messages.push(OmniAgentMessage {
                id: msg_id,
                window_label: win_label.clone(),
                from_pane_id: env.sender_pane.to_string(),
                from_role: env.sender_role.map(str::to_string),
                to_pane_id: pane.pane_id.clone(),
                to_role,
                kind: env.kind,
                body: env.body.to_string(),
                paths: env.paths.to_vec(),
                in_reply_to: env.in_reply_to.map(str::to_string),
                created_at_ms: env.sent_ms,
                read_at_ms: None,
            });
        }
        (messages, message_ids, delivered_panes)
    }

    fn hydrate_direct_wake_targets(
        &self,
        host: &dyn OmniHostBridge,
        targets: &mut [(String, OmniPaneSnapshot)],
    ) {
        let hydrate_timeout = self
            .spawn_ready_timeout
            .saturating_mul(2)
            .max(Duration::from_millis(10));
        for (win_label, pane) in targets {
            if pane.mode == OmniPaneMode::ResumeSkeleton
                && pane.pty_id.as_deref().is_none_or(|id| id.trim().is_empty())
                && !pane.is_prod_locked
                && self
                    .hydrate_skeleton_pane(host, win_label, &pane.pane_id, hydrate_timeout)
                    .is_ok()
            {
                if let Some((_, fresh)) = self.find_pane_snapshot(&pane.pane_id) {
                    *pane = fresh;
                }
            }
        }
    }

    fn dispatch_wake_plan(
        &self,
        hop_window: &str,
        sender_label: &str,
        kind_label: &str,
        wake_plan: Option<super::dispatcher_bus_wake::WakePlan>,
    ) -> (Vec<String>, Vec<String>, u32) {
        if let Some(plan) = wake_plan {
            let payload = format_wake_payload(sender_label, kind_label);
            let (woken, hops) =
                self.deliver_wake_notices(hop_window, &payload, plan.immediate, plan.current_hops);
            let pending = self.spawn_deferred_wake_watchers(hop_window, &payload, plan.deferred);
            return (woken, pending, hops);
        }
        let latest_human = self.mirror.latest_window_human_input_ms(hop_window);
        (
            Vec::new(),
            Vec::new(),
            self.bus.check_or_reset_hops(hop_window, latest_human),
        )
    }

    pub(super) fn handle_agent_send(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let to = require_non_empty_arg(params, "to")?;
        let body = require_non_empty_arg(params, "body")?;
        let explicit_kind = non_empty_arg(params, "kind");
        let (kind, kind_label) = parse_message_kind(explicit_kind.as_deref())?;
        let paths = parse_string_array(params, "paths");
        let in_reply_to = non_empty_arg(params, "inReplyTo");
        let wait_reply_secs = params
            .get("waitForReplySec")
            .and_then(Value::as_u64)
            .map(|s| s.clamp(1, MAX_WAIT_SECS));
        let is_broadcast = to.eq_ignore_ascii_case("broadcast") || to.eq_ignore_ascii_case("all");
        let default_wake = !is_broadcast
            && (matches!(
                kind,
                OmniAgentMessageKind::Task
                    | OmniAgentMessageKind::Handoff
                    | OmniAgentMessageKind::ReviewReq
            ) || wait_reply_secs.is_some()
                || (explicit_kind.is_none() && in_reply_to.is_none()));
        let wake_if_idle = params
            .get("wakeIfIdle")
            .and_then(Value::as_bool)
            .unwrap_or(default_wake);

        let sender = self.resolve_caller_pane(meta)?;
        let from_role = self
            .bus
            .get_profile(&sender.pane_id)
            .map(|p| p.role)
            .or(sender.role);
        let mut targets =
            self.resolve_agent_targets(host, &to, &sender.window_label, &sender.pane_id, meta)?;
        if !is_broadcast && wake_if_idle {
            self.hydrate_direct_wake_targets(host, &mut targets);
        }

        let sent_ms = Utc::now().timestamp_millis();
        let envelope = SendEnvelope {
            sender_pane: &sender.pane_id,
            sender_role: from_role.as_deref(),
            kind,
            body: &body,
            paths: &paths,
            in_reply_to: in_reply_to.as_deref(),
            sent_ms,
        };
        let (messages, message_ids, delivered_panes) =
            self.build_agent_messages(&targets, &envelope);
        let hop_window = targets
            .first()
            .map_or_else(|| sender.window_label.clone(), |(w, _)| w.clone());
        let wake_plan = if wake_if_idle {
            Some(self.prepare_wake_candidates(
                host,
                &hop_window,
                &sender.pane_id,
                &targets,
                &message_ids,
                meta.mcp_request_id.as_deref(),
            )?)
        } else {
            None
        };
        self.bus.post_messages(messages);

        let sender_label = from_role.as_deref().unwrap_or(&sender.pane_id);
        let (woken_panes, wake_pending_panes, hop_count) =
            self.dispatch_wake_plan(&hop_window, sender_label, kind_label, wake_plan);

        let reply = if let Some(secs) = wait_reply_secs {
            let _wait_guard = self.acquire_blocking_wait()?;
            let cancel_guard = self.register_request_cancel(meta.mcp_request_id.as_deref());
            let found = self.bus.wait_for_reply(
                &sender.pane_id,
                &message_ids,
                &delivered_panes,
                sent_ms,
                Duration::from_secs(secs),
                (&self.stop, cancel_guard.flag()),
            );
            if found.is_none() && cancel_guard.flag().load(Ordering::Acquire) {
                return Err("CANCELLED: Request cancelled by caller".to_string());
            }
            found
        } else {
            None
        };

        to_json_value(&OmniAgentSendResult {
            message_ids,
            delivered_panes,
            woken_panes,
            wake_pending_panes,
            hop_count,
            reply,
        })
    }

    pub(super) fn handle_agent_inbox(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let pane_id = if let Some(explicit) = non_empty_arg(params, "paneId") {
            let (win, _) = self
                .find_pane_snapshot(&explicit)
                .ok_or_else(|| format!("PANE_NOT_FOUND: Pane `{explicit}` does not exist"))?;
            self.ensure_same_window(
                host,
                &win.window_label,
                meta,
                Some(&explicit),
                "Reading agent inbox",
            )?;
            explicit
        } else {
            let caller = self.resolve_caller_pane(meta)?;
            self.ensure_same_window(
                host,
                &caller.window_label,
                meta,
                Some(&caller.pane_id),
                "Reading agent inbox",
            )?;
            caller.pane_id
        };
        let unread_only = opt_bool_default(params, "unreadOnly", true);
        let ack_ids = parse_string_array(params, "ackIds");
        let wait_secs = params
            .get("waitTimeoutSec")
            .and_then(Value::as_u64)
            .map_or(0, |s| s.min(MAX_WAIT_SECS));
        let _wait_guard = if wait_secs > 0 {
            Some(self.acquire_blocking_wait()?)
        } else {
            None
        };
        let cancel_guard = self.register_request_cancel(meta.mcp_request_id.as_deref());
        let res = self.bus.read_inbox(
            &pane_id,
            unread_only,
            &ack_ids,
            Duration::from_secs(wait_secs),
            (&self.stop, cancel_guard.flag()),
        );
        if res.messages.is_empty() && cancel_guard.flag().load(Ordering::Acquire) {
            return Err("CANCELLED: Request cancelled by caller".to_string());
        }
        to_json_value(&res)
    }

    pub(super) fn handle_board_task(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let action = require_non_empty_arg(params, "action")?;
        let window_label = self.resolve_target_window(
            host,
            non_empty_arg(params, "windowLabel").as_deref(),
            meta,
        )?;
        let caller_pane = meta
            .caller_pane_id
            .clone()
            .or_else(|| self.resolve_caller_pane(meta).ok().map(|w| w.pane_id))
            .unwrap_or_else(|| "external".to_string());

        self.ensure_same_window(
            host,
            &window_label,
            meta,
            Some(&caller_pane),
            if action == "list" {
                "Reading task board"
            } else {
                "Updating task board"
            },
        )?;

        let res = match action.as_str() {
            "list" => {
                let status = parse_board_status(non_empty_arg(params, "status").as_deref())?;
                OmniBoardTaskResult {
                    window_label: window_label.clone(),
                    action,
                    task: None,
                    tasks: self.bus.list_tasks(&window_label, status),
                }
            }
            "post" => {
                let title = require_non_empty_arg(params, "title")?;
                let desc = non_empty_arg(params, "description");
                let task = self.bus.post_task(&window_label, title, desc, caller_pane);
                OmniBoardTaskResult {
                    window_label: window_label.clone(),
                    action,
                    task: Some(task),
                    tasks: self.bus.list_tasks(&window_label, None),
                }
            }
            "claim" => {
                let task_id = require_non_empty_arg(params, "taskId")?;
                let caller_role =
                    self.bus
                        .get_profile(&caller_pane)
                        .map(|p| p.role)
                        .or_else(|| {
                            self.find_pane_snapshot(&caller_pane)
                                .and_then(|(_, p)| p.role)
                        });
                let task =
                    self.bus
                        .claim_task(&window_label, &task_id, &caller_pane, caller_role)?;
                OmniBoardTaskResult {
                    window_label: window_label.clone(),
                    action,
                    task: Some(task),
                    tasks: self.bus.list_tasks(&window_label, None),
                }
            }
            "update" => {
                let task_id = require_non_empty_arg(params, "taskId")?;
                let status = parse_board_status(non_empty_arg(params, "status").as_deref())?;
                let summary = non_empty_arg(params, "resultSummary");
                let files = match params.get("changedFiles") {
                    None | Some(Value::Null) => None,
                    Some(Value::Array(_)) => Some(parse_string_array(params, "changedFiles")),
                    Some(_) => {
                        return Err(
                            "INVALID_INPUT: `changedFiles` must be an array of strings".to_string()
                        )
                    }
                };
                let expected_version = params
                    .get("expectedVersion")
                    .and_then(Value::as_u64)
                    .filter(|v| *v > 0)
                    .ok_or("INVALID_INPUT: update requires a positive expectedVersion")?;
                let task = self.bus.update_task(
                    &window_label,
                    &task_id,
                    status,
                    summary,
                    files,
                    expected_version,
                )?;
                OmniBoardTaskResult {
                    window_label: window_label.clone(),
                    action,
                    task: Some(task),
                    tasks: self.bus.list_tasks(&window_label, None),
                }
            }
            other => return Err(format!("INVALID_INPUT: Unsupported board action `{other}`")),
        };
        to_json_value(&res)
    }

    pub(super) fn handle_file_lease(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let action = require_non_empty_arg(params, "action")?;
        if !matches!(action.as_str(), "acquire" | "release" | "list") {
            return Err(format!(
                "INVALID_INPUT: Unsupported lease action `{action}`"
            ));
        }
        let window_label = self.resolve_target_window(
            host,
            non_empty_arg(params, "windowLabel").as_deref(),
            meta,
        )?;
        if action == "list" {
            self.ensure_same_window(
                host,
                &window_label,
                meta,
                meta.caller_pane_id.as_deref(),
                "Listing file write leases",
            )?;
            let leases = self.bus.list_leases(&window_label);
            return to_json_value(&crate::contracts::OmniFileLeaseResult {
                window_label,
                action,
                acquired: false,
                lease: None,
                leases,
                conflicts: Vec::new(),
            });
        }

        let (pane_id, pane_win) =
            self.resolve_target_pane_identity(host, params, meta, "Managing file write lease")?;
        let res = match action.as_str() {
            "acquire" => {
                let globs = parse_string_array(params, "globs");
                let ttl_secs = params
                    .get("ttlSec")
                    .and_then(Value::as_u64)
                    .unwrap_or(DEFAULT_LEASE_TTL_SECS);
                let role = self
                    .bus
                    .get_profile(&pane_id)
                    .map(|p| p.role)
                    .or_else(|| self.find_pane_snapshot(&pane_id).and_then(|(_, p)| p.role));
                self.bus
                    .acquire_lease(&pane_win, &pane_id, role, globs, ttl_secs)?
            }
            "release" => {
                let lease_id = non_empty_arg(params, "leaseId");
                let globs = parse_string_array(params, "globs");
                self.bus
                    .release_lease(&pane_win, &pane_id, lease_id.as_deref(), &globs)?
            }
            _ => unreachable!(),
        };
        to_json_value(&res)
    }
}
