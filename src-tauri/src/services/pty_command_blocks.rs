use std::collections::VecDeque;

use crate::contracts::OmniCommandBlock;
use crate::services::pty_runner::PtyStreamState;

const MAX_COMMAND_BLOCKS: usize = 50;
const MAX_PENDING_COMMAND_IDS: usize = 32;

#[derive(Debug, Clone)]
struct TrackedCommandBlock {
    block: OmniCommandBlock,
    trailing_partial: Option<String>,
}

#[derive(Debug, Clone)]
struct PendingCommandEntry {
    command_id: String,
    expected_cmdline: Option<String>,
}

#[derive(Default)]
pub struct CommandBlockTracker {
    completed: VecDeque<TrackedCommandBlock>,
    active: Option<OmniCommandBlock>,
    pending_ids: VecDeque<PendingCommandEntry>,
    next_auto_seq: u64,
}

fn normalize_cmd_match(raw: &str) -> String {
    raw.replace("\r\n", "\n").trim().to_string()
}

fn matches_command_start(expected: &str, started: &str) -> bool {
    let exp = normalize_cmd_match(expected);
    let act = normalize_cmd_match(started);
    if exp.is_empty() || act.is_empty() {
        return false;
    }
    if exp == act || exp.lines().next().map(str::trim) == Some(act.as_str()) {
        return true;
    }
    if let Some(rest) = exp.strip_prefix(&act) {
        let rest_trimmed = rest.trim_start();
        if rest.is_empty()
            || rest.starts_with('\n')
            || ["&&", "||", "|", ";", "&", "#"]
                .iter()
                .any(|delim| rest_trimmed.starts_with(delim))
        {
            return true;
        }
    }
    act.len() >= 256 && exp.starts_with(&act)
}

#[derive(Debug, Clone)]
pub enum CommandBlockLookup {
    Found {
        command: OmniCommandBlock,
        lines: Vec<String>,
        next_cursor: u64,
        truncated: bool,
        total_buffered: usize,
    },
    Pending,
    NotFound,
}

impl CommandBlockTracker {
    pub fn enqueue_command_id(&mut self, command_id: String, expected_cmdline: Option<String>) {
        let clean_cmd = expected_cmdline
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        if self.pending_ids.len() >= MAX_PENDING_COMMAND_IDS {
            self.pending_ids.pop_front();
        }
        self.pending_ids.push_back(PendingCommandEntry {
            command_id,
            expected_cmdline: clean_cmd,
        });
    }

    pub fn remove_pending_command_id(&mut self, command_id: &str) {
        if let Some(pos) = self
            .pending_ids
            .iter()
            .position(|entry| entry.command_id == command_id)
        {
            self.pending_ids.remove(pos);
        }
    }

    #[must_use]
    pub fn has_pending_command_id(&self, command_id: &str) -> bool {
        self.pending_ids
            .iter()
            .any(|entry| entry.command_id == command_id)
    }

    fn take_command_id_for_start(&mut self, cmdline: Option<&str>) -> String {
        let started = cmdline.map(normalize_cmd_match).filter(|s| !s.is_empty());
        let picked = match started {
            Some(ref s) => self
                .pending_ids
                .iter()
                .position(|e| {
                    e.expected_cmdline
                        .as_deref()
                        .is_some_and(|exp| normalize_cmd_match(exp) == *s)
                })
                .or_else(|| {
                    self.pending_ids.iter().position(|e| {
                        e.expected_cmdline
                            .as_deref()
                            .is_some_and(|exp| matches_command_start(exp, s))
                    })
                })
                .or_else(|| {
                    self.pending_ids
                        .iter()
                        .position(|e| e.expected_cmdline.is_none())
                })
                .and_then(|idx| self.pending_ids.remove(idx)),
            None => self.pending_ids.pop_front(),
        };
        if let Some(entry) = picked {
            return entry.command_id;
        }
        self.next_auto_seq = self.next_auto_seq.saturating_add(1);
        format!("cmd-auto-{}", self.next_auto_seq)
    }

    pub fn on_command_start(&mut self, cmdline: Option<String>, cursor: u64, now_ms: i64) {
        if let Some(mut prev) = self.active.take() {
            prev.running = false;
            prev.end_cursor = Some(cursor);
            prev.finished_at_ms = Some(now_ms);
            prev.duration_ms = u64::try_from(now_ms.saturating_sub(prev.started_at_ms)).ok();
            self.push_completed(TrackedCommandBlock {
                block: prev,
                trailing_partial: None,
            });
        }
        let command_id = self.take_command_id_for_start(cmdline.as_deref());
        self.active = Some(OmniCommandBlock {
            command_id: Some(command_id),
            cmdline,
            exit_code: None,
            running: true,
            start_cursor: cursor,
            end_cursor: None,
            started_at_ms: now_ms,
            finished_at_ms: None,
            duration_ms: None,
        });
    }

