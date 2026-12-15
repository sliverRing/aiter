use std::collections::VecDeque;

const MAX_TUI_LOG_LINES: usize = 500;
const DEFAULT_SCREEN_SCROLLBACK: usize = 500;
// 主屏重绘后至少等待两屏普通换行，小窗口也保留短批次的滚动历史。
const MIN_PLAIN_LINES: usize = 64;
// 在 JS 安全整数范围内区分两种游标，避免重绘帧号与普通行号碰撞。
pub(super) const TUI_CURSOR_FLAG: u64 = 1 << 52;
const REV_BITS: u32 = 24;
const REV_MASK: u64 = (1u64 << REV_BITS) - 1;

fn pack_cursor(log_total: u64, live_rev: u64) -> u64 {
    TUI_CURSOR_FLAG | (log_total << REV_BITS) | (live_rev & REV_MASK)
}

fn unpack_cursor(cursor: u64) -> (u64, u64) {
    ((cursor & !TUI_CURSOR_FLAG) >> REV_BITS, cursor & REV_MASK)
}

fn contains_explicit_2d_tui_csi(raw: &[u8]) -> bool {
    let mut i = 0;
    while i + 2 < raw.len() {
        if raw[i] == 0x1b && raw[i + 1] == b'[' {
            let mut j = i + 2;
            let mut has_digit = false;
            let mut has_semicolon = false;
            let mut is_private = false;
            while j < raw.len() && (0x20..=0x3f).contains(&raw[j]) {
                let b = raw[j];
                if b == b'?' {
                    is_private = true;
                } else if b == b';' {
                    has_semicolon = true;
                } else if b.is_ascii_digit() {
                    has_digit = true;
                }
                j += 1;
            }
            if j < raw.len() && (0x40..=0x7e).contains(&raw[j]) {
                let final_byte = raw[j];
                let seq = &raw[i + 2..=j];
                if is_private
                    && (seq == b"?1049h" || seq == b"?1047h" || seq == b"?47h" || seq == b"?2026h")
                {
                    return true;
                }
                if final_byte == b'A'
                    || final_byte == b'B'
                    || (matches!(final_byte, b'H' | b'f') && has_semicolon && has_digit)
                {
                    return true;
                }
                i = j + 1;
                continue;
            }
        }
        i += 1;
    }
    false
}

/// Computes newly appended lines between two overlapping tail snapshots of scrollback.
fn diff_scrollback_tail(prev: &[String], curr: &[String]) -> Vec<String> {
    if curr.is_empty() {
        return Vec::new();
    }
    let max_overlap = prev.len().min(curr.len());
    for overlap in (1..=max_overlap).rev() {
        if prev[prev.len() - overlap..] == curr[..overlap] {
            return curr[overlap..].to_vec();
        }
    }
    curr.to_vec()
}

/// Detects lines genuinely scrolled off the top of a TUI region without scrollback history.
fn detect_scrolled_off_lines(prev: &[String], curr: &[String]) -> Vec<String> {
    if prev.len() < 2 || curr.is_empty() {
        return Vec::new();
    }
    let mut header = 0;
    while header < prev.len() && header < curr.len() && prev[header] == curr[header] {
        header += 1;
    }
    if header >= curr.len() || header >= prev.len() {
        return Vec::new();
    }
    for shift in 1..(prev.len() - header) {
        let idx = header + shift;
        if prev[idx] != curr[header] {
            continue;
        }
        let two_line_anchor =
            idx + 1 < prev.len() && header + 1 < curr.len() && prev[idx + 1] == curr[header + 1];
        let tail_single_anchor = idx + 1 == prev.len() && header + 1 < curr.len();
        if two_line_anchor || tail_single_anchor {
            return prev[header..idx].to_vec();
        }
    }
    Vec::new()
}

/// 2D terminal screen state backed by `vt100::Parser` for readable AI CLI / TUI inspection.
pub struct PtyScreenState {
    vt: vt100::Parser,
    tui_mode: bool,
    plain_lines: usize,
    last_visible_lines: Vec<String>,
    last_sb_tail: Vec<String>,
    tui_log: VecDeque<String>,
    log_total: u64,
    live_rev: u64,
}

