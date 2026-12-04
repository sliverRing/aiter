use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use chrono::Utc;
use regex::Regex;
use serde_json::Value;
use uuid::Uuid;

use crate::contracts::{
    GitWorktreeCreateRequest, OmniActionEvent, OmniPaneMode, OmniPaneSendResult,
    OmniPaneSpawnResult, OmniPaneWaitResult, PaneStatus,
};
use crate::services::git_ops;

use super::dispatcher::{
    non_empty_arg, opt_bool_default, require_non_empty_arg, to_json_value, OmniDispatcher,
    OmniHostBridge, OmniRequestMeta, DEFAULT_WAIT_SECS, HUMAN_ACTIVE_MUTEX_MS, MAX_WAIT_SECS,
    WAIT_POLL_INTERVAL,
};

const READY_POLL_INTERVAL: Duration = Duration::from_millis(25);
const SHELL_INIT_WAIT_CAP: Duration = Duration::from_millis(400);

fn parse_timeout_secs(params: &Value) -> u64 {
    params
        .get("timeoutSec")
        .and_then(Value::as_u64)
        .map_or(DEFAULT_WAIT_SECS, |s| s.clamp(1, MAX_WAIT_SECS))
}

fn parse_wait_spec(
    params: &Value,
    until_key: &str,
) -> Result<Option<(String, Option<String>, u64)>, String> {
    let until_raw = non_empty_arg(params, until_key);
    let pattern_raw = non_empty_arg(params, "pattern");
    if until_raw.is_none() && pattern_raw.is_none() {
        return Ok(None);
    }
    let until = until_raw.unwrap_or_else(|| "pattern".to_string());
    if !matches!(until.as_str(), "idle" | "waiting" | "exited" | "pattern") {
        return Err(format!("INVALID_INPUT: Unsupported wait target `{until}`"));
    }
    if until == "pattern" && pattern_raw.is_none() {
        return Err("INVALID_INPUT: `pattern` is required when `until` is `pattern`".to_string());
    }
    Ok(Some((until, pattern_raw, parse_timeout_secs(params))))
}

fn encode_send_payload(text: &str, bracketed: bool) -> String {
    if bracketed {
        let sanitized = text.replace("\x1b[200~", "").replace("\x1b[201~", "");
        format!("\x1b[200~{sanitized}\x1b[201~")
    } else {
        text.to_string()
    }
}

fn pane_has_attached_pty(pane: &crate::contracts::OmniPaneSnapshot) -> Option<String> {
    pane.pty_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
}

