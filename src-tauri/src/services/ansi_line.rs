#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TerminalLineOp {
    Text(char),
    CarriageReturn,
    Newline,
    CursorLeft(usize),
    CursorRight(usize),
    CursorCol(usize),
    EraseToEnd,
    EraseToStart,
    EraseLine,
    DeleteChars(usize),
    EraseChars(usize),
    CommandStart { cmdline: Option<String> },
    CommandEnd { exit_code: Option<i32> },
}

pub const MAX_VIRTUAL_LINE_COLS: usize = 4_096;

#[must_use]
fn char_display_width(ch: char) -> usize {
    if matches!(
        ch,
        '\u{1100}'..='\u{115F}'
            | '\u{231A}'..='\u{231B}'
            | '\u{2329}'..='\u{232A}'
            | '\u{23E9}'..='\u{23F3}'
            | '\u{23F8}'..='\u{23FA}'
            | '\u{2E80}'..='\u{303E}'
            | '\u{3041}'..='\u{33FF}'
            | '\u{3400}'..='\u{4DBF}'
            | '\u{4E00}'..='\u{9FFF}'
            | '\u{A000}'..='\u{A4CF}'
            | '\u{AC00}'..='\u{D7A3}'
            | '\u{F900}'..='\u{FAFF}'
            | '\u{FE10}'..='\u{FE1F}'
            | '\u{FE30}'..='\u{FE6F}'
            | '\u{FF01}'..='\u{FF60}'
            | '\u{FFE0}'..='\u{FFE6}'
            | '\u{1F300}'..='\u{1FAFF}'
            | '\u{20000}'..='\u{3FFFF}'
    ) {
        2
    } else {
        1
    }
}

fn clear_wide_cell_pair(cells: &mut [Option<char>], col: usize) {
    if col >= cells.len() {
        return;
    }
    if cells[col].is_none() {
        cells[col] = Some(' ');
        if col > 0 && cells[col - 1].is_some() {
            cells[col - 1] = Some(' ');
        }
    } else if col + 1 < cells.len() && cells[col + 1].is_none() {
        cells[col] = Some(' ');
        cells[col + 1] = Some(' ');
    }
}

/// 轻量单行虚拟光标缓冲：正确处理 `\r`、`BS`、CJK 双宽列与 CSI 行内擦除/定位
#[derive(Default)]
pub struct VirtualLine {
    cells: Vec<Option<char>>,
    cursor: usize,
    byte_len: usize,
}

impl VirtualLine {
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.cells.is_empty()
    }

    #[must_use]
    pub fn to_string_line(&self) -> String {
        self.cells.iter().flatten().collect()
    }

    fn recompute_byte_len(&mut self) {
        self.byte_len = self.cells.iter().flatten().map(|ch| ch.len_utf8()).sum();
    }

    fn take_text(&mut self) -> String {
        let out = self.to_string_line();
        self.cells.clear();
        self.cursor = 0;
        self.byte_len = 0;
        out
    }

    fn apply_text(&mut self, ch: char, max_bytes: usize) {
        let target_col = self.cursor.min(max_bytes.min(MAX_VIRTUAL_LINE_COLS));
        while self.cells.len() < target_col {
            if self.byte_len.saturating_add(1) > max_bytes {
                return;
            }
            self.cells.push(Some(' '));
            self.byte_len += 1;
        }
        let col = target_col.min(self.cells.len());
        let width = char_display_width(ch);
        let ch_len = ch.len_utf8();

        if col == self.cells.len() {
            if self.byte_len + ch_len > max_bytes {
                return;
            }
            self.cells.push(Some(ch));
            if width == 2 {
                self.cells.push(None);
            }
            self.byte_len += ch_len;
        } else {
            // 覆盖可能触及左右相邻的双宽字。只统计受影响的至多四列。
            let start = col.saturating_sub(1);
            let end = (col + width + 1).min(self.cells.len());
            let bytes = |cells: &[Option<char>]| -> usize {
                cells.iter().flatten().map(|c| c.len_utf8()).sum()
            };
            self.byte_len -= bytes(&self.cells[start..end]);
            clear_wide_cell_pair(&mut self.cells, col);
            if width == 2 {
                clear_wide_cell_pair(&mut self.cells, col + 1);
            }
            self.byte_len += bytes(&self.cells[start..end]);
            let replaced = bytes(&self.cells[col..(col + width).min(end)]);
            let next_len = self.byte_len - replaced + ch_len;
            if next_len > max_bytes {
                return;
            }
            self.cells[col] = Some(ch);
            if width == 2 {
                if col + 1 == self.cells.len() {
                    self.cells.push(None);
                } else {
                    self.cells[col + 1] = None;
                }
            }
            self.byte_len = next_len;
        }
        self.cursor = (col + width).min(max_bytes.min(MAX_VIRTUAL_LINE_COLS));
    }

    pub fn apply_op(&mut self, op: &TerminalLineOp, max_bytes: usize) -> Option<String> {
        let col_cap = max_bytes.min(MAX_VIRTUAL_LINE_COLS);
        match op {
            TerminalLineOp::CarriageReturn => self.cursor = 0,
            TerminalLineOp::Newline => return Some(self.take_text()),
            TerminalLineOp::CursorLeft(n) => self.cursor = self.cursor.saturating_sub(*n),
            TerminalLineOp::CursorRight(n) => {
                self.cursor = self.cursor.saturating_add(*n).min(col_cap);
            }
            TerminalLineOp::CursorCol(col) => self.cursor = (*col).min(col_cap),
            TerminalLineOp::EraseToEnd => {
                if self.cursor < self.cells.len() {
                    if self.cells[self.cursor].is_none() && self.cursor > 0 {
                        self.cells[self.cursor - 1] = Some(' ');
                    }
                    self.cells.truncate(self.cursor);
                    self.recompute_byte_len();
                }
            }
            TerminalLineOp::EraseToStart => {
                let end = self.cursor.saturating_add(1).min(self.cells.len());
                if end > 0 {
                    if end < self.cells.len() && self.cells[end].is_none() {
                        self.cells[end] = Some(' ');
                    }
                    for cell in &mut self.cells[..end] {
                        *cell = Some(' ');
                    }
                    self.recompute_byte_len();
                }
            }
            TerminalLineOp::EraseLine => {
                self.cells.clear();
                self.byte_len = 0;
            }
            TerminalLineOp::DeleteChars(n) => {
                let n = *n;
                if self.cursor < self.cells.len() && n > 0 {
                    let end = self.cursor.saturating_add(n).min(self.cells.len());
                    if self.cells[self.cursor].is_none() && self.cursor > 0 {
                        self.cells[self.cursor - 1] = Some(' ');
                    }
                    if end < self.cells.len() && self.cells[end].is_none() {
                        self.cells[end] = Some(' ');
                    }
                    self.cells.drain(self.cursor..end);
                    self.recompute_byte_len();
                }
            }
            TerminalLineOp::EraseChars(n) => {
                let n = *n;
                if self.cursor < self.cells.len() && n > 0 {
                    let end = self.cursor.saturating_add(n).min(self.cells.len());
                    clear_wide_cell_pair(&mut self.cells, self.cursor);
                    if end < self.cells.len() && self.cells[end].is_none() {
                        self.cells[end] = Some(' ');
                    }
                    for cell in &mut self.cells[self.cursor..end] {
                        *cell = Some(' ');
                    }
                    self.recompute_byte_len();
                }
            }
            TerminalLineOp::Text(ch) => self.apply_text(*ch, max_bytes),
            TerminalLineOp::CommandStart { .. } | TerminalLineOp::CommandEnd { .. } => {}
        }
        None
    }
}