impl PtyScreenState {
    #[must_use]
    pub fn with_size(rows: u16, cols: u16) -> Self {
        Self {
            vt: vt100::Parser::new(rows.max(1), cols.max(1), DEFAULT_SCREEN_SCROLLBACK),
            tui_mode: false,
            plain_lines: 0,
            last_visible_lines: Vec::new(),
            last_sb_tail: Vec::new(),
            tui_log: VecDeque::with_capacity(MAX_TUI_LOG_LINES),
            log_total: 0,
            live_rev: 0,
        }
    }

    #[must_use]
    pub fn is_tui_active(&self) -> bool {
        self.tui_mode
    }

    #[must_use]
    pub fn tui_cursor(&self) -> u64 {
        pack_cursor(self.log_total, self.live_rev)
    }

    pub fn resize(&mut self, rows: u16, cols: u16) {
        self.vt.set_size(rows.max(1), cols.max(1));
    }

    fn extract_visible_lines(&self) -> Vec<String> {
        let raw = self.vt.screen().contents();
        let mut lines: Vec<String> = raw
            .lines()
            .map(|l| l.trim_end().to_string())
            .filter(|l| !l.is_empty())
            .collect();
        while lines.last().is_some_and(String::is_empty) {
            lines.pop();
        }
        lines
    }

    fn read_recent_scrollback(&mut self) -> Vec<String> {
        let (rows_len, cols) = self.vt.screen().size();
        self.vt.set_scrollback(usize::MAX);
        let sb_len = self.vt.screen().scrollback();
        self.vt.set_scrollback(0);
        // Clamp offset <= rows_len so vt100::Grid::visible_rows never underflows `rows_len - scrollback_offset`.
        let page = sb_len.min(usize::from(rows_len));
        if page == 0 {
            return Vec::new();
        }
        self.vt.set_scrollback(page);
        let lines: Vec<String> = self
            .vt
            .screen()
            .rows(0, cols)
            .take(page)
            .map(|l| l.trim_end().to_string())
            .filter(|l| !l.is_empty())
            .collect();
        self.vt.set_scrollback(0);
        lines
    }

    fn push_log_lines(&mut self, lines: Vec<String>) -> usize {
        let count = lines.len();
        for line in lines {
            if self.tui_log.len() >= MAX_TUI_LOG_LINES {
                self.tui_log.pop_front();
            }
            self.tui_log.push_back(line);
            self.log_total = self.log_total.saturating_add(1);
        }
        count
    }

    fn process_chunk(&mut self, raw: &[u8], newlines: usize) -> bool {
        let was_tui = self.tui_mode;
        let was_alt = self.vt.screen().alternate_screen();
        let explicit_tui = contains_explicit_2d_tui_csi(raw);
        self.vt.process(raw);
        let now_alt = self.vt.screen().alternate_screen();

        if now_alt || explicit_tui {
            self.tui_mode = true;
            self.plain_lines = 0;
        } else if !was_tui {
            return true;
        } else {
            self.plain_lines += newlines;
            let rows = usize::from(self.vt.screen().size().0);
            if was_alt || self.plain_lines >= MIN_PLAIN_LINES.max(2 * rows) {
                self.tui_mode = false;
                self.last_visible_lines.clear();
                self.last_sb_tail.clear();
                self.tui_log.clear();
                self.live_rev = self.live_rev.saturating_add(1);
                return true;
            }
        }

        let mut sb_added = 0;
        if !now_alt {
            let curr_sb = self.read_recent_scrollback();
            let delta = diff_scrollback_tail(&self.last_sb_tail, &curr_sb);
            sb_added = self.push_log_lines(delta);
            if !curr_sb.is_empty() {
                self.last_sb_tail = curr_sb;
            }
        }

        let visible = self.extract_visible_lines();
        let mut scrolled_added = 0;
        if sb_added == 0 {
            let scrolled_off = detect_scrolled_off_lines(&self.last_visible_lines, &visible);
            scrolled_added = self.push_log_lines(scrolled_off);
        }
        let visible_changed = visible != self.last_visible_lines;
        if visible_changed {
            self.last_visible_lines = visible;
            self.live_rev = self.live_rev.saturating_add(1);
        }
        !was_tui || sb_added > 0 || scrolled_added > 0 || visible_changed
    }

    pub fn process_raw(&mut self, raw: &[u8]) -> bool {
        if raw.is_empty() {
            return false;
        }
        let max_newlines = (usize::from(self.vt.screen().size().0) / 2).max(1);
        let mut changed = false;
        let mut start = 0;
        let mut nl_count = 0;
        for (idx, &b) in raw.iter().enumerate() {
            if b == b'\n' {
                nl_count += 1;
                if nl_count >= max_newlines {
                    changed |= self.process_chunk(&raw[start..=idx], nl_count);
                    start = idx + 1;
                    nl_count = 0;
                }
            }
        }
        if start < raw.len() {
            changed |= self.process_chunk(&raw[start..], nl_count);
        }
        changed
    }

