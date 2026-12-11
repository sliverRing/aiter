use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use chrono::Utc;
use regex::Regex;
use serde_json::Value;

use crate::contracts::{OmniCommandBlock, OmniPaneSnapshot, OmniPaneWaitResult, PaneStatus};
use crate::error::ErrorCode;
use crate::services::pty_service::PtyCommandLookup;

use super::dispatcher::{
    non_empty_arg, require_non_empty_arg, to_json_value, OmniDispatcher, OmniHostBridge,
    OmniRequestMeta, DEFAULT_WAIT_SECS, MAX_WAIT_SECS, WAIT_POLL_INTERVAL,
};
use super::mirror_read::{redact_command_block, redact_pane_line};

#[derive(Clone, Copy)]
pub(super) struct PaneWaitParams<'a> {
    pub until: &'a str,
    pub pattern: Option<&'a str>,
    pub command_id: Option<&'a str>,
    pub since_cursor: Option<u64>,
    pub timeout_secs: u64,
    pub cancel: &'a AtomicBool,
}

pub(super) fn parse_timeout_secs(params: &Value) -> u64 {
    params
        .get("timeoutSec")
        .and_then(Value::as_u64)
        .map_or(DEFAULT_WAIT_SECS, |s| s.clamp(1, MAX_WAIT_SECS))
}

pub(super) fn parse_wait_spec(
    params: &Value,
    until_key: &str,
) -> Result<Option<(String, Option<String>, u64)>, String> {
    let until_raw = non_empty_arg(params, until_key);
    let pattern_raw = non_empty_arg(params, "pattern");
    if until_raw.is_none() && pattern_raw.is_none() {
        return Ok(None);
    }
    let until = until_raw.unwrap_or_else(|| "pattern".to_string());
    if !matches!(
        until.as_str(),
        "idle" | "waiting" | "exited" | "pattern" | "command"
    ) {
        return Err(format!("INVALID_INPUT: Unsupported wait target `{until}`"));
    }
    if until == "pattern" && pattern_raw.is_none() {
        return Err("INVALID_INPUT: `pattern` is required when `until` is `pattern`".to_string());
    }
    Ok(Some((until, pattern_raw, parse_timeout_secs(params))))
}

impl OmniDispatcher {
    fn poll_command_completion(
        &self,
        pane_id: &str,
        command_id: &str,
        pane_opt: Option<&OmniPaneSnapshot>,
        tracked_cmd: &mut Option<OmniCommandBlock>,
    ) -> Result<Option<OmniPaneWaitResult>, String> {
        let Some(pty_id) = pane_opt.and_then(|p| p.pty_id.as_deref()) else {
            return Ok(None);
        };
        let exited_result = || OmniPaneWaitResult {
            pane_id: pane_id.to_string(),
            matched: false,
            timed_out: false,
            status: PaneStatus::Exited,
            exit_code: pane_opt.and_then(|p| p.exit_code),
            last_command_exit_code: pane_opt.and_then(|p| p.last_command_exit_code),
            matched_line: None,
            next_cursor: pane_opt.map_or(0, |p| p.buffer_cursor),
            tail_lines: Vec::new(),
            command_id: Some(command_id.to_string()),
            command: tracked_cmd.clone(),
        };
        let lookup = match self
            .pty_manager
            .lookup_command_by_id(pty_id, command_id, 200)
        {
            Ok(lookup) => lookup,
            Err(err) if err.code == ErrorCode::PtyNotFound => return Ok(Some(exited_result())),
            Err(err) => return Err(format!("{:?}: {}", err.code, err.message)),
        };
        match lookup {
            PtyCommandLookup::Found(slice) => {
                let redacted_cmd = redact_command_block(slice.command.clone());
                *tracked_cmd = Some(redacted_cmd.clone());
                if !slice.command.running {
                    let skip = slice.lines.len().saturating_sub(20);
                    let tail_lines: Vec<String> = slice
                        .lines
                        .into_iter()
                        .skip(skip)
                        .map(|l| redact_pane_line(&l))
                        .collect();
                    let runtime_dead = self
                        .pty_manager
                        .inspect_runtime(pty_id)
                        .is_some_and(|rt| rt.status == PaneStatus::Exited);
                    let final_status = if runtime_dead {
                        PaneStatus::Exited
                    } else {
                        pane_opt.map_or(PaneStatus::Exited, |p| p.status)
                    };
                    return Ok(Some(OmniPaneWaitResult {
                        pane_id: pane_id.to_string(),
                        matched: true,
                        timed_out: false,
                        status: final_status,
                        exit_code: pane_opt.and_then(|p| p.exit_code),
                        last_command_exit_code: redacted_cmd.exit_code,
                        matched_line: None,
                        next_cursor: slice.next_cursor,
                        tail_lines,
                        command_id: Some(command_id.to_string()),
                        command: Some(redacted_cmd),
                    }));
                }
                Ok(None)
            }
            PtyCommandLookup::Pending => Ok(None),
            PtyCommandLookup::NotFound => {
                let pane_alive = pane_opt.is_some_and(|p| p.status != PaneStatus::Exited)
                    && !self
                        .pty_manager
                        .inspect_runtime(pty_id)
                        .is_some_and(|rt| rt.status == PaneStatus::Exited);
                if pane_alive {
                    return Err(format!(
                        "COMMAND_NOT_FOUND: Command `{command_id}` was not found in pane `{pane_id}`"
                    ));
                }
                Ok(Some(exited_result()))
            }
        }
    }

