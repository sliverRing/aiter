#[derive(Debug, Default, PartialEq, Eq)]
pub struct ScanSignals {
    pub bell: bool,
    pub notice: Option<String>,
    pub detected_ports: Vec<u16>,
}

pub fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();

    while let Some(ch) = chars.next() {
        if ch == '\x1b' {
            match chars.peek().copied() {
                Some('[') => {
                    chars.next();
                    for c in chars.by_ref() {
                        if ('\x40'..='\x7e').contains(&c) {
                            break;
                        }
                    }
                }
                Some(']' | 'P' | '_' | '^' | 'X') => {
                    chars.next();
                    while let Some(c) = chars.next() {
                        if c == '\x07' {
                            break;
                        }
                        if c == '\x1b' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                }
                Some(_) => {
                    chars.next();
                }
                None => {}
            }
            continue;
        }
        if ch == '\r' || ch == '\x07' || (ch < ' ' && ch != '\n' && ch != '\t') {
            continue;
        }
        out.push(ch);
    }

    out
}

pub fn scan_terminal_signals(chunk: &[u8]) -> ScanSignals {
    let text = String::from_utf8_lossy(chunk);
    let mut signals = ScanSignals::default();
    let mut chars = text.chars().peekable();

    while let Some(ch) = chars.next() {
        if ch == '\x07' {
            signals.bell = true;
            continue;
        }
        if ch == '\x1b' && chars.peek() == Some(&']') {
            chars.next();
            let mut osc = String::new();
            while let Some(c) = chars.next() {
                if c == '\x07' {
                    break;
                }
                if c == '\x1b' && chars.peek() == Some(&'\\') {
                    chars.next();
                    break;
                }
                osc.push(c);
            }
            if let Some(msg) = parse_osc_notice(&osc) {
                signals.notice = Some(msg);
            }
        }
    }

    let stripped = strip_ansi(&text);
    signals.detected_ports = extract_local_ports(&stripped);
    signals
}

fn parse_osc_notice(osc: &str) -> Option<String> {
    if let Some(rest) = osc.strip_prefix("9;") {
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
    use super::{scan_terminal_signals, strip_ansi};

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
        let raw = b"\x07\x1b]777;notify;AICLI;Task ready\x1b\\Listening on 127.0.0.1:3000";
        let res = scan_terminal_signals(raw);
        assert!(res.bell);
        assert_eq!(res.notice.as_deref(), Some("AICLI — Task ready"));
        assert_eq!(res.detected_ports, vec![3000]);
    }
}
