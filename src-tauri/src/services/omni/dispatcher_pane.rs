use std::sync::atomic::Ordering;
use std::thread;
use std::time::{Duration, Instant};

use chrono::Utc;
use serde_json::Value;
use uuid::Uuid;

use crate::contracts::{
    GitWorktreeCreateRequest, OmniActionEvent, OmniPaneMode, OmniPaneSendResult,
    OmniPaneSpawnResult, OmniPaneWaitResult, PaneStatus,
};
use crate::services::git_ops;
use crate::services::presets_builtin::is_builtin_ai_cli_preset;

use super::dispatcher::{
    non_empty_arg, opt_bool_default, require_non_empty_arg, to_json_value, OmniDispatcher,
    OmniHostBridge, OmniRequestMeta, HUMAN_ACTIVE_MUTEX_MS,
};
use super::dispatcher_pane_wait::{parse_wait_spec, PaneWaitParams};

const READY_POLL_INTERVAL: Duration = Duration::from_millis(25);
const SHELL_INIT_WAIT_CAP: Duration = Duration::from_millis(400);

fn encode_send_payload(text: &str, bracketed: bool) -> String {
    if bracketed {
        let sanitized = text.replace("\x1b[200~", "").replace("\x1b[201~", "");
        format!("\x1b[200~{sanitized}\x1b[201~")
    } else {
        text.to_string()
    }
}

struct PromptTarget<'a> {
    host: &'a dyn OmniHostBridge,
    window: &'a str,
    pane: &'a str,
    preset: Option<&'a str>,
}

impl PromptTarget<'_> {
    // Emit only after the final CR was written. A failed UI receipt must not
    // turn a successful submission into a retry that sends duplicate input.
    fn submitted(&self, pty: &str, text: &str) {
        if !is_builtin_ai_cli_preset(self.preset) {
            return;
        }
        // One extra character lets the frontend determine truncation without
        // copying an entire terminal submission into the event.
        let hint: String = text
            .split_whitespace()
            .flat_map(|word| word.chars().chain(std::iter::once(' ')))
            .take(41)
            .collect();
        let _ = self.host.emit_omni_action(
            self.window,
            OmniActionEvent {
                kind: "pane_submitted".into(),
                pane_id: Some(self.pane.into()),
                pty_id: Some(pty.into()),
                initial_prompt: Some(hint.trim_end().to_owned()),
                ..Default::default()
            },
        );
    }
}

fn pane_has_attached_pty(pane: &crate::contracts::OmniPaneSnapshot) -> Option<String> {
    pane.pty_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
}

fn sanitize_l2_preview(raw: Option<&str>) -> Option<String> {
    let text = raw?.trim();
    if text.is_empty() {
        return None;
    }
    let clean: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(80)
        .collect();
    let trimmed = clean.trim().to_string();
    (!trimmed.is_empty()).then_some(trimmed)
}

impl OmniDispatcher {
    pub(super) fn wait_for_pane_ready(
        &self,
        pane_id: &str,
        require_pty: bool,
        timeout: Duration,
    ) -> (bool, Option<String>) {
        let check_ready = || -> Option<(bool, Option<String>)> {
            let (_, pane) = self.find_pane_snapshot(pane_id)?;
            let attached = pane_has_attached_pty(&pane);
            if !require_pty {
                return Some((true, attached));
            }
            attached.map(|id| (true, Some(id)))
        };

        if let Some(hit) = check_ready() {
            return hit;
        }
        if timeout.is_zero() || self.stop.load(Ordering::Acquire) {
            return (false, None);
        }

        let deadline = Instant::now() + timeout;
        loop {
            let now = Instant::now();
            if now >= deadline || self.stop.load(Ordering::Acquire) {
                return (false, None);
            }
            thread::sleep(
                deadline
                    .saturating_duration_since(now)
                    .min(READY_POLL_INTERVAL),
            );
            if let Some(hit) = check_ready() {
                return hit;
            }
        }
    }

