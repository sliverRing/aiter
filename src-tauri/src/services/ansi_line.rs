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
}

/// 轻量单行虚拟光标缓冲：正确处理 `\r`、`BS` 与 CSI 行内擦除/定位，避免 Zsh 等交互 Shell 重绘粘连
#[derive(Default)]
pub struct VirtualLine {
    chars: Vec<char>,
    cursor: usize,
    byte_len: usize,
}

impl VirtualLine {
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.chars.is_empty()
    }

    #[must_use]
    pub fn to_string_line(&self) -> String {
        self.chars.iter().collect()
    }

    fn recompute_byte_len(&mut self) {
        self.byte_len = self.chars.iter().map(|ch| ch.len_utf8()).sum();
    }

    fn take_text(&mut self) -> String {
        let out: String = self.chars.drain(..).collect();
        self.cursor = 0;
        self.byte_len = 0;
        out
    }

    pub fn apply_op(&mut self, op: &TerminalLineOp, max_bytes: usize) -> Option<String> {
        match *op {
            TerminalLineOp::CarriageReturn => {
                self.cursor = 0;
            }
            TerminalLineOp::Newline => {
                return Some(self.take_text());
            }
            TerminalLineOp::CursorLeft(n) => {
                self.cursor = self.cursor.saturating_sub(n);
            }
            TerminalLineOp::CursorRight(n) => {
                self.cursor = self.cursor.saturating_add(n).min(max_bytes);
            }
            TerminalLineOp::CursorCol(col) => {
                self.cursor = col.min(max_bytes);
            }
            TerminalLineOp::EraseToEnd => {
                if self.cursor < self.chars.len() {
                    self.chars.truncate(self.cursor);
                    self.recompute_byte_len();
                }
            }
            TerminalLineOp::EraseToStart => {
                let end = self.cursor.min(self.chars.len());
                for ch in &mut self.chars[..end] {
                    *ch = ' ';
                }
                self.recompute_byte_len();
            }
            TerminalLineOp::EraseLine => {
                self.chars.clear();
                self.cursor = 0;
                self.byte_len = 0;
            }
            TerminalLineOp::DeleteChars(n) => {
                if self.cursor < self.chars.len() && n > 0 {
                    let end = self.cursor.saturating_add(n).min(self.chars.len());
                    self.chars.drain(self.cursor..end);
                    self.recompute_byte_len();
                }
            }
            TerminalLineOp::EraseChars(n) => {
                if self.cursor < self.chars.len() && n > 0 {
                    let end = self.cursor.saturating_add(n).min(self.chars.len());
                    for ch in &mut self.chars[self.cursor..end] {
                        *ch = ' ';
                    }
                    self.recompute_byte_len();
                }
            }
            TerminalLineOp::Text(ch) => {
                if self.cursor < self.chars.len() {
                    let old_len = self.chars[self.cursor].len_utf8();
                    let new_len = ch.len_utf8();
                    let next_bytes = self
                        .byte_len
                        .saturating_sub(old_len)
                        .saturating_add(new_len);
                    if next_bytes <= max_bytes {
                        self.chars[self.cursor] = ch;
                        self.byte_len = next_bytes;
                        self.cursor += 1;
                    }
                } else {
                    while self.chars.len() < self.cursor {
                        if self.byte_len.saturating_add(1) > max_bytes {
                            return None;
                        }
                        self.chars.push(' ');
                        self.byte_len += 1;
                    }
                    let ch_len = ch.len_utf8();
                    if self.byte_len.saturating_add(ch_len) <= max_bytes {
                        self.chars.push(ch);
                        self.byte_len += ch_len;
                        self.cursor += 1;
                    }
                }
            }
        }
        None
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
