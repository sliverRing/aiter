use std::collections::{HashMap, VecDeque};
use std::fs::{self, File};
use std::hash::BuildHasher;
use std::io::{BufRead, BufReader};
use std::path::Path;

use chrono::{DateTime, Utc};
use serde_json::Value;

use crate::contracts::{AiSessionMessage, SessionCliKind};

/// Tail window kept for detail UI / preview. Older messages are dropped while
/// scanning so 50–300 MB JSONL sessions do not retain every turn in memory.
pub(super) const MAX_PARSED_MESSAGES: usize = 200;
/// Hard cap for a single JSONL record. Oversized lines (typical base64 image
/// blobs) are skipped without buffering the whole line.
pub(super) const MAX_JSONL_LINE_BYTES: usize = 1_048_576;
/// Cap retained message body size so a single text field cannot dominate RAM.
const MAX_MESSAGE_CONTENT_CHARS: usize = 32_768;

/// Owned outcome for capped JSONL reads.
#[derive(Debug)]
pub(super) enum OwnedJsonlLine {
    Text(String),
    SkippedOversized,
    Eof,
}

/// Read one JSONL record with a hard byte cap. Oversized lines are discarded
/// up to the next newline without retaining their payload.
pub(super) fn next_jsonl_line(
    reader: &mut impl BufRead,
    buf: &mut Vec<u8>,
) -> std::io::Result<OwnedJsonlLine> {
    buf.clear();
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            if buf.is_empty() {
                return Ok(OwnedJsonlLine::Eof);
            }
            break;
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            if buf.len().saturating_add(pos) > MAX_JSONL_LINE_BYTES {
                reader.consume(pos + 1);
                return Ok(OwnedJsonlLine::SkippedOversized);
            }
            buf.extend_from_slice(&available[..pos]);
            reader.consume(pos + 1);
            break;
        }
        if buf.len().saturating_add(available.len()) > MAX_JSONL_LINE_BYTES {
            let n = available.len();
            reader.consume(n);
            loop {
                let rest = reader.fill_buf()?;
                if rest.is_empty() {
                    return Ok(OwnedJsonlLine::SkippedOversized);
                }
                if let Some(pos) = rest.iter().position(|&b| b == b'\n') {
                    reader.consume(pos + 1);
                    return Ok(OwnedJsonlLine::SkippedOversized);
                }
                let n = rest.len();
                reader.consume(n);
            }
        }
        buf.extend_from_slice(available);
        let n = available.len();
        reader.consume(n);
    }
    while buf.last() == Some(&b'\r') {
        buf.pop();
    }
    let line = String::from_utf8_lossy(buf).into_owned();
    Ok(OwnedJsonlLine::Text(line))
}

/// Streaming message window: keeps only the last [`MAX_PARSED_MESSAGES`] turns
/// while tracking full-file counts and the first title candidate.
#[derive(Debug, Default)]
pub(super) struct ParsedMessageBuf {
    messages: VecDeque<AiSessionMessage>,
    total: usize,
    non_injected: usize,
    first_title: Option<String>,
}

impl ParsedMessageBuf {
    pub(super) fn push(&mut self, mut msg: AiSessionMessage) {
        if msg.content.chars().count() > MAX_MESSAGE_CONTENT_CHARS {
            msg.content = truncate_chars(&msg.content, MAX_MESSAGE_CONTENT_CHARS);
        }
        self.total = self.total.saturating_add(1);
        if !msg.is_injected {
            self.non_injected = self.non_injected.saturating_add(1);
        }
        if self.first_title.is_none()
            && msg.role == "user"
            && !msg.is_injected
            && !msg.content.trim().is_empty()
        {
            self.first_title = Some(clean_single_line(&msg.content));
        }
        if self.messages.len() == MAX_PARSED_MESSAGES {
            self.messages.pop_front();
        }
        self.messages.push_back(msg);
    }

    pub(super) fn is_empty(&self) -> bool {
        self.total == 0
    }

    fn messages_slice(&self) -> Vec<AiSessionMessage> {
        self.messages.iter().cloned().collect()
    }
}