    fn request_shell_exec_l2(
        &self,
        host: &dyn OmniHostBridge,
        window_label: &str,
        pane_id: Option<&str>,
        preview: Option<&str>,
        external_id: Option<&str>,
    ) -> Result<(), String> {
        let snippet = sanitize_l2_preview(preview);
        let (title, body) = if host.prefer_zh() {
            let desc = snippet.as_deref().map_or_else(
                || "Agent 请求在无沙箱的 Shell 终端中执行命令或输入，是否允许本窗口本次会话免密执行？".to_string(),
                |s| format!("Agent 请求在无沙箱 Shell 中执行输入（`{s}`），是否允许本窗口本次会话免密执行？"),
            );
            ("在 Shell 终端中执行命令", desc)
        } else {
            let desc = snippet.as_deref().map_or_else(
                || "Agent requests permission to execute commands/input in an unsandboxed shell pane for this window session.".to_string(),
                |s| format!("Agent requests permission to execute shell input (`{s}`) in this window session."),
            );
            ("Execute command in shell pane", desc)
        };
        self.request_l2_confirmation(
            host,
            window_label,
            &format!("l2:shell_exec:{window_label}"),
            pane_id,
            title,
            &body,
            external_id,
        )
    }

    fn wait_for_shell_init(&self, pane_id: &str, pty_id: &str) {
        let cap = SHELL_INIT_WAIT_CAP.min(self.spawn_ready_timeout);
        if cap.is_zero() || self.stop.load(Ordering::Acquire) {
            return;
        }
        let is_warm = || {
            self.pty_manager
                .inspect_runtime(pty_id)
                .is_some_and(|r| r.buffer_cursor > 0)
                || self
                    .find_pane_snapshot(pane_id)
                    .is_some_and(|(_, p)| p.status == PaneStatus::Idle)
        };
        if is_warm() {
            return;
        }
        let deadline = Instant::now() + cap;
        while Instant::now() < deadline && !self.stop.load(Ordering::Acquire) {
            let rem = deadline.saturating_duration_since(Instant::now());
            thread::sleep(rem.min(READY_POLL_INTERVAL));
            if is_warm() {
                return;
            }
        }
    }

    fn resolve_or_hydrate_pane_pty(
        &self,
        host: &dyn OmniHostBridge,
        window_label: &str,
        pane_id: &str,
        pane: &crate::contracts::OmniPaneSnapshot,
    ) -> Result<String, String> {
        if let Some(id) = pane.pty_id.as_deref().filter(|id| !id.trim().is_empty()) {
            return Ok(id.to_string());
        }
        if pane.mode != OmniPaneMode::ResumeSkeleton {
            return Err(format!("PANE_NO_PTY: Pane `{pane_id}` has no active PTY"));
        }
        let wait_timeout = self
            .spawn_ready_timeout
            .saturating_mul(3)
            .max(Duration::from_millis(10));
        let (ready, hydrated_pty) =
            self.hydrate_skeleton_pane(host, window_label, pane_id, wait_timeout)?;
        hydrated_pty.filter(|_| ready).ok_or_else(|| {
            format!(
                "PANE_HYDRATE_FAILED: Suspended pane `{pane_id}` could not restore an active PTY"
            )
        })
    }

