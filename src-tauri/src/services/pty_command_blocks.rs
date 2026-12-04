use std::collections::VecDeque;

use crate::contracts::OmniCommandBlock;

const MAX_COMMAND_BLOCKS: usize = 50;

#[derive(Debug, Clone)]
struct TrackedCommandBlock {
    block: OmniCommandBlock,
    trailing_partial: Option<String>,
}

#[derive(Default)]
pub struct CommandBlockTracker {
    completed: VecDeque<TrackedCommandBlock>,
    active: Option<OmniCommandBlock>,
}

impl CommandBlockTracker {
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
        self.active = Some(OmniCommandBlock {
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

    #[must_use]
    pub fn slice_latest_command(
        &self,
        ring_lines: &VecDeque<String>,
        total_emitted: u64,
        live_partial: Option<&str>,
        max_lines: usize,
    ) -> Option<(OmniCommandBlock, Vec<String>, u64, bool, usize)> {
        let total_buffered = ring_lines.len() + usize::from(live_partial.is_some());
        let ring_start = total_emitted.saturating_sub(ring_lines.len() as u64);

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

        Some((
            block,
            lines,
            end_cursor,
            start_truncated || cap_truncated,
            total_buffered,
        ))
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