    fn resolve_initial_wait_cursor(
        &self,
        pane_id: &str,
        params: &PaneWaitParams<'_>,
        initial_pane: &OmniPaneSnapshot,
    ) -> u64 {
        let default_cursor = if params.until == "pattern" {
            self.mirror
                .recent_ai_send_cursor(pane_id, Utc::now().timestamp_millis(), 15_000)
                .unwrap_or(initial_pane.buffer_cursor)
        } else {
            initial_pane.buffer_cursor
        };
        params.since_cursor.unwrap_or(default_cursor)
    }

    pub(super) fn wait_for_pane_condition(
        &self,
        pane_id: &str,
        params: PaneWaitParams<'_>,
    ) -> Result<OmniPaneWaitResult, String> {
        let regex = params.pattern.and_then(|p| Regex::new(p).ok());
        let (_, initial_pane) = self
            .find_pane_snapshot(pane_id)
            .ok_or_else(|| format!("PANE_NOT_FOUND: Pane `{pane_id}` does not exist"))?;
        let mut cursor = self.resolve_initial_wait_cursor(pane_id, &params, &initial_pane);
        let deadline = Instant::now() + Duration::from_secs(params.timeout_secs);
        let mut tracked_cmd: Option<OmniCommandBlock> = None;

        loop {
            if params.cancel.load(Ordering::Acquire) {
                return Err("CANCELLED: Request cancelled by caller".to_string());
            }
            let pane_opt = self.find_pane_snapshot(pane_id).map(|(_, p)| p);
            let mut matched_line: Option<String> = None;

            if params.until == "command" {
                let cid = params.command_id.ok_or_else(|| {
                    "INVALID_INPUT: `commandId` is required when `until` is `command`".to_string()
                })?;
                if let Some(done) =
                    self.poll_command_completion(pane_id, cid, pane_opt.as_ref(), &mut tracked_cmd)?
                {
                    return Ok(done);
                }
            } else if pane_opt.as_ref().is_some_and(|p| p.pty_id.is_some()) {
                if let Ok(slice) = self.mirror.read_pane_buffer(
                    self.pty_manager.as_ref(),
                    pane_id,
                    200,
                    Some(cursor),
                    None,
                ) {
                    cursor = slice.next_cursor;
                    if let Some(needle) = params.pattern {
                        matched_line = slice.lines.into_iter().find(|line| {
                            regex
                                .as_ref()
                                .map_or_else(|| line.contains(needle), |re| re.is_match(line))
                        });
                    }
                }
            }

            let runtime_dead = pane_opt
                .as_ref()
                .and_then(|p| p.pty_id.as_deref())
                .is_some_and(|id| {
                    self.pty_manager
                        .inspect_runtime(id)
                        .is_some_and(|rt| rt.status == PaneStatus::Exited)
                });
            let pane_exited = pane_opt
                .as_ref()
                .is_none_or(|p| p.status == PaneStatus::Exited || runtime_dead);

            let matched = match (params.until, pane_opt.as_ref()) {
                ("pattern", _) => matched_line.is_some(),
                ("exited", None) => true,
                ("exited", Some(p)) => pane_exited || p.pty_id.is_none(),
                ("waiting", Some(p)) => {
                    matches!(p.status, PaneStatus::Waiting | PaneStatus::Attention)
                }
                ("idle", Some(p)) => matches!(p.status, PaneStatus::Idle | PaneStatus::Waiting),
                _ => false,
            };

            let exited_early = params.until != "exited" && !matched && pane_exited;

            if matched
                || exited_early
                || Instant::now() >= deadline
                || self.stop.load(Ordering::Acquire)
            {
                let tail_lines = self
                    .mirror
                    .read_pane_buffer(self.pty_manager.as_ref(), pane_id, 20, None, None)
                    .map_or_default(|r| r.lines);
                let final_status = if pane_exited {
                    PaneStatus::Exited
                } else {
                    pane_opt.as_ref().map_or(PaneStatus::Exited, |p| p.status)
                };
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
                    command_id: params.command_id.map(str::to_string),
                    command: tracked_cmd,
                });
            }

            let remaining = deadline.saturating_duration_since(Instant::now());
            thread::sleep(remaining.min(WAIT_POLL_INTERVAL));
        }
    }

    pub(super) fn handle_pane_wait(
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
            return Err("PROD_PANE_LOCKED: Production pane cannot be waited on by AI".to_string());
        }
        self.ensure_same_window(host, &win.window_label, meta, Some(&pane_id), "wait pane")?;
        let command_id = non_empty_arg(params, "commandId");
        let (until, pattern_raw, timeout_secs) = match parse_wait_spec(params, "until")? {
            Some(spec) => spec,
            None => (
                if command_id.is_some() {
                    "command"
                } else {
                    "idle"
                }
                .to_string(),
                None,
                parse_timeout_secs(params),
            ),
        };
        if until == "command" && command_id.is_none() {
            return Err(
                "INVALID_INPUT: `commandId` is required when `until` is `command`".to_string(),
            );
        }
        let since_cursor = params.get("sinceCursor").and_then(Value::as_u64);
        let _wait_guard = self.acquire_blocking_wait()?;
        let cancel_guard = self.register_request_cancel(meta.mcp_request_id.as_deref());
        let result = self.wait_for_pane_condition(
            &pane_id,
            PaneWaitParams {
                until: &until,
                pattern: pattern_raw.as_deref(),
                command_id: command_id.as_deref(),
                since_cursor,
                timeout_secs,
                cancel: cancel_guard.flag(),
            },
        )?;
        to_json_value(&result)
    }
}