fn is_builtin_ai_cli_preset(preset_id: Option<&str>) -> bool {
    preset_id.map(str::trim).is_some_and(|p| {
        p.eq_ignore_ascii_case("claude")
            || p.eq_ignore_ascii_case("codex")
            || p.eq_ignore_ascii_case("antigravity")
            || p.eq_ignore_ascii_case("opencode")
    })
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

    fn wait_for_pane_condition(
        &self,
        pane_id: &str,
        until: &str,
        pattern_raw: Option<&str>,
        since_cursor: Option<u64>,
        timeout_secs: u64,
        cancel: &AtomicBool,
    ) -> Result<OmniPaneWaitResult, String> {
        let regex = pattern_raw.and_then(|p| Regex::new(p).ok());
        let (_, initial_pane) = self
            .find_pane_snapshot(pane_id)
            .ok_or_else(|| format!("PANE_NOT_FOUND: Pane `{pane_id}` does not exist"))?;
        let default_cursor = if until == "pattern" {
            self.mirror
                .recent_ai_send_cursor(pane_id, Utc::now().timestamp_millis(), 15_000)
                .unwrap_or(initial_pane.buffer_cursor)
        } else {
            initial_pane.buffer_cursor
        };
        let mut cursor = since_cursor.unwrap_or(default_cursor);
        let deadline = Instant::now() + Duration::from_secs(timeout_secs);

        loop {
            if cancel.load(Ordering::Acquire) {
                return Err("CANCELLED: Request cancelled by caller".to_string());
            }
            let pane_opt = self.find_pane_snapshot(pane_id).map(|(_, p)| p);
            let mut matched_line: Option<String> = None;

            if pane_opt.as_ref().is_some_and(|p| p.pty_id.is_some()) {
                if let Ok(slice) = self.mirror.read_pane_buffer(
                    self.pty_manager.as_ref(),
                    pane_id,
                    200,
                    Some(cursor),
                    None,
                ) {
                    cursor = slice.next_cursor;
                    if let Some(needle) = pattern_raw {
                        matched_line = slice.lines.into_iter().find(|line| {
                            regex
                                .as_ref()
                                .map_or_else(|| line.contains(needle), |re| re.is_match(line))
                        });
                    }
                }
            }

            let matched = match (until, pane_opt.as_ref()) {
                ("pattern", _) => matched_line.is_some(),
                ("exited", None) => true,
                ("exited", Some(p)) => p.status == PaneStatus::Exited || p.pty_id.is_none(),
                ("waiting", Some(p)) => {
                    matches!(p.status, PaneStatus::Waiting | PaneStatus::Attention)
                }
                ("idle", Some(p)) => matches!(p.status, PaneStatus::Idle | PaneStatus::Waiting),
                _ => false,
            };

            let exited_early = until != "exited"
                && !matched
                && pane_opt
                    .as_ref()
                    .is_none_or(|p| p.status == PaneStatus::Exited);

            if matched
                || exited_early
                || Instant::now() >= deadline
                || self.stop.load(Ordering::Acquire)
            {
                let tail_lines = self
                    .mirror
                    .read_pane_buffer(self.pty_manager.as_ref(), pane_id, 20, None, None)
                    .map_or_default(|r| r.lines);
                let final_status = pane_opt.as_ref().map_or(PaneStatus::Exited, |p| p.status);
                return Ok(OmniPaneWaitResult {
                    pane_id: pane_id.to_string(),
                    matched,
                    timed_out: !matched && !exited_early,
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

    pub(super) fn handle_pane_wait(
        &self,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let pane_id = require_non_empty_arg(params, "paneId")?;
        let (until, pattern_raw, timeout_secs) = match parse_wait_spec(params, "until")? {
            Some(spec) => spec,
            None => ("idle".to_string(), None, parse_timeout_secs(params)),
        };
        let since_cursor = params.get("sinceCursor").and_then(Value::as_u64);
        let cancel_guard = self.register_request_cancel(meta.mcp_request_id.as_deref());
        let result = self.wait_for_pane_condition(
            &pane_id,
            &until,
            pattern_raw.as_deref(),
            since_cursor,
            timeout_secs,
            cancel_guard.flag(),
        )?;
        to_json_value(&result)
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
        let caller_pane_id = meta.caller_pane_id.clone().or_else(|| {
            self.mirror
                .resolve_whoami_with_pids(
                    self.pty_manager.as_ref(),
                    Some(&win.window_label),
                    None,
                    meta.caller_cwd.as_deref(),
                    &meta.caller_pids,
                )
                .map(|w| w.pane_id)
        });
        let is_self_target = caller_pane_id.as_deref() == Some(pane_id.as_str());
        if !is_self_target {
            if !self.mirror.is_ai_spawned_pane(&win.window_label, &pane_id) {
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
                    &win.window_label,
                    &format!("l2:pane_send_external:{}", win.window_label),
                    Some(&pane_id),
                    title,
                    body,
                )?;
            } else if !is_builtin_ai_cli_preset(pane.preset_id.as_deref()) {
                self.request_shell_exec_l2(
                    host,
                    &win.window_label,
                    Some(&pane_id),
                    params.get("text").and_then(Value::as_str),
                )?;
            }
        }

        let pty_id = self.resolve_or_hydrate_pane_pty(host, &win.window_label, &pane_id, &pane)?;
        let before_cursor = self
            .pty_manager
            .inspect_runtime(&pty_id)
            .map_or(pane.buffer_cursor, |r| r.buffer_cursor);
        self.mirror
            .record_ai_send_cursor(&pane_id, before_cursor, Utc::now().timestamp_millis());

        let cancel_guard = self.register_request_cancel(meta.mcp_request_id.as_deref());
        let (bytes_written, signal_sent) = self.write_send_input(&pty_id, params)?;
        let wait = match wait_spec {
            Some((until, pattern, timeout_secs)) => Some(self.wait_for_pane_condition(
                &pane_id,
                &until,
                pattern.as_deref(),
                Some(before_cursor),
                timeout_secs,
                cancel_guard.flag(),
            )?),
            None => None,
        };

        to_json_value(&OmniPaneSendResult {
            pane_id,
            pty_id,
            bytes_written,
            signal_sent,
            cursor: before_cursor,
            wait,
        })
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
    ) -> Result<u64, String> {
        self.wait_for_shell_init(pane_id, pty_id);
        let before_cursor = self
            .pty_manager
            .inspect_runtime(pty_id)
            .map_or(0, |r| r.buffer_cursor);
        self.mirror
            .record_ai_send_cursor(pane_id, before_cursor, Utc::now().timestamp_millis());

        let multiline = cmd.contains('\n') || cmd.contains('\r');
        let payload = encode_send_payload(cmd, multiline);
        self.pty_manager
            .write(pty_id, payload.as_bytes())
            .map_err(|e| format!("{:?}: {}", e.code, e.message))?;
        if submit {
            let delay = self.paste_submit_delay(payload.len(), multiline);
            if !delay.is_zero() {
                thread::sleep(delay);
            }
            self.pty_manager
                .write(pty_id, b"\r")
                .map_err(|e| format!("{:?}: {}", e.code, e.message))?;
        }
        Ok(before_cursor)
    }

    fn finalize_spawn_execution(
        &self,
        pane_id: &str,
        pty_id: Option<&str>,
        command: Option<&str>,
        submit: bool,
        wait_spec: Option<(String, Option<String>, u64)>,
        cancel: &AtomicBool,
    ) -> Result<Option<OmniPaneWaitResult>, String> {
        if let Some(cmd) = command {
            let active_pty_id = pty_id.ok_or_else(|| {
                format!("PANE_NOT_READY: Spawned pane `{pane_id}` did not attach a PTY in time")
            })?;
            let before_cursor = self.deliver_spawn_command(pane_id, active_pty_id, cmd, submit)?;
            return match wait_spec {
                Some((until, pattern, timeout_secs)) => Ok(Some(self.wait_for_pane_condition(
                    pane_id,
                    &until,
                    pattern.as_deref(),
                    Some(before_cursor),
                    timeout_secs,
                    cancel,
                )?)),
                None => Ok(None),
            };
        }
        if let Some((until, pattern, timeout_secs)) = wait_spec {
            if pty_id.is_none() {
                return Err(format!(
                    "PANE_NOT_READY: Spawned pane `{pane_id}` did not attach a PTY in time"
                ));
            }
            return Ok(Some(self.wait_for_pane_condition(
                pane_id,
                &until,
                pattern.as_deref(),
                Some(0),
                timeout_secs,
                cancel,
            )?));
        }
        Ok(None)
    }

    fn prepare_spawn_target(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
        command: Option<&str>,
    ) -> Result<(String, String), String> {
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
        let direction = non_empty_arg(params, "direction").unwrap_or_else(|| "horizontal".into());
        if !matches!(direction.as_str(), "horizontal" | "vertical") {
            return Err(format!(
                "INVALID_INPUT: Unsupported direction `{direction}`"
            ));
        }
        if let Some(cmd) = command {
            self.request_shell_exec_l2(host, &target, meta.caller_pane_id.as_deref(), Some(cmd))?;
        }
        Ok((target, direction))
    }

    pub(super) fn handle_pane_spawn(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let wait_spec = parse_wait_spec(params, "waitUntil")?;
        let command = non_empty_arg(params, "command");
        let (target, direction) =
            self.prepare_spawn_target(host, params, meta, command.as_deref())?;
        let preset_id = non_empty_arg(params, "presetId").unwrap_or_else(|| "shell".into());
        let role = non_empty_arg(params, "role");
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

        let initial_prompt = if command.is_some() {
            None
        } else {
            non_empty_arg(params, "initialPrompt")
        };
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
        let wait = self.finalize_spawn_execution(
            &pane_id,
            pty_id.as_deref(),
            command.as_deref(),
            opt_bool_default(params, "submit", true),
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
            wait,
        })
    }
}