    pub(super) fn handle_pane_send(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let wait_spec = parse_wait_spec(params, "waitUntil")?;
        let submit = opt_bool_default(params, "submit", true);
        let has_signal = non_empty_arg(params, "signal").is_some();
        if wait_spec
            .as_ref()
            .is_some_and(|(until, _, _)| until == "command")
            && (has_signal || !submit)
        {
            return Err(
                "INVALID_INPUT: `waitUntil: \"command\"` requires `text` with `submit: true`"
                    .to_string(),
            );
        }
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
        self.authorize_pane_send(
            host,
            &win.window_label,
            &pane_id,
            pane.preset_id.as_deref(),
            params,
            meta,
        )?;

        let _wait_guard = if wait_spec.is_some() {
            Some(self.acquire_blocking_wait()?)
        } else {
            None
        };
        let pty_id = self.resolve_or_hydrate_pane_pty(host, &win.window_label, &pane_id, &pane)?;
        let before_cursor = self
            .pty_manager
            .inspect_runtime(&pty_id)
            .map_or(pane.buffer_cursor, |r| r.buffer_cursor);
        self.mirror
            .record_ai_send_cursor(&pane_id, before_cursor, Utc::now().timestamp_millis());

        let cancel_guard = self.register_request_cancel(meta.mcp_request_id.as_deref());
        let (command_id, bytes_written, signal_sent) =
            self.write_tracked_send_input(&pty_id, params, submit, has_signal)?;
        if command_id.is_some() {
            PromptTarget {
                host,
                window: &win.window_label,
                pane: &pane_id,
                preset: pane.preset_id.as_deref(),
            }
            .submitted(&pty_id, params["text"].as_str().unwrap_or_default());
        }
        let wait = match wait_spec {
            Some((until, pattern, timeout_secs)) => Some(self.wait_for_pane_condition(
                &pane_id,
                PaneWaitParams {
                    until: &until,
                    pattern: pattern.as_deref(),
                    command_id: command_id.as_deref(),
                    since_cursor: Some(before_cursor),
                    timeout_secs,
                    cancel: cancel_guard.flag(),
                },
            )?),
            None => None,
        };

        to_json_value(&OmniPaneSendResult {
            pane_id,
            pty_id,
            bytes_written,
            signal_sent,
            cursor: before_cursor,
            command_id,
            wait,
        })
    }

    fn authorize_pane_send(
        &self,
        host: &dyn OmniHostBridge,
        window_label: &str,
        pane_id: &str,
        preset_id: Option<&str>,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<(), String> {
        let caller_pane_id = if meta.is_external_token {
            None
        } else {
            meta.caller_pane_id.clone().or_else(|| {
                self.mirror
                    .resolve_whoami_with_pids(
                        self.pty_manager.as_ref(),
                        Some(window_label),
                        None,
                        meta.caller_cwd.as_deref(),
                        &meta.caller_pids,
                    )
                    .map(|w| w.pane_id)
            })
        };
        let is_self_target = !meta.is_external_token && caller_pane_id.as_deref() == Some(pane_id);
        if !is_self_target && !self.mirror.is_ai_spawned_pane(window_label, pane_id) {
            let (title, body) = if host.prefer_zh() {
                (
                    "向其他终端面板发送按键输入",
                    "Agent 请求向非其派生的终端面板写入命令或输入，是否允许？",
                )
            } else {
                (
                    "Send input to sibling terminal pane",
                    "Agent requests permission to type input into a terminal pane it did not spawn.",
                )
            };
            self.request_l2_confirmation(
                host,
                window_label,
                &format!("l2:pane_send_external:{window_label}"),
                Some(pane_id),
                title,
                body,
                meta.mcp_request_id.as_deref(),
            )?;
        } else if !is_builtin_ai_cli_preset(preset_id) {
            self.request_shell_exec_l2(
                host,
                window_label,
                Some(pane_id),
                params.get("text").and_then(Value::as_str),
                meta.mcp_request_id.as_deref(),
            )?;
        }
        Ok(())
    }

    fn write_tracked_send_input(
        &self,
        pty_id: &str,
        params: &Value,
        submit: bool,
        has_signal: bool,
    ) -> Result<(Option<String>, usize, Option<String>), String> {
        let command_id = if !has_signal && submit {
            let cid = format!("cmd-{}", &Uuid::new_v4().simple().to_string()[..8]);
            let expected = params
                .get("text")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let _ = self
                .pty_manager
                .enqueue_command_id(pty_id, cid.clone(), expected);
            Some(cid)
        } else {
            None
        };
        let (bytes_written, signal_sent) = match self.write_send_input(pty_id, params) {
            Ok(written) => written,
            Err(err) => {
                if let Some(ref cid) = command_id {
                    self.pty_manager.remove_pending_command_id(pty_id, cid);
                }
                return Err(err);
            }
        };
        Ok((command_id, bytes_written, signal_sent))
    }

    fn write_send_input(
        &self,
        pty_id: &str,
        params: &Value,
    ) -> Result<(usize, Option<String>), String> {
        if let Some(sig) = non_empty_arg(params, "signal") {
            let normalized = sig.to_ascii_uppercase();
            let seq: &[u8] = match normalized.as_str() {
                "SIGINT" | "INT" => b"\x03",
                "EOF" => b"\x04",
                "SIGQUIT" | "QUIT" => b"\x1c",
                "SIGTSTP" | "TSTP" => b"\x1a",
                _ => return Err(format!("INVALID_INPUT: Unsupported signal `{sig}`")),
            };
            self.pty_manager
                .write(pty_id, seq)
                .map_err(|e| format!("{:?}: {}", e.code, e.message))?;
            return Ok((seq.len(), Some(normalized)));
        }

        let text = params
            .get("text")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "INVALID_INPUT: `text` or `signal` is required".to_string())?;
        let bracketed = opt_bool_default(params, "bracketedPaste", true);
        let submit = opt_bool_default(params, "submit", true);
        let payload = encode_send_payload(text, bracketed);

        self.pty_manager
            .write(pty_id, payload.as_bytes())
            .map_err(|e| format!("{:?}: {}", e.code, e.message))?;
        let mut bytes_written = payload.len();
        if submit {
            let delay = self.paste_submit_delay(payload.len(), bracketed);
            if !delay.is_zero() {
                thread::sleep(delay);
            }
            self.pty_manager
                .write(pty_id, b"\r")
                .map_err(|e| format!("{:?}: {}", e.code, e.message))?;
            bytes_written += 1;
        }
        Ok((bytes_written, None))
    }

