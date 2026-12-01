use regex::{Regex, RegexBuilder};

use crate::contracts::{AgentAttentionKind, AgentStatusState, ProgressState, PtyProgress};

#[derive(Debug, Clone)]
pub struct CompiledTrigger {
    pub raw: String,
    regex: Regex,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct ScanSignals {
    pub bell: bool,
    pub notice: Option<String>,
    pub detected_ports: Vec<u16>,
    pub cwd: Option<String>,
    pub trigger_notice: Option<String>,
    pub progress: Option<PtyProgress>,
    pub agent_state: Option<AgentStatusState>,
    pub attention_kind: Option<AgentAttentionKind>,
    pub status_detail: Option<String>,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct ParsedTerminalChunk {
    pub stripped: String,
    pub signals: ScanSignals,
}

const MAX_CSI_LEN: usize = 256;
const MAX_OSC_LEN: usize = 8192;
const MAX_STRING_SEQ_LEN: usize = 16384;
const MAX_DETECT_TAIL_BYTES: usize = 4096;

#[derive(Debug, Clone)]
enum ParseMode {
    Ground,
    Escape,
    Csi {
        len: usize,
    },
    Osc {
        buf: String,
        saw_esc: bool,
        overflow: bool,
    },
    StringSeq {
        saw_esc: bool,
        len: usize,
    },
}

pub struct TerminalStreamParser {
    utf8_pending: Vec<u8>,
    mode: ParseMode,
    local_hostname: Option<String>,
    detect_tail: String,
    line_triggered: bool,
}

impl Default for TerminalStreamParser {
    fn default() -> Self {
        Self::new(crate::services::env_probe::local_hostname())
    }
}

pub fn compile_triggers(patterns: &[String]) -> Vec<CompiledTrigger> {
    patterns
        .iter()
        .filter_map(|raw| {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return None;
            }
            let regex = if let Some(rest) = trimmed.strip_prefix('/') {
                if let Some(end_slash) = rest.rfind('/') {
                    let pattern = &rest[..end_slash];
                    let flags = &rest[end_slash + 1..];
                    if !pattern.is_empty() && flags.chars().all(|c| matches!(c, 'i' | 'm')) {
                        RegexBuilder::new(pattern)
                            .case_insensitive(flags.contains('i'))
                            .multi_line(flags.contains('m'))
                            .size_limit(64 * 1024)
                            .build()
                            .ok()?
                    } else {
                        RegexBuilder::new(&regex::escape(trimmed))
                            .case_insensitive(true)
                            .size_limit(64 * 1024)
                            .build()
                            .ok()?
                    }
                } else {
                    RegexBuilder::new(&regex::escape(trimmed))
                        .case_insensitive(true)
                        .size_limit(64 * 1024)
                        .build()
                        .ok()?
                }
            } else {
                RegexBuilder::new(&regex::escape(trimmed))
                    .case_insensitive(true)
                    .size_limit(64 * 1024)
                    .build()
                    .ok()?
            };
            Some(CompiledTrigger {
                raw: trimmed.to_string(),
                regex,
            })
        })
        .collect()
}

fn decode_utf8_streaming(pending: &mut Vec<u8>, chunk: &[u8]) -> String {
    let combined: Vec<u8>;
    let mut slice = if pending.is_empty() {
        chunk
    } else {
        combined = [pending.as_slice(), chunk].concat();
        pending.clear();
        &combined
    };
    let mut out = String::with_capacity(slice.len());
    while !slice.is_empty() {
        match std::str::from_utf8(slice) {
            Ok(valid) => {
                out.push_str(valid);
                break;
            }
            Err(err) => {
                let valid_up_to = err.valid_up_to();
                if valid_up_to > 0 {
                    if let Ok(valid) = std::str::from_utf8(&slice[..valid_up_to]) {
                        out.push_str(valid);
                    }
                }
                if let Some(bad_len) = err.error_len() {
                    out.push('\u{FFFD}');
                    slice = &slice[valid_up_to + bad_len..];
                } else {
                    pending.extend_from_slice(&slice[valid_up_to..]);
                    break;
                }
            }
        }
    }
    out
}

impl TerminalStreamParser {
    pub fn new(local_hostname: Option<String>) -> Self {
        Self {
            utf8_pending: Vec::with_capacity(4),
            mode: ParseMode::Ground,
            local_hostname,
            detect_tail: String::new(),
            line_triggered: false,
        }
    }