    pub fn on_command_end(
        &mut self,
        exit_code: Option<i32>,
        cursor: u64,
        trailing_partial: Option<String>,
        now_ms: i64,
    ) {
        let Some(mut block) = self.active.take() else {
            return;
        };
        block.running = false;
        block.exit_code = exit_code;
        block.end_cursor = Some(cursor);
        block.finished_at_ms = Some(now_ms);
        block.duration_ms = u64::try_from(now_ms.saturating_sub(block.started_at_ms)).ok();
        self.push_completed(TrackedCommandBlock {
            block,
            trailing_partial: trailing_partial.filter(|s| !s.is_empty()),
        });
    }

    fn push_completed(&mut self, entry: TrackedCommandBlock) {
        if self.completed.len() >= MAX_COMMAND_BLOCKS {
            self.completed.pop_front();
        }
        self.completed.push_back(entry);
    }

    #[must_use]
    pub fn recent_blocks(&self, limit: usize) -> Vec<OmniCommandBlock> {
        if limit == 0 {
            return Vec::new();
        }
        let has_active = usize::from(self.active.is_some());
        let comp_cap = limit.saturating_sub(has_active);
        let skip = self.completed.len().saturating_sub(comp_cap);
        let mut out: Vec<OmniCommandBlock> = self
            .completed
            .iter()
            .skip(skip)
            .map(|entry| entry.block.clone())
            .collect();
        if let Some(ref active) = self.active {
            if out.len() < limit {
                out.push(active.clone());
            }
        }
        out
    }

    fn slice_block(
        block: OmniCommandBlock,
        end_cursor: u64,
        tail_line: Option<String>,
        ring_lines: &VecDeque<String>,
        total_emitted: u64,
        live_partial: Option<&str>,
        max_lines: usize,
    ) -> (OmniCommandBlock, Vec<String>, u64, bool, usize) {
        let total_buffered = ring_lines.len() + usize::from(live_partial.is_some());
        let ring_start = total_emitted.saturating_sub(ring_lines.len() as u64);

        let start = block.start_cursor.max(ring_start);
        let start_truncated = block.start_cursor < ring_start;
        let off = usize::try_from(start.saturating_sub(ring_start)).unwrap_or(ring_lines.len());
        let take_count = if end_cursor > start {
            usize::try_from(end_cursor.saturating_sub(start)).unwrap_or(ring_lines.len())
        } else {
            0
        };
        let mut lines: Vec<String> = ring_lines
            .iter()
            .skip(off)
            .take(take_count)
            .cloned()
            .collect();
        if let Some(extra) = tail_line.filter(|s| !s.is_empty()) {
            lines.push(extra);
        }

        let mut cap_truncated = false;
        if max_lines > 0 && lines.len() > max_lines {
            let drop_count = lines.len().saturating_sub(max_lines);
            lines.drain(0..drop_count);
            cap_truncated = true;
        } else if max_lines == 0 {
            cap_truncated = !lines.is_empty();
            lines.clear();
        }

        (
            block,
            lines,
            end_cursor,
            start_truncated || cap_truncated,
            total_buffered,
        )
    }

    #[must_use]
    pub fn slice_latest_command(
        &self,
        ring_lines: &VecDeque<String>,
        total_emitted: u64,
        live_partial: Option<&str>,
        max_lines: usize,
    ) -> Option<(OmniCommandBlock, Vec<String>, u64, bool, usize)> {
        let (block, end_cursor, tail_line) = if let Some(ref active) = self.active {
            (
                active.clone(),
                total_emitted,
                live_partial.map(str::to_string),
            )
        } else {
            let last = self.completed.back()?;
            let end = last
                .block
                .end_cursor
                .unwrap_or(total_emitted)
                .min(total_emitted);
            (last.block.clone(), end, last.trailing_partial.clone())
        };
        Some(Self::slice_block(
            block,
            end_cursor,
            tail_line,
            ring_lines,
            total_emitted,
            live_partial,
            max_lines,
        ))
    }