    fn maybe_create_spawn_worktree(
        &self,
        host: &dyn OmniHostBridge,
        target: &str,
        branch_req: Option<String>,
    ) -> Result<(Option<String>, Option<String>), String> {
        let Some(branch) = branch_req else {
            return Ok((None, None));
        };
        let project_root = host.resolve_window_project_root(target).or_else(|| {
            self.mirror
                .build_workspace_snapshot(self.pty_manager.as_ref(), None, Some(target), false)
                .windows
                .first()
                .and_then(|w| w.project_root.clone())
        });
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
        Ok((Some(created.path), Some(created.branch)))
    }

    fn deliver_spawn_command(
        &self,
        pane_id: &str,
        pty_id: &str,
        cmd: &str,
        submit: bool,
    ) -> Result<(u64, Option<String>), String> {
        self.wait_for_shell_init(pane_id, pty_id);
        let before_cursor = self
            .pty_manager
            .inspect_runtime(pty_id)
            .map_or(0, |r| r.buffer_cursor);
        self.mirror
            .record_ai_send_cursor(pane_id, before_cursor, Utc::now().timestamp_millis());

        let command_id = if submit {
            let cid = format!("cmd-{}", &Uuid::new_v4().simple().to_string()[..8]);
            let expected = (!cmd.trim().is_empty()).then(|| cmd.trim().to_string());
            let _ = self
                .pty_manager
                .enqueue_command_id(pty_id, cid.clone(), expected);
            Some(cid)
        } else {
            None
        };

        let multiline = cmd.contains('\n') || cmd.contains('\r');
        let payload = encode_send_payload(cmd, multiline);
        if let Err(err) = self.pty_manager.write(pty_id, payload.as_bytes()) {
            if let Some(ref cid) = command_id {
                self.pty_manager.remove_pending_command_id(pty_id, cid);
            }
            return Err(format!("{:?}: {}", err.code, err.message));
        }
        if submit {
            let delay = self.paste_submit_delay(payload.len(), multiline);
            if !delay.is_zero() {
                thread::sleep(delay);
            }
            if let Err(err) = self.pty_manager.write(pty_id, b"\r") {
                if let Some(ref cid) = command_id {
                    self.pty_manager.remove_pending_command_id(pty_id, cid);
                }
                return Err(format!("{:?}: {}", err.code, err.message));
            }
        }
        Ok((before_cursor, command_id))
    }