    pub fn feed(&mut self, chunk: &[u8], triggers: &[CompiledTrigger]) -> ParsedTerminalChunk {
        let text = decode_utf8_streaming(&mut self.utf8_pending, chunk);
        let mut stripped = String::with_capacity(text.len());
        let mut signals = ScanSignals::default();

        for ch in text.chars() {
            let next_mode = match std::mem::replace(&mut self.mode, ParseMode::Ground) {
                ParseMode::Ground => Self::step_ground(ch, &mut stripped, &mut signals),
                ParseMode::Escape => step_escape(ch),
                ParseMode::Csi { len } => step_csi(ch, len),
                ParseMode::Osc {
                    buf,
                    saw_esc,
                    overflow,
                } => self.step_osc(ch, buf, saw_esc, overflow, &mut signals),
                ParseMode::StringSeq { saw_esc, len } => step_string_seq(ch, saw_esc, len),
            };
            self.mode = next_mode;
        }

        self.detect_lines(&stripped, triggers, &mut signals);
        ParsedTerminalChunk { stripped, signals }
    }

    fn step_ground(ch: char, stripped: &mut String, signals: &mut ScanSignals) -> ParseMode {
        if ch == '\x1b' {
            return ParseMode::Escape;
        }
        if ch == '\x07' {
            signals.bell = true;
            return ParseMode::Ground;
        }
        if ch == '\r' || ch == '\n' || ch == '\t' || ch >= ' ' {
            stripped.push(ch);
        }
        ParseMode::Ground
    }

    fn step_osc(
        &self,
        ch: char,
        mut buf: String,
        saw_esc: bool,
        mut overflow: bool,
        signals: &mut ScanSignals,
    ) -> ParseMode {
        if saw_esc {
            if ch == '\\' {
                if !overflow {
                    apply_osc_payload(&buf, self.local_hostname.as_deref(), signals);
                }
                return ParseMode::Ground;
            }
            return step_escape(ch);
        }
        if ch == '\x07' {
            if !overflow {
                apply_osc_payload(&buf, self.local_hostname.as_deref(), signals);
            }
            return ParseMode::Ground;
        }
        if ch == '\x1b' {
            return ParseMode::Osc {
                buf,
                saw_esc: true,
                overflow,
            };
        }
        if !overflow {
            if buf.len() + ch.len_utf8() <= MAX_OSC_LEN {
                buf.push(ch);
            } else {
                overflow = true;
            }
        }
        ParseMode::Osc {
            buf,
            saw_esc: false,
            overflow,
        }
    }