    #[must_use]
    pub fn tail(&self, count: usize) -> (Vec<String>, usize) {
        let total = self.tui_log.len() + self.last_visible_lines.len();
        if count == 0 || total == 0 {
            return (Vec::new(), total);
        }
        let mut all: Vec<String> = Vec::with_capacity(total);
        all.extend(self.tui_log.iter().cloned());
        all.extend(self.last_visible_lines.iter().cloned());
        let skip = total.saturating_sub(count);
        (all.into_iter().skip(skip).collect(), total)
    }

    #[must_use]
    pub fn tail_since(
        &self,
        tail_lines: usize,
        since_cursor: Option<u64>,
    ) -> (Vec<String>, u64, bool, usize) {
        let total_lines = self.tui_log.len() + self.last_visible_lines.len();
        let cur = self.tui_cursor();
        let Some(cursor) = since_cursor.filter(|c| *c == 0 || c & TUI_CURSOR_FLAG != 0) else {
            let (lines, total) = self.tail(tail_lines);
            return (lines, cur, false, total);
        };

        let (prev_log, prev_rev) = unpack_cursor(cursor);
        let cur_rev = self.live_rev & REV_MASK;
        if prev_log >= self.log_total && prev_rev == cur_rev {
            return (Vec::new(), cur, false, total_lines);
        }

        let log_len = self.tui_log.len();
        let log_start = self.log_total.saturating_sub(log_len as u64);
        let truncated = prev_log < log_start;
        if tail_lines == 0 {
            let has_more = truncated || prev_log < self.log_total || prev_rev != cur_rev;
            return (Vec::new(), cur, has_more, total_lines);
        }

        let base = prev_log.max(log_start);
        let off = usize::try_from(base.saturating_sub(log_start)).unwrap_or(log_len);
        let new_log: Vec<String> = self.tui_log.iter().skip(off).cloned().collect();
        if new_log.len() > tail_lines {
            let page: Vec<String> = new_log.into_iter().take(tail_lines).collect();
            let next = base.saturating_add(page.len() as u64);
            return (page, pack_cursor(next, prev_rev), true, total_lines);
        }

        let mut combined = new_log;
        if prev_rev != cur_rev || cursor == 0 {
            combined.extend(self.last_visible_lines.iter().cloned());
        }
        if combined.len() > tail_lines {
            let drop_front = combined.len() - tail_lines;
            combined.drain(..drop_front);
        }
        (combined, cur, truncated, total_lines)
    }
}

#[cfg(test)]
mod tests {
    use std::fmt::Write as _;

    use super::PtyScreenState;

    #[test]
    fn decodes_2d_tui_frames_and_tracks_incremental_cursor() {
        let mut screen = PtyScreenState::with_size(24, 80);
        screen.process_raw(
            b"\x1b[?1049h\x1b[1;1H>_ OpenAI Codex (v0.173.0)\x1b[3;1H> Run unit tests\x1b[5;1HWorking...",
        );
        assert!(screen.is_tui_active());

        let (visible, cur1, has_more, total) = screen.tail_since(20, None);
        assert_eq!(
            visible,
            vec![
                ">_ OpenAI Codex (v0.173.0)",
                "> Run unit tests",
                "Working..."
            ]
        );
        assert!(!has_more);
        assert_eq!(total, 3);

        // No change yields empty slice and unchanged cursor.
        let (unchanged, cur_same, more_same, _) = screen.tail_since(20, Some(cur1));
        assert_eq!(unchanged, Vec::<String>::new());
        assert_eq!(cur_same, cur1);
        assert!(!more_same);

        // Updating live screen returns current screen without bloating log.
        screen.process_raw(b"\x1b[1;1H>_ OpenAI Codex (v0.173.0)\x1b[5;1H\x1b[2KDone: receipt A17");
        let (delta, cur2, more2, total2) = screen.tail_since(20, Some(cur1));
        assert_eq!(
            delta,
            vec![
                ">_ OpenAI Codex (v0.173.0)",
                "> Run unit tests",
                "Done: receipt A17"
            ]
        );
        assert_ne!(cur2, cur1);
        assert!(!more2);
        assert_eq!(total2, 3);
    }