    fn finalize_spawn_execution(
        &self,
        target: &PromptTarget<'_>,
        pty_id: Option<&str>,
        command: Option<&str>,
        submit: bool,
        wait_spec: Option<(String, Option<String>, u64)>,
        cancel: &std::sync::atomic::AtomicBool,
    ) -> Result<(Option<String>, Option<OmniPaneWaitResult>), String> {
        let pane_id = target.pane;
        if let Some(cmd) = command {
            let active_pty_id = pty_id.ok_or_else(|| {
                format!("PANE_NOT_READY: Spawned pane `{pane_id}` did not attach a PTY in time")
            })?;
            let (before_cursor, command_id) =
                self.deliver_spawn_command(pane_id, active_pty_id, cmd, submit)?;
            if submit {
                target.submitted(active_pty_id, cmd);
            }
            let wait = match wait_spec {
                Some((until, pattern, timeout_secs)) => Some(self.wait_for_pane_condition(
                    pane_id,
                    PaneWaitParams {
                        until: &until,
                        pattern: pattern.as_deref(),
                        command_id: command_id.as_deref(),
                        since_cursor: Some(before_cursor),
                        timeout_secs,
                        cancel,
                    },
                )?),
                None => None,
            };
            return Ok((command_id, wait));
        }
        if let Some((until, pattern, timeout_secs)) = wait_spec {
            if pty_id.is_none() {
                return Err(format!(
                    "PANE_NOT_READY: Spawned pane `{pane_id}` did not attach a PTY in time"
                ));
            }
            let wait = self.wait_for_pane_condition(
                pane_id,
                PaneWaitParams {
                    until: &until,
                    pattern: pattern.as_deref(),
                    command_id: None,
                    since_cursor: Some(0),
                    timeout_secs,
                    cancel,
                },
            )?;
            return Ok((None, Some(wait)));
        }
        Ok((None, None))
    }

    pub(super) fn validate_launch_preset(
        host: &dyn OmniHostBridge,
        target: &str,
        preset_id: &str,
    ) -> Result<(), String> {
        let builtin_ai = is_builtin_ai_cli_preset(Some(preset_id));
        let available = host
            .list_presets()
            .iter()
            .find(|p| p.id == preset_id)
            .map_or_else(
                || !builtin_ai && host.has_project_preset(target, preset_id),
                |p| {
                    p.enabled
                        && p.installed
                        && (!builtin_ai || (p.builtin && !p.command.trim().is_empty()))
                },
            );
        if !available {
            return Err("INVALID_INPUT: Unknown or unavailable preset".into());
        }
        Ok(())
    }

    pub(super) fn normalize_preset_id(id: String) -> String {
        let lower = id.to_ascii_lowercase();
        if lower == "shell" || is_builtin_ai_cli_preset(Some(&lower)) {
            lower
        } else {
            id
        }
    }