    #[must_use]
    pub fn slice_command_by_id(
        &self,
        command_id: &str,
        ring_lines: &VecDeque<String>,
        total_emitted: u64,
        live_partial: Option<&str>,
        max_lines: usize,
    ) -> Option<(OmniCommandBlock, Vec<String>, u64, bool, usize)> {
        if let Some(ref active) = self.active {
            if active.command_id.as_deref() == Some(command_id) {
                return Some(Self::slice_block(
                    active.clone(),
                    total_emitted,
                    live_partial.map(str::to_string),
                    ring_lines,
                    total_emitted,
                    live_partial,
                    max_lines,
                ));
            }
        }
        let found = self
            .completed
            .iter()
            .rev()
            .find(|entry| entry.block.command_id.as_deref() == Some(command_id))?;
        let end = found
            .block
            .end_cursor
            .unwrap_or(total_emitted)
            .min(total_emitted);
        Some(Self::slice_block(
            found.block.clone(),
            end,
            found.trailing_partial.clone(),
            ring_lines,
            total_emitted,
            live_partial,
            max_lines,
        ))
    }
}

impl PtyStreamState {
    pub fn enqueue_command_id(&self, command_id: String, expected_cmdline: Option<String>) {
        if let Ok(mut ring) = self.ring.lock() {
            ring.commands
                .enqueue_command_id(command_id, expected_cmdline);
        }
    }

    pub fn remove_pending_command_id(&self, command_id: &str) {
        if let Ok(mut ring) = self.ring.lock() {
            ring.commands.remove_pending_command_id(command_id);
        }
    }

    #[must_use]
    pub fn has_pending_command_id(&self, command_id: &str) -> bool {
        self.ring
            .lock()
            .is_ok_and(|ring| ring.commands.has_pending_command_id(command_id))
    }

    pub fn read_last_command(
        &self,
        max_lines: usize,
    ) -> Option<(OmniCommandBlock, Vec<String>, u64, bool, usize)> {
        let partial = self.partial.lock().ok()?;
        let ring = self.ring.lock().ok()?;
        let live_partial = (!partial.is_empty()).then(|| partial.to_string_line());
        ring.commands.slice_latest_command(
            &ring.lines,
            ring.total_lines_emitted,
            live_partial.as_deref(),
            max_lines,
        )
    }

    pub fn read_command_by_id(
        &self,
        command_id: &str,
        max_lines: usize,
    ) -> Option<(OmniCommandBlock, Vec<String>, u64, bool, usize)> {
        let partial = self.partial.lock().ok()?;
        let ring = self.ring.lock().ok()?;
        let live_partial = (!partial.is_empty()).then(|| partial.to_string_line());
        ring.commands.slice_command_by_id(
            command_id,
            &ring.lines,
            ring.total_lines_emitted,
            live_partial.as_deref(),
            max_lines,
        )
    }

    #[must_use]
    pub fn lookup_command_by_id(&self, command_id: &str, max_lines: usize) -> CommandBlockLookup {
        let Ok(partial) = self.partial.lock() else {
            return CommandBlockLookup::NotFound;
        };
        let Ok(ring) = self.ring.lock() else {
            return CommandBlockLookup::NotFound;
        };
        let live_partial = (!partial.is_empty()).then(|| partial.to_string_line());
        if let Some((command, lines, next_cursor, truncated, total_buffered)) =
            ring.commands.slice_command_by_id(
                command_id,
                &ring.lines,
                ring.total_lines_emitted,
                live_partial.as_deref(),
                max_lines,
            )
        {
            return CommandBlockLookup::Found {
                command,
                lines,
                next_cursor,
                truncated,
                total_buffered,
            };
        }
        if ring.commands.has_pending_command_id(command_id) {
            CommandBlockLookup::Pending
        } else {
            CommandBlockLookup::NotFound
        }
    }

    pub fn recent_commands(&self, limit: usize) -> Vec<OmniCommandBlock> {
        self.ring
            .lock()
            .map_or_else(|_| Vec::new(), |ring| ring.commands.recent_blocks(limit))
    }
}

#[must_use]
pub fn filter_grep_with_context(
    lines: Vec<String>,
    needle: Option<&str>,
    context_lines: usize,
) -> Vec<String> {
    let Some(needle) = needle.map(str::trim).filter(|s| !s.is_empty()) else {
        return lines;
    };
    if context_lines == 0 {
        return lines.into_iter().filter(|l| l.contains(needle)).collect();
    }
    let Some(last_idx) = lines.len().checked_sub(1) else {
        return Vec::new();
    };
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for (idx, line) in lines.iter().enumerate() {
        if !line.contains(needle) {
            continue;
        }
        let start = idx.saturating_sub(context_lines);
        let end = idx.saturating_add(context_lines).min(last_idx);
        if let Some(prev) = ranges.last_mut() {
            if start <= prev.1.saturating_add(1) {
                prev.1 = prev.1.max(end);
                continue;
            }
        }
        ranges.push((start, end));
    }
    let mut out = Vec::new();
    for (group_idx, (start, end)) in ranges.into_iter().enumerate() {
        if group_idx > 0 {
            out.push("--".to_string());
        }
        out.extend(lines[start..=end].iter().cloned());
    }
    out
}
