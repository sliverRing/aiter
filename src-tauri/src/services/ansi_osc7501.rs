use std::collections::VecDeque;

use crate::contracts::{AgentAttentionKind, AgentStatusState, ProgressState, PtyProgress};
use crate::services::ansi::{map_agent_state, map_attention_kind};

pub const MAX_OSC7501_PAYLOAD_BYTES: usize = 4096;
pub const MAX_OSC7501_RECORDS: usize = 64;
pub const MAX_OSC7501_TITLE_BYTES: usize = 192;
pub const MAX_OSC7501_MSG_BYTES: usize = 2048;

#[derive(Debug, Clone)]
struct Osc7501Record {
    id: String,
    state: AgentStatusState,
    attention_kind: Option<AgentAttentionKind>,
    title: Option<String>,
    detail: Option<String>,
    progress: Option<PtyProgress>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Osc7501Aggregate {
    pub state: AgentStatusState,
    pub attention_kind: Option<AgentAttentionKind>,
    pub detail: Option<String>,
    pub progress: Option<PtyProgress>,
}

#[derive(Debug, Default, Clone)]
pub struct Osc7501Tracker {
    records: VecDeque<Osc7501Record>,
}

fn is_unsafe_osc_char(ch: char) -> bool {
    let code = ch as u32;
    ch.is_control()
        || (0x0080..=0x009F).contains(&code)
        || (0x202A..=0x202E).contains(&code)
        || (0x2066..=0x2069).contains(&code)
        || matches!(code, 0x200E | 0x200F | 0x061C)
}

pub fn sanitize_osc_text(raw: &str, max_bytes: usize) -> String {
    let filtered: String = raw.chars().filter(|&ch| !is_unsafe_osc_char(ch)).collect();
    let trimmed = filtered.trim();
    if trimmed.len() <= max_bytes {
        return trimmed.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !trimmed.is_char_boundary(end) {
        end -= 1;
    }
    trimmed[..end].trim_end().to_string()
}

fn b64_val(byte: u8) -> Option<u8> {
    match byte {
        b'A'..=b'Z' => Some(byte - b'A'),
        b'a'..=b'z' => Some(byte - b'a' + 26),
        b'0'..=b'9' => Some(byte - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

pub fn decode_base64_utf8(input: &str) -> Option<String> {
    let clean: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace() && *b != b'=')
        .collect();
    if clean.is_empty() || clean.len() % 4 == 1 {
        return None;
    }
    let mut out = Vec::with_capacity((clean.len() * 3) / 4);
    for chunk in clean.chunks(4) {
        let a = b64_val(*chunk.first()?)?;
        let b = b64_val(*chunk.get(1)?)?;
        out.push((a << 2) | (b >> 4));
        if let Some(&c_raw) = chunk.get(2) {
            let c = b64_val(c_raw)?;
            out.push((b << 4) | (c >> 2));
            if let Some(&d_raw) = chunk.get(3) {
                let d = b64_val(d_raw)?;
                out.push((c << 6) | d);
            }
        }
    }
    String::from_utf8(out).ok()
}

fn decode_field_text(raw: &str, force_b64: bool, max_bytes: usize) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let decoded = if force_b64 {
        decode_base64_utf8(trimmed)?
    } else if let Some(b64_payload) = trimmed.strip_prefix("b64:") {
        decode_base64_utf8(b64_payload)?
    } else {
        trimmed.to_string()
    };
    let clean = sanitize_osc_text(&decoded, max_bytes);
    (!clean.is_empty()).then_some(clean)
}

const fn state_priority(state: AgentStatusState) -> u8 {
    match state {
        AgentStatusState::Blocked => 4,
        AgentStatusState::Error => 3,
        AgentStatusState::Working => 2,
        AgentStatusState::Done => 1,
        AgentStatusState::Idle => 0,
    }
}

fn format_record_detail(record: &Osc7501Record) -> Option<String> {
    match (&record.title, &record.detail) {
        (Some(title), Some(msg)) => Some(format!("{title} — {msg}")),
        (Some(title), None) => Some(title.clone()),
        (None, Some(msg)) => Some(msg.clone()),
        (None, None) => None,
    }
}

impl Osc7501Tracker {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn apply_osc(&mut self, osc: &str) -> Option<Osc7501Aggregate> {
        let rest = osc.strip_prefix("7501;")?.trim();
        if rest.is_empty()
            || rest == "?"
            || rest.starts_with("?:")
            || rest.len() > MAX_OSC7501_PAYLOAD_BYTES
        {
            return None;
        }
        let mut id: Option<String> = None;
        let mut state: Option<AgentStatusState> = None;
        let mut kind: Option<AgentAttentionKind> = None;
        let mut title: Option<String> = None;
        let mut detail: Option<String> = None;
        let mut progress: Option<PtyProgress> = None;

        for part in rest.split(':') {
            let Some((key, value)) = part.split_once('=') else {
                continue;
            };
            let clean_val = value.trim();
            match key.trim().to_ascii_lowercase().as_str() {
                "id" => id = decode_field_text(clean_val, false, 64),
                "state" | "status" => state = map_agent_state(clean_val),
                "kind" => kind = map_attention_kind(clean_val),
                "title" => title = decode_field_text(clean_val, false, MAX_OSC7501_TITLE_BYTES),
                "title_b64" => title = decode_field_text(clean_val, true, MAX_OSC7501_TITLE_BYTES),
                "detail" | "msg" | "message" | "label" => {
                    detail = decode_field_text(clean_val, false, MAX_OSC7501_MSG_BYTES);
                }
                "detail_b64" | "msg_b64" => {
                    detail = decode_field_text(clean_val, true, MAX_OSC7501_MSG_BYTES);
                }
                "progress" => {
                    if let Ok(pct) = clean_val.parse::<u16>() {
                        let clamped = u8::try_from(pct.min(100)).unwrap_or(100);
                        progress = Some(PtyProgress {
                            state: ProgressState::Normal,
                            percent: Some(clamped),
                        });
                    }
                }
                _ => {}
            }
        }

        let resolved_state = state?;
        let record_id = id.unwrap_or_else(|| "default".to_string());
        if let Some(pos) = self.records.iter().position(|r| r.id == record_id) {
            self.records.remove(pos);
        }
        if resolved_state != AgentStatusState::Idle {
            let resolved_kind = if resolved_state == AgentStatusState::Blocked && kind.is_none() {
                Some(AgentAttentionKind::Generic)
            } else {
                kind
            };
            if self.records.len() >= MAX_OSC7501_RECORDS {
                self.records.pop_front();
            }
            self.records.push_back(Osc7501Record {
                id: record_id,
                state: resolved_state,
                attention_kind: resolved_kind,
                title,
                detail,
                progress,
            });
        }
        Some(self.aggregate())
    }

    pub fn on_prompt_start(&mut self) -> Option<Osc7501Aggregate> {
        let before = self.records.len();
        self.records.retain(|r| {
            !matches!(
                r.state,
                AgentStatusState::Working | AgentStatusState::Blocked
            )
        });
        (self.records.len() != before).then(|| self.aggregate())
    }

    pub fn aggregate(&self) -> Osc7501Aggregate {
        let mut best: Option<&Osc7501Record> = None;
        for record in &self.records {
            let take = match best {
                None => true,
                Some(cur) => state_priority(record.state) >= state_priority(cur.state),
            };
            if take {
                best = Some(record);
            }
        }
        match best {
            Some(record) => Osc7501Aggregate {
                state: record.state,
                attention_kind: record.attention_kind,
                detail: format_record_detail(record),
                progress: record.progress,
            },
            None => Osc7501Aggregate {
                state: AgentStatusState::Idle,
                attention_kind: None,
                detail: None,
                progress: None,
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lru_evicts_oldest_beyond_64_records() {
        let mut tracker = Osc7501Tracker::new();
        for i in 0..70 {
            let osc = format!("7501;id=t{i}:state=working:msg=step{i}");
            let _ = tracker.apply_osc(&osc);
        }
        assert_eq!(tracker.records.len(), MAX_OSC7501_RECORDS);
        assert_eq!(tracker.records.front().map(|r| r.id.as_str()), Some("t6"));
        assert_eq!(tracker.records.back().map(|r| r.id.as_str()), Some("t69"));
    }

    #[test]
    fn aggregates_priority_blocked_over_error_working_done() {
        let mut tracker = Osc7501Tracker::new();
        let _ = tracker.apply_osc("7501;id=a:state=done:msg=finished");
        let _ = tracker.apply_osc("7501;id=b:state=working:msg=building");
        let _ = tracker.apply_osc("7501;id=c:state=error:msg=lint failed");
        let blocked = tracker.apply_osc("7501;id=d:state=blocked:kind=permission:msg=Run tool");
        assert_eq!(
            blocked.as_ref().map(|a| a.state),
            Some(AgentStatusState::Blocked)
        );
        assert_eq!(
            blocked.as_ref().and_then(|a| a.attention_kind),
            Some(AgentAttentionKind::Permission)
        );

        let after_clear = tracker.apply_osc("7501;id=d:state=idle");
        assert_eq!(after_clear.map(|a| a.state), Some(AgentStatusState::Error));
    }

    #[test]
    fn prompt_start_clears_stale_working_and_blocked_records() {
        let mut tracker = Osc7501Tracker::new();
        let _ = tracker.apply_osc("7501;id=w1:state=working:msg=running");
        let _ = tracker.apply_osc("7501;id=b1:state=blocked:kind=auth");
        let agg = tracker.on_prompt_start();
        assert_eq!(agg.map(|a| a.state), Some(AgentStatusState::Idle));
        assert!(tracker.on_prompt_start().is_none());
    }

    #[test]
    fn decodes_base64_and_strips_control_and_bidi_chars_with_progress() {
        let mut tracker = Osc7501Tracker::new();
        // "Approve\u{202E}\x07 cmd" -> sanitized to "Approve cmd"
        let raw_msg = b64_encode_for_test("Approve\u{202E}\x07 cmd");
        let osc = format!("7501;id=p1:state=working:title=Tool:msg_b64={raw_msg}:progress=130");
        let agg = tracker.apply_osc(&osc);
        assert_eq!(
            agg.as_ref().and_then(|a| a.detail.as_deref()),
            Some("Tool — Approve cmd")
        );
        assert_eq!(
            agg.and_then(|a| a.progress),
            Some(PtyProgress {
                state: ProgressState::Normal,
                percent: Some(100),
            })
        );
    }

    fn b64_encode_for_test(input: &str) -> String {
        const TBL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let bytes = input.as_bytes();
        let mut out = String::new();
        for chunk in bytes.chunks(3) {
            let b0 = u32::from(chunk[0]);
            let b1 = u32::from(*chunk.get(1).unwrap_or(&0));
            let b2 = u32::from(*chunk.get(2).unwrap_or(&0));
            let n = (b0 << 16) | (b1 << 8) | b2;
            out.push(char::from(TBL[((n >> 18) & 0x3f) as usize]));
            out.push(char::from(TBL[((n >> 12) & 0x3f) as usize]));
            if chunk.len() > 1 {
                out.push(char::from(TBL[((n >> 6) & 0x3f) as usize]));
            }
            if chunk.len() > 2 {
                out.push(char::from(TBL[(n & 0x3f) as usize]));
            }
        }
        out
    }
}