    fn detect_lines(
        &mut self,
        stripped: &str,
        triggers: &[CompiledTrigger],
        signals: &mut ScanSignals,
    ) {
        if stripped.is_empty() {
            return;
        }
        let mut combined = String::with_capacity(self.detect_tail.len() + stripped.len());
        combined.push_str(&self.detect_tail);
        for ch in stripped.chars() {
            combined.push(if ch == '\r' { '\n' } else { ch });
        }

        for segment in combined.split_inclusive('\n') {
            let line_complete = segment.ends_with('\n');
            let clean = segment.trim();
            if !clean.is_empty() {
                for port in extract_local_ports(clean) {
                    if !signals.detected_ports.contains(&port) {
                        signals.detected_ports.push(port);
                    }
                }
                if !self.line_triggered
                    && !triggers.is_empty()
                    && triggers.iter().any(|t| t.regex.is_match(clean))
                {
                    let summary: String = clean.chars().take(140).collect();
                    signals.trigger_notice = Some(summary);
                    self.line_triggered = true;
                }
            }
            if line_complete {
                self.line_triggered = false;
            }
        }

        if let Some(last_nl) = combined.rfind('\n') {
            self.detect_tail = clip_tail(&combined[last_nl + 1..], MAX_DETECT_TAIL_BYTES);
        } else {
            self.detect_tail = clip_tail(&combined, MAX_DETECT_TAIL_BYTES);
        }
    }
}

fn step_escape(ch: char) -> ParseMode {
    match ch {
        '[' => ParseMode::Csi { len: 0 },
        ']' => ParseMode::Osc {
            buf: String::new(),
            saw_esc: false,
            overflow: false,
        },
        'P' | '_' | '^' | 'X' => ParseMode::StringSeq {
            saw_esc: false,
            len: 0,
        },
        _ => ParseMode::Ground,
    }
}

fn step_csi(ch: char, len: usize) -> ParseMode {
    if ('\x40'..='\x7e').contains(&ch) || len >= MAX_CSI_LEN {
        ParseMode::Ground
    } else {
        ParseMode::Csi { len: len + 1 }
    }
}

fn step_string_seq(ch: char, saw_esc: bool, len: usize) -> ParseMode {
    if saw_esc {
        if ch == '\\' {
            return ParseMode::Ground;
        }
        return step_escape(ch);
    }
    if ch == '\x07' || len >= MAX_STRING_SEQ_LEN {
        return ParseMode::Ground;
    }
    if ch == '\x1b' {
        return ParseMode::StringSeq {
            saw_esc: true,
            len: len + 1,
        };
    }
    ParseMode::StringSeq {
        saw_esc: false,
        len: len + 1,
    }
}

fn clip_tail(raw: &str, max_bytes: usize) -> String {
    if raw.len() <= max_bytes {
        return raw.to_string();
    }
    let mut start = raw.len() - max_bytes;
    while !raw.is_char_boundary(start) {
        start += 1;
    }
    raw[start..].to_string()
}

fn apply_osc_payload(osc: &str, local_hostname: Option<&str>, signals: &mut ScanSignals) {
    if let Some(progress) = parse_osc9_progress(osc) {
        signals.progress = Some(progress);
        return;
    }
    if let Some((agent_state, attention_kind, status_detail)) = parse_osc7501(osc) {
        signals.agent_state = Some(agent_state);
        signals.attention_kind = attention_kind;
        if status_detail.is_some() {
            signals.status_detail = status_detail;
        }
        return;
    }
    if let Some((agent_state, attention_kind, status_detail)) = parse_osc21337(osc) {
        signals.agent_state = Some(agent_state);
        signals.attention_kind = attention_kind;
        if status_detail.is_some() {
            signals.status_detail = status_detail;
        }
        return;
    }
    if let Some(msg) = parse_osc_notice(osc) {
        signals.notice = Some(msg);
    } else if let Some(cwd) = parse_osc7_cwd_for_host(osc, local_hostname) {
        signals.cwd = Some(cwd);
    }
}

pub fn strip_ansi(input: &str) -> String {
    let mut parser = TerminalStreamParser::new(None);
    let parsed = parser.feed(input.as_bytes(), &[]);
    parsed.stripped.replace('\r', "")
}

pub fn scan_terminal_signals(chunk: &[u8]) -> ScanSignals {
    scan_terminal_signals_with_triggers(chunk, &[])
}

pub fn scan_terminal_signals_with_triggers(
    chunk: &[u8],
    triggers: &[CompiledTrigger],
) -> ScanSignals {
    let mut parser = TerminalStreamParser::new(crate::services::env_probe::local_hostname());
    parser.feed(chunk, triggers).signals
}

pub fn is_local_osc7_host(host: &str, local_hostname: Option<&str>) -> bool {
    let normalized = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if normalized.is_empty()
        || normalized == "localhost"
        || normalized == "127.0.0.1"
        || normalized == "::1"
    {
        return true;
    }
    let Some(local) = local_hostname else {
        return false;
    };
    let local_norm = local.trim().trim_end_matches('.').to_ascii_lowercase();
    if local_norm.is_empty() {
        return false;
    }
    if normalized == local_norm {
        return true;
    }
    let normalized_short = normalized.split('.').next().unwrap_or("");
    let local_short = local_norm.split('.').next().unwrap_or("");
    !normalized_short.is_empty() && normalized_short == local_short
}

pub fn parse_osc7_cwd(osc: &str) -> Option<String> {
    parse_osc7_cwd_for_host(osc, crate::services::env_probe::local_hostname().as_deref())
}

pub fn parse_osc7_cwd_for_host(osc: &str, local_hostname: Option<&str>) -> Option<String> {
    let rest = osc.strip_prefix("7;")?.trim();
    let after_scheme = rest.strip_prefix("file://")?;
    let slash_idx = after_scheme.find('/')?;
    let host = &after_scheme[..slash_idx];
    if !is_local_osc7_host(host, local_hostname) {
        return None;
    }
    let raw_path = &after_scheme[slash_idx..];
    let decoded = percent_decode_utf8(raw_path)?;
    let normalized = if decoded.len() > 1 {
        decoded.trim_end_matches('/').to_string()
    } else {
        decoded
    };
    normalized.starts_with('/').then_some(normalized)
}

fn hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn percent_decode_utf8(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut idx = 0;
    while idx < bytes.len() {
        if bytes[idx] == b'%' && idx + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_nibble(bytes[idx + 1]), hex_nibble(bytes[idx + 2])) {
                out.push((hi << 4) | lo);
                idx += 3;
                continue;
            }
        }
        out.push(bytes[idx]);
        idx += 1;
    }
    String::from_utf8(out).ok()
}