    fn prepare_spawn_target(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
        preset_id: &str,
        command: Option<&str>,
    ) -> Result<(String, String, Option<String>, Option<String>), String> {
        let role = non_empty_arg(params, "role")
            .map(|r| super::dispatcher_bus::validate_agent_role(&r))
            .transpose()?;
        let initial_prompt = command
            .is_none()
            .then(|| non_empty_arg(params, "initialPrompt"))
            .flatten();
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
        Self::validate_launch_preset(host, &target, preset_id)?;
        let direction = non_empty_arg(params, "direction").unwrap_or_else(|| "horizontal".into());
        if !matches!(direction.as_str(), "horizontal" | "vertical") {
            return Err(format!(
                "INVALID_INPUT: Unsupported direction `{direction}`"
            ));
        }
        if let Some(cmd) = command {
            self.request_shell_exec_l2(
                host,
                &target,
                meta.caller_pane_id.as_deref(),
                Some(cmd),
                meta.mcp_request_id.as_deref(),
            )?;
        } else if let Some(prompt) = initial_prompt
            .as_deref()
            .filter(|_| !is_builtin_ai_cli_preset(Some(preset_id)))
        {
            self.request_shell_exec_l2(
                host,
                &target,
                meta.caller_pane_id.as_deref(),
                Some(prompt),
                meta.mcp_request_id.as_deref(),
            )?;
        }
        Ok((target, direction, role, initial_prompt))
    }

    pub(super) fn handle_pane_spawn(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let wait_spec = parse_wait_spec(params, "waitUntil")?;
        let command = non_empty_arg(params, "command");
        let submit = opt_bool_default(params, "submit", true);
        if wait_spec
            .as_ref()
            .is_some_and(|(until, _, _)| until == "command")
            && (command.is_none() || !submit)
        {
            return Err(
                "INVALID_INPUT: `waitUntil: \"command\"` requires `command` with `submit: true`"
                    .to_string(),
            );
        }
        let preset_id = Self::normalize_preset_id(
            non_empty_arg(params, "presetId").unwrap_or_else(|| "shell".into()),
        );
        let (target, direction, role, initial_prompt) =
            self.prepare_spawn_target(host, params, meta, &preset_id, command.as_deref())?;
        let _wait_guard = if wait_spec.is_some() {
            Some(self.acquire_blocking_wait()?)
        } else {
            None
        };
        let pane_id = format!("omni-pane-{}", &Uuid::new_v4().simple().to_string()[..8]);
        if !self
            .mirror
            .try_reserve_ai_spawned_pane(&target, &pane_id, self.max_ai_spawned_panes)
        {
            return Err(format!(
                "PANE_LIMIT_EXCEEDED: Concurrent AI-spawned pane limit reached ({})",
                self.max_ai_spawned_panes
            ));
        }

        let (worktree_root, worktree_branch) = match self.maybe_create_spawn_worktree(
            host,
            &target,
            non_empty_arg(params, "worktreeBranch"),
        ) {
            Ok(wt) => wt,
            Err(err) => {
                self.mirror.unregister_ai_spawned_pane(&target, &pane_id);
                return Err(err);
            }
        };

        if let Some(ref r) = role {
            self.mirror.set_pane_role(&pane_id, Some(r.clone()));
        }

        if let Err(err) = host.emit_omni_action(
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
                initial_prompt,
                ..Default::default()
            },
        ) {
            self.mirror.unregister_ai_spawned_pane(&target, &pane_id);
            return Err(err);
        }

        let wait_ready =
            opt_bool_default(params, "waitReady", true) || command.is_some() || wait_spec.is_some();
        let (ready, pty_id) = if wait_ready {
            self.wait_for_pane_ready(&pane_id, true, self.spawn_ready_timeout)
        } else {
            (false, None)
        };

        let cancel_guard = self.register_request_cancel(meta.mcp_request_id.as_deref());
        let (command_id, wait) = self.finalize_spawn_execution(
            &PromptTarget {
                host,
                window: &target,
                pane: &pane_id,
                preset: Some(&preset_id),
            },
            pty_id.as_deref(),
            command.as_deref(),
            submit,
            wait_spec,
            cancel_guard.flag(),
        )?;

        to_json_value(&OmniPaneSpawnResult {
            window_label: target,
            pane_id,
            pty_id,
            ready,
            direction,
            preset_id,
            worktree_path: worktree_root,
            worktree_branch,
            command_id,
            wait,
        })
    }
}