    #[test]
    fn spinner_redraws_do_not_pollute_tui_log() {
        let mut screen = PtyScreenState::with_size(24, 80);
        screen.process_raw(b"\x1b[?1049h\x1b[1;1HCodex Session\x1b[3;1HTask started");
        for sec in 1..=60 {
            let status = if sec % 7 == 0 {
                format!("Reconnecting... ({sec}/5)")
            } else {
                format!("Working ({sec}s \u{2022} esc to interrupt)")
            };
            let frame = format!("\x1b[5;1H\x1b[2K{status}");
            screen.process_raw(frame.as_bytes());
        }
        screen.process_raw(b"\x1b[5;1H\x1b[2KDone: receipt A17");

        let (lines, cur, has_more, total) = screen.tail_since(100, Some(0));
        assert!(!has_more);
        assert_eq!(total, 3);
        assert_eq!(
            lines,
            vec!["Codex Session", "Task started", "Done: receipt A17"]
        );
        assert!(!lines
            .iter()
            .any(|l| l.contains("Working (") || l.contains("Reconnecting...")));

        let (empty, cur_after, _, _) = screen.tail_since(100, Some(cur));
        assert_eq!(empty, Vec::<String>::new());
        assert_eq!(cur_after, cur);
    }

    #[test]
    fn scrolled_off_lines_recorded_in_primary_and_alt_screen() {
        // Primary screen inline TUI scrolling well past terminal height.
        let mut primary = PtyScreenState::with_size(10, 80);
        primary.process_raw(b"\x1b[1;1H\x1b[2JInline header\r\n");
        let mut batch = String::new();
        for i in 1..=35 {
            let _ = write!(batch, "primary-line-{i:02}\r\n");
        }
        primary.process_raw(batch.as_bytes());
        assert!(primary.is_tui_active());
        let (p_lines, p_cur, _, _) = primary.tail_since(100, Some(0));
        assert!(p_lines.iter().any(|l| l == "primary-line-01"));
        assert!(p_lines.iter().any(|l| l == "primary-line-35"));
        let (p_empty, _, _, _) = primary.tail_since(100, Some(p_cur));
        assert_eq!(p_empty, Vec::<String>::new());

        // Alternate screen scrolling emits scrolled-off top lines once without duplicates.
        let mut alt = PtyScreenState::with_size(5, 80);
        alt.process_raw(b"\x1b[?1049h\x1b[1;1HL1\x1b[2;1HL2\x1b[3;1HL3\x1b[4;1HL4\x1b[5;1HL5");
        let (_, c1, _, _) = alt.tail_since(20, None);
        alt.process_raw(b"\x1b[1;1HL3\x1b[2;1HL4\x1b[3;1HL5\x1b[4;1HL6\x1b[5;1HL7");
        let (delta, _, _, total) = alt.tail_since(20, Some(c1));
        assert_eq!(delta, vec!["L1", "L2", "L3", "L4", "L5", "L6", "L7"]);
        assert_eq!(total, 7);
    }

    #[test]
    fn primary_redraw_expires_only_after_sustained_plain_output() {
        let page = b"log\r\n".repeat(24);
        for prefix in [
            b"\x1b[A".as_slice(),
            b"\x1b[B",
            b"\x1b[?2026hframe\x1b[?2026l",
        ] {
            let mut screen = PtyScreenState::with_size(24, 80);
            for _ in 0..5 {
                screen.process_raw(prefix);
                screen.process_raw(&page);
                assert!(screen.is_tui_active());
            }
            for _ in 0..64 {
                screen.process_raw(b"log\r\n");
            }
            assert!(!screen.is_tui_active());
            assert_eq!(screen.tail(10).0, Vec::<String>::new());
        }
        let mut screen = PtyScreenState::with_size(24, 80);
        screen.process_raw(b"\x1b[?1049h");
        screen.process_raw(&page.repeat(10));
        assert!(screen.is_tui_active());
        screen.process_raw(b"\x1b[?1049l");
        assert!(!screen.is_tui_active());
    }

    #[test]
    fn leaves_plain_shell_output_outside_tui_mode() {
        let mut screen = PtyScreenState::with_size(24, 80);
        screen.process_raw(b"\x1b[32mok\x1b[0m\r\n\x1b[H\x1b[2J$ ");
        assert!(!screen.is_tui_active());
    }
}