fn parse_osc9_progress(osc: &str) -> Option<PtyProgress> {
    let rest = osc.strip_prefix("9;4;")?;
    let mut parts = rest.split(';');
    let raw_state = parts.next()?.trim();
    let state = match raw_state {
        "0" => ProgressState::Clear,
        "1" => ProgressState::Normal,
        "2" => ProgressState::Error,
        "3" => ProgressState::Indeterminate,
        "4" => ProgressState::Paused,
        _ => return None,
    };
    let percent = parts
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| s.parse::<u16>().ok())
        .map(|val| u8::try_from(val.min(100)).unwrap_or(100));
    Some(PtyProgress { state, percent })
}

fn map_attention_kind(raw: &str) -> Option<AgentAttentionKind> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "permission" | "approval" => Some(AgentAttentionKind::Permission),
        "question" | "input" | "prompt" => Some(AgentAttentionKind::Question),
        "auth" | "login" => Some(AgentAttentionKind::Auth),
        "generic" => Some(AgentAttentionKind::Generic),
        _ => None,
    }
}

fn map_agent_state(raw: &str) -> Option<AgentStatusState> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "idle" | "ready" | "clear" => Some(AgentStatusState::Idle),
        "working" | "running" | "busy" | "thinking" => Some(AgentStatusState::Working),
        "done" | "completed" | "complete" => Some(AgentStatusState::Done),
        "blocked" | "waiting" | "approval" | "input" => Some(AgentStatusState::Blocked),
        "error" | "failed" | "fail" => Some(AgentStatusState::Error),
        _ => None,
    }
}

fn parse_osc7501(
    osc: &str,
) -> Option<(AgentStatusState, Option<AgentAttentionKind>, Option<String>)> {
    let rest = osc.strip_prefix("7501;")?.trim();
    if rest.is_empty() || rest == "?" || rest.starts_with("?:") {
        return None;
    }
    let mut state = None;
    let mut kind = None;
    let mut detail = None;
    for part in rest.split(':') {
        let Some((key, value)) = part.split_once('=') else {
            continue;
        };
        let clean_val = value.trim();
        match key.trim().to_ascii_lowercase().as_str() {
            "state" | "status" => state = map_agent_state(clean_val),
            "kind" => kind = map_attention_kind(clean_val),
            "detail" | "msg" | "message" | "label" if !clean_val.is_empty() => {
                detail = Some(clean_val.to_string());
            }
            _ => {}
        }
    }
    let resolved_state = state?;
    if resolved_state == AgentStatusState::Blocked && kind.is_none() {
        kind = Some(AgentAttentionKind::Generic);
    }
    Some((resolved_state, kind, detail))
}

fn parse_osc21337(
    osc: &str,
) -> Option<(AgentStatusState, Option<AgentAttentionKind>, Option<String>)> {
    let rest = osc.strip_prefix("21337;")?.trim();
    if rest.is_empty() {
        return None;
    }
    let mut state = None;
    let mut kind = None;
    let mut detail = None;
    for part in rest.split([';', ':']) {
        let Some((key, value)) = part.split_once('=') else {
            continue;
        };
        let clean_val = value.trim();
        match key.trim().to_ascii_lowercase().as_str() {
            "status" | "state" | "indicator" => {
                if state.is_none() {
                    state = map_agent_state(clean_val);
                }
            }
            "kind" => kind = map_attention_kind(clean_val),
            "message" | "msg" | "label" | "detail" if !clean_val.is_empty() => {
                detail = Some(clean_val.to_string());
            }
            _ => {}
        }
    }
    let resolved_state = state?;
    if resolved_state == AgentStatusState::Blocked && kind.is_none() {
        kind = Some(AgentAttentionKind::Generic);
    }
    Some((resolved_state, kind, detail))
}