pub struct ParsedAiSession {
    pub cli_type: SessionCliKind,
    pub session_id: String,
    pub cwd: String,
    pub git_branch: Option<String>,
    pub title: String,
    pub preview: String,
    pub message_count: u32,
    pub updated_at: String,
    pub messages: Vec<AiSessionMessage>,
    pub created_ms: Option<i64>,
}

pub(super) fn is_absolute_local_path(raw: &str) -> bool {
    let trimmed = raw.trim();
    let clean = trimmed
        .strip_prefix(r"\\?\")
        .or_else(|| trimmed.strip_prefix("//?/"))
        .unwrap_or(trimmed);
    if clean.starts_with('/') {
        return true;
    }
    let bytes = clean.as_bytes();
    bytes.first().is_some_and(u8::is_ascii_alphabetic)
        && bytes.get(1) == Some(&b':')
        && matches!(bytes.get(2), Some(b'\\' | b'/'))
}

pub(super) fn normalize_history_path(raw: &str, normalize_msys: bool) -> String {
    let raw_trimmed = raw.trim();
    let trimmed = raw_trimmed
        .strip_prefix(r"\\?\")
        .or_else(|| raw_trimmed.strip_prefix("//?/"))
        .unwrap_or(raw_trimmed)
        .replace('\\', "/");
    if trimmed.is_empty() {
        return trimmed;
    }
    if normalize_msys {
        if let Some(msys) = crate::services::ansi::normalize_msys_drive_path(&trimmed) {
            return msys;
        }
    }
    if let Some(win) = crate::services::ansi::normalize_windows_drive_path(&trimmed) {
        return win;
    }
    if trimmed.len() > 1 {
        trimmed.trim_end_matches('/').to_string()
    } else {
        trimmed
    }
}

fn cwd_matches_root_str(cwd: &str, root: &str) -> bool {
    let norm_root_raw = normalize_history_path(root, cfg!(windows));
    let msys = cfg!(windows) || norm_root_raw.as_bytes().get(1) == Some(&b':');
    let norm_cwd = normalize_history_path(cwd, msys);
    let norm_root = if msys && !cfg!(windows) {
        normalize_history_path(root, true)
    } else {
        norm_root_raw
    };
    if norm_cwd.is_empty() || norm_root.is_empty() {
        return false;
    }
    let is_win =
        norm_cwd.as_bytes().get(1) == Some(&b':') && norm_root.as_bytes().get(1) == Some(&b':');
    let (lhs, rhs) = if is_win {
        (
            norm_cwd.to_ascii_lowercase(),
            norm_root.to_ascii_lowercase(),
        )
    } else {
        (norm_cwd, norm_root)
    };
    lhs == rhs
        || if rhs == "/" || (rhs.len() == 3 && rhs.ends_with(":/")) {
            lhs.starts_with(&rhs)
        } else {
            lhs.strip_prefix(&rhs)
                .is_some_and(|rest| rest.starts_with('/'))
        }
}

fn canonicalize_best_effort(raw: &str) -> Option<String> {
    let path = Path::new(raw);
    if let Ok(canon) = crate::services::platform::canonicalize_clean(path) {
        return Some(canon.to_string_lossy().to_string());
    }
    let mut tail = Vec::new();
    let mut cur = path;
    while let Some(name) = cur.file_name() {
        tail.push(name.to_os_string());
        let Some(parent) = cur.parent() else {
            break;
        };
        if parent.as_os_str().is_empty() {
            break;
        }
        if let Ok(mut canon) = crate::services::platform::canonicalize_clean(parent) {
            for seg in tail.into_iter().rev() {
                canon.push(seg);
            }
            return Some(canon.to_string_lossy().to_string());
        }
        cur = parent;
    }
    None
}

pub(super) fn cwd_matches_root(cwd: &str, root: &str) -> bool {
    if cwd_matches_root_str(cwd, root) {
        return true;
    }
    let canon_cwd = canonicalize_best_effort(cwd);
    let canon_root = canonicalize_best_effort(root);
    if canon_cwd.is_none() && canon_root.is_none() {
        return false;
    }
    cwd_matches_root_str(
        canon_cwd.as_deref().unwrap_or(cwd),
        canon_root.as_deref().unwrap_or(root),
    )
}

pub(super) fn truncate_chars(s: &str, max_chars: usize) -> String {
    let trimmed = s.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let prefix: String = trimmed.chars().take(max_chars).collect();
    format!("{prefix}…")
}

fn file_mtime_rfc3339(path: &Path) -> String {
    fs::metadata(path).and_then(|m| m.modified()).map_or_else(
        |_| Utc::now().to_rfc3339(),
        |t| DateTime::<Utc>::from(t).to_rfc3339(),
    )
}

fn extract_text_from_value(val: &Value) -> String {
    if let Some(s) = val.as_str() {
        return s.trim().to_string();
    }
    if let Some(arr) = val.as_array() {
        let mut parts = Vec::new();
        for item in arr {
            if let Some(s) = item.as_str() {
                if !s.trim().is_empty() {
                    parts.push(s.trim().to_string());
                }
                continue;
            }
            let kind = item.get("type").and_then(Value::as_str).unwrap_or("");
            if matches!(kind, "" | "text" | "input_text" | "output_text") {
                if let Some(txt) = item.get("text").and_then(Value::as_str) {
                    if !txt.trim().is_empty() {
                        parts.push(txt.trim().to_string());
                    }
                }
            }
        }
        return parts.join("\n");
    }
    if let Some(obj) = val.as_object() {
        if let Some(txt) = obj.get("text").and_then(Value::as_str) {
            return txt.trim().to_string();
        }
        if let Some(parts) = obj.get("parts") {
            return extract_text_from_value(parts);
        }
    }
    String::new()
}

fn non_empty_str(val: Option<&Value>) -> Option<String> {
    val.and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub(super) fn clean_single_line(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[must_use]
pub fn classify_injected_user_message(text: &str) -> Option<&'static str> {
    let trimmed = text.trim_start();
    if trimmed.is_empty() {
        return None;
    }
    let head: String = trimmed.chars().take(320).collect();
    if trimmed.starts_with("# AGENTS.md instructions")
        || trimmed.starts_with("<INSTRUCTIONS>")
        || (trimmed.starts_with("# ") && head.contains("<INSTRUCTIONS>"))
    {
        return Some("agents_md");
    }
    if trimmed.starts_with("<environment_context>") {
        return Some("environment_context");
    }
    if trimmed.starts_with("<permissions instructions>")
        || trimmed.starts_with("<collaboration_mode>")
        || trimmed.starts_with("<user_instructions>")
        || trimmed.starts_with("<system-reminder>")
        || trimmed.starts_with("<turn_aborted>")
        || trimmed.starts_with("<app-context>")
    {
        return Some("system_instructions");
    }
    if trimmed.starts_with("<local-command-caveat>")
        || trimmed.starts_with("<command-name>")
        || trimmed.starts_with("<local-command-stdout>")
        || trimmed.starts_with("<command-message>")
    {
        return Some("local_command");
    }
    None
}

pub(super) fn make_session_message(
    role: &str,
    content: String,
    timestamp: Option<String>,
) -> AiSessionMessage {
    let injected_label = if role == "user" {
        classify_injected_user_message(&content).map(str::to_string)
    } else {
        None
    };
    let is_injected = injected_label.is_some();
    AiSessionMessage {
        role: role.to_string(),
        content,
        timestamp,
        is_injected,
        injected_label,
    }
}

pub(super) struct SessionMetaInput {
    pub cli_type: SessionCliKind,
    pub session_id: String,
    pub cwd: String,
    pub git_branch: Option<String>,
    pub native_title: Option<String>,
    pub last_ts: Option<String>,
    pub parent_id: Option<String>,
    pub created_ms: Option<i64>,
}

pub(super) fn finalize_parsed(
    meta: SessionMetaInput,
    path: &Path,
    buf: &ParsedMessageBuf,
) -> Option<ParsedAiSession> {
    if meta.session_id.is_empty() || (buf.is_empty() && meta.parent_id.is_none()) {
        return None;
    }
    let effective_count = if buf.non_injected > 0 {
        buf.non_injected
    } else {
        buf.total
    };
    let message_count = u32::try_from(effective_count).unwrap_or(u32::MAX);
    let messages = buf.messages_slice();

    let chosen_native = meta
        .native_title
        .map(|t| clean_single_line(&t))
        .filter(|t| !t.is_empty() && classify_injected_user_message(t).is_none());

    let title_raw = chosen_native
        .or_else(|| {
            buf.first_title
                .clone()
                .filter(|t| classify_injected_user_message(t).is_none())
        })
        .unwrap_or_else(|| {
            messages
                .iter()
                .find(|m| m.role == "user" && !m.is_injected && !m.content.trim().is_empty())
                .or_else(|| {
                    messages
                        .iter()
                        .find(|m| !m.is_injected && !m.content.trim().is_empty())
                })
                .or_else(|| messages.first())
                .map_or_else(|| "Codex".to_owned(), |m| clean_single_line(&m.content))
        });
    let title = truncate_chars(&title_raw, 96);

    let preview = messages
        .iter()
        .rfind(|m| !m.is_injected && !m.content.trim().is_empty())
        .or_else(|| messages.iter().rfind(|m| !m.content.trim().is_empty()))
        .map_or_default(|m| truncate_chars(&clean_single_line(&m.content), 240));

    let updated_at = meta.last_ts.unwrap_or_else(|| file_mtime_rfc3339(path));

    Some(ParsedAiSession {
        cli_type: meta.cli_type,
        session_id: meta.session_id,
        cwd: meta.cwd,
        git_branch: meta.git_branch,
        title,
        preview,
        message_count,
        updated_at,
        messages,
        created_ms: meta.created_ms,
    })
}

pub fn parse_claude_jsonl(path: &Path) -> Option<ParsedAiSession> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let mut line_buf = Vec::new();
    let mut session_id = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();
    let mut cwd = String::new();
    let mut git_branch = None;
    let mut last_ts = None;
    let mut custom_title = None;
    let mut ai_title = None;
    let mut summary_title = None;
    let mut messages = ParsedMessageBuf::default();

    loop {
        let line = match next_jsonl_line(&mut reader, &mut line_buf) {
            Ok(OwnedJsonlLine::Text(line)) => line,
            Ok(OwnedJsonlLine::SkippedOversized) => continue,
            Ok(OwnedJsonlLine::Eof) | Err(_) => break,
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if let Some(sid) = non_empty_str(val.get("sessionId")) {
            session_id = sid;
        }
        if let Some(dir) = non_empty_str(val.get("cwd")) {
            cwd = dir;
        }
        if let Some(branch) = non_empty_str(val.get("gitBranch")) {
            git_branch = Some(branch);
        }
        if let Some(ts) = non_empty_str(val.get("timestamp")) {
            last_ts = Some(ts);
        }
        let kind = val.get("type").and_then(Value::as_str).unwrap_or("");
        if kind == "custom-title" {
            if let Some(t) = non_empty_str(val.get("customTitle")) {
                custom_title = Some(t);
            }
            continue;
        }
        if kind == "ai-title" {
            if let Some(t) = non_empty_str(val.get("aiTitle")) {
                ai_title = Some(t);
            }
            continue;
        }
        if kind == "summary" {
            if let Some(t) = non_empty_str(val.get("summary")) {
                summary_title = Some(t);
            }
            continue;
        }
        if val.get("isMeta").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        if kind != "user" && kind != "assistant" {
            continue;
        }
        let Some(content_val) = val.get("message").and_then(|m| m.get("content")) else {
            continue;
        };
        let text = extract_text_from_value(content_val);
        if text.is_empty() {
            continue;
        }
        messages.push(make_session_message(
            kind,
            text,
            non_empty_str(val.get("timestamp")),
        ));
    }

    finalize_parsed(
        SessionMetaInput {
            cli_type: SessionCliKind::Claude,
            parent_id: None,
            created_ms: None,
            session_id,
            cwd,
            git_branch,
            native_title: custom_title.or(ai_title).or(summary_title),
            last_ts,
        },
        path,
        &messages,
    )
}

fn extract_codex_fallback_id(path: &Path) -> String {
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
    if stem.len() >= 36 {
        let tail = &stem[stem.len() - 36..];
        if tail.chars().filter(|c| *c == '-').count() == 4 {
            return tail.to_string();
        }
    }
    stem.to_string()
}

#[allow(clippy::too_many_lines)]
pub fn parse_codex_jsonl<S: BuildHasher>(
    path: &Path,
    codex_titles: &HashMap<String, String, S>,
) -> Option<ParsedAiSession> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let mut line_buf = Vec::new();
    let mut session_id = extract_codex_fallback_id(path);
    let mut cwd = String::new();
    let mut git_branch = None;
    let mut meta_title = None;
    let mut parent_id = None;
    let mut created_ms = None;
    let mut last_ts = None;
    let mut resp_messages = ParsedMessageBuf::default();
    let mut evt_messages = ParsedMessageBuf::default();

    loop {
        let line = match next_jsonl_line(&mut reader, &mut line_buf) {
            Ok(OwnedJsonlLine::Text(line)) => line,
            Ok(OwnedJsonlLine::SkippedOversized) => continue,
            Ok(OwnedJsonlLine::Eof) | Err(_) => break,
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let ts = non_empty_str(val.get("timestamp"));
        if let Some(ref ts_str) = ts {
            last_ts = Some(ts_str.clone());
        }
        let kind = val.get("type").and_then(Value::as_str).unwrap_or("");
        let Some(payload) = val.get("payload") else {
            continue;
        };
        if kind == "session_meta" {
            parent_id = non_empty_str(payload.get("forked_from_id"));
            created_ms = payload
                .get("timestamp")
                .and_then(Value::as_str)
                .or(ts.as_deref())
                .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                .map(|ts| ts.timestamp_millis());
            if let Some(src_val) = payload.get("source") {
                let is_subagent = src_val
                    .as_object()
                    .is_some_and(|obj| obj.contains_key("subagent"))
                    || src_val
                        .as_str()
                        .is_some_and(|s| s.to_ascii_lowercase().contains("subagent"));
                if is_subagent {
                    return None;
                }
            }
            if non_empty_str(payload.get("attached_thread_parent_id")).is_some() {
                return None;
            }
            if let Some(id) = non_empty_str(payload.get("id")) {
                session_id = id;
            }
            if let Some(dir) = non_empty_str(payload.get("cwd")) {
                cwd = dir;
            }
            if let Some(branch) = non_empty_str(payload.get("git").and_then(|g| g.get("branch"))) {
                git_branch = Some(branch);
            }
            if let Some(title) = non_empty_str(
                payload
                    .get("title")
                    .or_else(|| payload.get("thread_name"))
                    .or_else(|| payload.get("name")),
            ) {
                meta_title = Some(title);
            }
            if let Some(pts) = non_empty_str(payload.get("timestamp")) {
                last_ts = Some(pts);
            }
        } else if kind == "response_item" {
            let role = payload.get("role").and_then(Value::as_str).unwrap_or("");
            if role == "user" || role == "assistant" {
                let text = payload
                    .get("content")
                    .map_or_else(String::new, extract_text_from_value);
                if !text.is_empty() {
                    resp_messages.push(make_session_message(role, text, ts));
                }
            }
        } else if kind == "event_msg" {
            let ev_type = payload.get("type").and_then(Value::as_str).unwrap_or("");
            let role = match ev_type {
                "user_message" => Some("user"),
                "agent_message" => Some("assistant"),
                _ => None,
            };
            if let Some(r) = role {
                if let Some(msg) = non_empty_str(payload.get("message")) {
                    evt_messages.push(make_session_message(r, msg, ts));
                }
            }
        }
    }

    let chosen = if resp_messages.is_empty() {
        &evt_messages
    } else {
        &resp_messages
    };
    let native_title = codex_titles.get(&session_id).cloned().or(meta_title);
    finalize_parsed(
        SessionMetaInput {
            cli_type: SessionCliKind::Codex,
            parent_id,
            created_ms,
            session_id,
            cwd,
            git_branch,
            native_title,
            last_ts,
        },
        path,
        chosen,
    )
}

pub fn parse_session_file<S: BuildHasher>(
    cli_type: SessionCliKind,
    path: &Path,
    codex_titles: &HashMap<String, String, S>,
) -> Option<ParsedAiSession> {
    match cli_type {
        SessionCliKind::Claude => parse_claude_jsonl(path),
        SessionCliKind::Codex => parse_codex_jsonl(path, codex_titles),
        SessionCliKind::Antigravity => {
            let empty_hints = HashMap::new();
            super::ai_parsers_extra::parse_antigravity_jsonl(path, &empty_hints)
        }
        SessionCliKind::Opencode => None,
    }
}
