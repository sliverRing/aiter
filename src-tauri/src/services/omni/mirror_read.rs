use std::sync::OnceLock;

use regex::Regex;

use crate::contracts::{OmniCommandBlock, OmniPaneReadResult};
use crate::error::{AppError, ErrorCode};
use crate::services::history::redact::redact_secrets;
use crate::services::pty_command_blocks::filter_grep_with_context;
use crate::services::pty_service::PtyManager;

use super::mirror::WorkspaceMirrorRegistry;

static PROMPT_SECRET_RE: OnceLock<Option<Regex>> = OnceLock::new();

#[derive(Debug, Clone, Copy, Default)]
pub struct PaneReadQuery<'a> {
    pub tail_lines: usize,
    pub since_cursor: Option<u64>,
    pub grep: Option<&'a str>,
    pub context_lines: usize,
    pub last_command: bool,
    pub recent_commands: usize,
    pub command_id: Option<&'a str>,
}

pub(super) fn redact_pane_line(line: &str) -> String {
    let mut out = redact_secrets(line);
    let prompt_re = PROMPT_SECRET_RE.get_or_init(|| {
        Regex::new(r"(?i)(?:password|passphrase|passcode|pin)(?:\s+for\s+[^:]+)?\s*:\s*\S+").ok()
    });
    if let Some(re) = prompt_re.as_ref() {
        out = re
            .replace_all(&out, |caps: &regex::Captures<'_>| {
                let matched = caps.get(0).map_or("", |m| m.as_str());
                matched.find(':').map_or_else(
                    || "[REDACTED]".to_string(),
                    |colon| format!("{}: [REDACTED]", &matched[..colon]),
                )
            })
            .into_owned();
    }
    out
}

pub(super) fn redact_command_block(mut block: OmniCommandBlock) -> OmniCommandBlock {
    block.cmdline = block.cmdline.map(|c| redact_pane_line(&c));
    block
}

impl WorkspaceMirrorRegistry {
    pub fn read_pane_buffer(
        &self,
        pty_manager: &dyn PtyManager,
        pane_id: &str,
        tail_lines: usize,
        since_cursor: Option<u64>,
        grep: Option<&str>,
    ) -> Result<OmniPaneReadResult, AppError> {
        self.read_pane_buffer_with_query(
            pty_manager,
            pane_id,
            &PaneReadQuery {
                tail_lines,
                since_cursor,
                grep,
                context_lines: 0,
                last_command: false,
                recent_commands: 0,
                command_id: None,
            },
        )
    }

    pub fn read_pane_buffer_with_query(
        &self,
        pty_manager: &dyn PtyManager,
        pane_id: &str,
        query: &PaneReadQuery<'_>,
    ) -> Result<OmniPaneReadResult, AppError> {
        let pty_id = {
            let guard = self
                .inner
                .read()
                .map_err(|_| AppError::new(ErrorCode::InternalError, "Mirror lock poisoned"))?;
            guard
                .windows
                .values()
                .flat_map(|w| w.panes.iter())
                .find(|p| p.pane_id == pane_id)
                .and_then(|p| p.pty_id.clone())
        }
        .ok_or_else(|| {
            AppError::new(
                ErrorCode::PtyNotFound,
                format!("No active PTY attached to pane {pane_id}"),
            )
        })?;

        let recent_commands: Vec<OmniCommandBlock> = if query.recent_commands > 0 {
            pty_manager
                .recent_commands(&pty_id, query.recent_commands)?
                .into_iter()
                .map(redact_command_block)
                .collect()
        } else {
            Vec::new()
        };

        if let Some(cid) = query.command_id.map(str::trim).filter(|s| !s.is_empty()) {
            let cmd_slice = pty_manager
                .read_command_by_id(&pty_id, cid, query.tail_lines)?
                .ok_or_else(|| {
                    AppError::new(
                        ErrorCode::InvalidInput,
                        format!(
                            "COMMAND_NOT_FOUND: Command `{cid}` was not found in pane `{pane_id}`"
                        ),
                    )
                })?;
            let redacted: Vec<String> = cmd_slice
                .lines
                .into_iter()
                .map(|line| redact_pane_line(&line))
                .collect();
            let lines = filter_grep_with_context(redacted, query.grep, query.context_lines);
            return Ok(OmniPaneReadResult {
                pane_id: pane_id.to_string(),
                pty_id: cmd_slice.pty_id,
                lines,
                next_cursor: cmd_slice.next_cursor,
                truncated: cmd_slice.truncated,
                total_buffered: cmd_slice.total_buffered,
                command: Some(redact_command_block(cmd_slice.command)),
                recent_commands,
            });
        }

        if query.last_command {
            if let Some(cmd_slice) = pty_manager.read_last_command(&pty_id, query.tail_lines)? {
                let redacted: Vec<String> = cmd_slice
                    .lines
                    .into_iter()
                    .map(|line| redact_pane_line(&line))
                    .collect();
                let lines = filter_grep_with_context(redacted, query.grep, query.context_lines);
                return Ok(OmniPaneReadResult {
                    pane_id: pane_id.to_string(),
                    pty_id: cmd_slice.pty_id,
                    lines,
                    next_cursor: cmd_slice.next_cursor,
                    truncated: cmd_slice.truncated,
                    total_buffered: cmd_slice.total_buffered,
                    command: Some(redact_command_block(cmd_slice.command)),
                    recent_commands,
                });
            }
        }

        let slice = pty_manager.read_lines_since(&pty_id, query.tail_lines, query.since_cursor)?;
        let redacted: Vec<String> = slice
            .lines
            .into_iter()
            .map(|line| redact_pane_line(&line))
            .collect();
        let lines = filter_grep_with_context(redacted, query.grep, query.context_lines);

        Ok(OmniPaneReadResult {
            pane_id: pane_id.to_string(),
            pty_id: slice.pty_id,
            lines,
            next_cursor: slice.next_cursor,
            truncated: slice.truncated,
            total_buffered: slice.total_buffered,
            command: None,
            recent_commands,
        })
    }
}