fn parse_osc_notice(osc: &str) -> Option<String> {
    if let Some(rest) = osc.strip_prefix("9;") {
        if rest.starts_with("4;") || rest.starts_with("9;") {
            return None;
        }
        let msg = rest.trim();
        return (!msg.is_empty()).then(|| msg.to_string());
    }
    if let Some(rest) = osc.strip_prefix("99;") {
        let msg = rest.split(';').next_back().unwrap_or("").trim();
        return (!msg.is_empty()).then(|| msg.to_string());
    }
    if let Some(rest) = osc.strip_prefix("777;notify;") {
        let parts: Vec<&str> = rest.splitn(2, ';').collect();
        let joined = parts.join(" — ");
        let msg = joined.trim();
        return (!msg.is_empty()).then(|| msg.to_string());
    }
    None
}

fn extract_local_ports(text: &str) -> Vec<u16> {
    let mut ports = Vec::new();
    for prefix in ["localhost:", "127.0.0.1:", "0.0.0.0:", "[::1]:"] {
        let mut cursor = text;
        while let Some(idx) = cursor.find(prefix) {
            let after = &cursor[idx + prefix.len()..];
            let digits: String = after.chars().take_while(char::is_ascii_digit).collect();
            if let Ok(port) = digits.parse::<u16>() {
                if port >= 80 && !ports.contains(&port) {
                    ports.push(port);
                }
            }
            cursor = &after[digits.len()..];
        }
    }
    ports
}

#[cfg(test)]
mod tests {
    use super::{
        compile_triggers, parse_osc7_cwd_for_host, scan_terminal_signals,
        scan_terminal_signals_with_triggers, strip_ansi, TerminalStreamParser,
    };

    #[test]
    fn strips_csi_and_osc_sequences() {
        let raw = "\x1b[32mhello\x1b[0m \x1b]0;window title\x07world\r\n";
        assert_eq!(strip_ansi(raw), "hello world\n");
    }

    #[test]
    fn parses_osc_notice_without_triggering_standalone_bell() {
        let raw = b"\x1b]9;Build finished\x07Server at http://localhost:5173/\n";
        let res = scan_terminal_signals(raw);
        assert!(!res.bell);
        assert_eq!(res.notice.as_deref(), Some("Build finished"));
        assert_eq!(res.detected_ports, vec![5173]);
    }

    #[test]
    fn detects_standalone_bell_and_osc777() {
        let raw = b"\x07\x1b]777;notify;Aiter;Task ready\x1b\\Listening on 127.0.0.1:3000";
        let res = scan_terminal_signals(raw);
        assert!(res.bell);
        assert_eq!(res.notice.as_deref(), Some("Aiter — Task ready"));
        assert_eq!(res.detected_ports, vec![3000]);
    }

    #[test]
    fn validates_osc7_hostname_and_matches_lite_triggers() {
        assert_eq!(
            parse_osc7_cwd_for_host(
                "7;file://MacBook.local/Volumes/%E6%A2%B5%E6%83%B3/aiter/",
                Some("MacBook.local")
            ),
            Some("/Volumes/梵想/aiter".to_string())
        );
        assert_eq!(
            parse_osc7_cwd_for_host("7;file://macbook/repo/", Some("MacBook.local")),
            Some("/repo".to_string())
        );
        assert_eq!(
            parse_osc7_cwd_for_host("7;file://remote-prod-host/var/www", Some("MacBook.local")),
            None
        );
        assert_eq!(
            parse_osc7_cwd_for_host("7;file:///", Some("MacBook.local")),
            Some("/".to_string())
        );

        let triggers = compile_triggers(&[
            "Waiting for approval".to_string(),
            "/^error:\\s+fatal/i".to_string(),
            "/([invalid/".to_string(),
            String::new(),
        ]);
        assert_eq!(triggers.len(), 2);

        let res = scan_terminal_signals_with_triggers(
            b"\x1b]7;file://localhost/repo/sub\x07\x1b[31mERROR: fatal build issue\x1b[0m\n",
            &triggers,
        );
        assert_eq!(res.cwd.as_deref(), Some("/repo/sub"));
        assert_eq!(
            res.trigger_notice.as_deref(),
            Some("ERROR: fatal build issue")
        );
    }