#[must_use]
pub fn parse_osc133_cmdline_url(osc: &str) -> Option<String> {
    const MAX_CMDLINE_CHARS: usize = 512;
    let raw = osc.split(';').skip(2).find_map(|part| {
        part.strip_prefix("cmdline_url=")
            .or_else(|| part.strip_prefix("cmdline="))
    })?;
    let bytes = raw.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut idx = 0usize;
    while idx < bytes.len() {
        if bytes[idx] == b'%' && idx + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_nibble(bytes[idx + 1]), hex_nibble(bytes[idx + 2])) {
                decoded.push((hi << 4) | lo);
                idx += 3;
                continue;
            }
        }
        decoded.push(bytes[idx]);
        idx += 1;
    }
    let text: String = String::from_utf8_lossy(&decoded)
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(MAX_CMDLINE_CHARS)
        .collect();
    let clean = text.trim().to_string();
    (!clean.is_empty()).then_some(clean)
}

fn hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

#[must_use]
pub fn render_ops_to_string(ops: &[TerminalLineOp], max_bytes: usize) -> String {
    let mut line = VirtualLine::default();
    let mut out = String::new();
    for op in ops {
        if let Some(completed) = line.apply_op(op, max_bytes) {
            out.push_str(&completed);
            out.push('\n');
        }
    }
    if !line.is_empty() {
        out.push_str(&line.to_string_line());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{TerminalLineOp::*, VirtualLine};

    #[test]
    fn byte_budget_tracks_overlapping_wide_cells_and_line_edits() {
        let mut line = VirtualLine::default();
        for (op, expected) in [
            (Text('中'), "中"),
            (Text('文'), "中文"),
            (Text('a'), "中文a"),
            (Text('b'), "中文a"),
            (CursorCol(1), "中文a"),
            (Text('界'), " 界 a"),
            (CursorLeft(1), " 界 a"),
            (Text('x'), "  x a"),
            (CarriageReturn, "  x a"),
            (Text('字'), "字x a"),
            (EraseToEnd, "字"),
            (CursorRight(2), "字"),
            (Text('é'), "字  é"),
            (CursorCol(1), "字  é"),
            (DeleteChars(1), "   é"),
            (Text('中'), " 中é"),
            (EraseToStart, "    "),
            (CarriageReturn, "    "),
            (Text('中'), "中  "),
            (CursorLeft(1), "中  "),
            (EraseChars(1), "    "),
            (EraseLine, ""),
            (Newline, ""),
        ] {
            line.apply_op(&op, 7);
            assert_eq!(line.to_string_line(), expected, "{op:?}");
            assert_eq!(line.byte_len, expected.len(), "{op:?}");
        }
    }
}