    #[test]
    fn streams_split_osc_utf8_and_st_across_chunks_without_false_bell() {
        let triggers = compile_triggers(&["^Ready on".to_string()]);
        let mut parser = TerminalStreamParser::new(Some("devbox.local".to_string()));

        // Chunk 1 ends mid-OSC and mid-UTF8 CJK sequence (\xE6\xA2\xB5 = 梵)
        let part1 = b"\x1b]9;Build\x1b";
        let out1 = parser.feed(part1, &triggers);
        assert!(!out1.signals.bell);
        assert_eq!(out1.signals.notice, None);

        // Chunk 2 closes with ST (`\`), starts OSC 7 with partial UTF-8 bytes
        let part2 = b"\\\x1b]7;file://devbox.local/tmp/\xE6\xA2";
        let out2 = parser.feed(part2, &triggers);
        assert_eq!(out2.signals.notice.as_deref(), Some("Build"));
        assert!(!out2.signals.bell);
        assert_eq!(out2.signals.cwd, None);

        // Chunk 3 completes UTF-8 and OSC 7 with `\x07` (must not emit bell)
        let part3 = b"\xB5\x07Ready\r\x1b[32mhttp://localhost:4321";
        let out3 = parser.feed(part3, &triggers);
        assert_eq!(out3.signals.cwd.as_deref(), Some("/tmp/梵"));
        assert!(!out3.signals.bell);
        assert_eq!(out3.signals.detected_ports, vec![4321]);

        let out4 = parser.feed(b"/\n", &triggers);
        assert_eq!(out4.stripped, "/\n");
        assert!(out4.signals.cwd.is_none());
    }

    #[test]
    fn parses_osc9_progress_without_false_notice_and_parses_7501_21337() {
        use super::{AgentAttentionKind, AgentStatusState, ProgressState, PtyProgress};

        let p_norm = scan_terminal_signals(b"\x1b]9;4;1;42\x07");
        assert!(!p_norm.bell);
        assert_eq!(p_norm.notice, None);
        assert_eq!(
            p_norm.progress,
            Some(PtyProgress {
                state: ProgressState::Normal,
                percent: Some(42),
            })
        );

        let p_ind = scan_terminal_signals(b"\x1b]9;4;3\x1b\\");
        assert_eq!(p_ind.notice, None);
        assert_eq!(
            p_ind.progress,
            Some(PtyProgress {
                state: ProgressState::Indeterminate,
                percent: None,
            })
        );

        let p_clr = scan_terminal_signals(b"\x1b]9;4;0;150\x07");
        assert_eq!(
            p_clr.progress,
            Some(PtyProgress {
                state: ProgressState::Clear,
                percent: Some(100),
            })
        );

        let q = scan_terminal_signals(b"\x1b]7501;?\x1b\\");
        assert_eq!(q.agent_state, None);

        let blocked =
            scan_terminal_signals(b"\x1b]7501;state=blocked:kind=permission:detail=Run bash\x1b\\");
        assert_eq!(blocked.agent_state, Some(AgentStatusState::Blocked));
        assert_eq!(blocked.attention_kind, Some(AgentAttentionKind::Permission));
        assert_eq!(blocked.status_detail.as_deref(), Some("Run bash"));

        let iterm =
            scan_terminal_signals(b"\x1b]21337;status=working;indicator=busy;msg=Compiling\x07");
        assert_eq!(iterm.agent_state, Some(AgentStatusState::Working));
        assert_eq!(iterm.status_detail.as_deref(), Some("Compiling"));

        let win_cwd = scan_terminal_signals(b"\x1b]9;9;\"C:\\Users\\dev\\repo\"\x07");
        assert_eq!(win_cwd.notice, None);
        assert!(!win_cwd.bell);

        let notify = scan_terminal_signals(b"\x1b]9;Build ready\x07");
        assert_eq!(notify.notice.as_deref(), Some("Build ready"));
    }
}
