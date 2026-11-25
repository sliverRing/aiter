use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::Path;

use chrono::{DateTime, Utc};
use serde_json::Value;

use crate::contracts::{AiSessionMessage, SessionCliKind};

const MAX_PARSED_MESSAGES: usize = 200;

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
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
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

fn finalize_parsed(
    cli_type: SessionCliKind,
    session_id: String,
    cwd: String,
    git_branch: Option<String>,
    last_ts: Option<String>,
    path: &Path,
    all_messages: &[AiSessionMessage],
) -> Option<ParsedAiSession> {
    if session_id.is_empty() || all_messages.is_empty() {
        return None;
    }
    let message_count = u32::try_from(all_messages.len()).unwrap_or(u32::MAX);
    let first_user = all_messages
        .iter()
        .find(|m| m.role == "user" && !m.content.trim().is_empty())
        .or_else(|| all_messages.first())
        .map_or_else(|| session_id.clone(), |m| truncate_chars(&m.content, 120));
    let preview = all_messages
        .iter()
        .rfind(|m| !m.content.trim().is_empty())
        .map(|m| truncate_chars(&m.content, 280))
        .unwrap_or_default();
    let start = all_messages.len().saturating_sub(MAX_PARSED_MESSAGES);
    let messages = all_messages[start..].to_vec();
    let updated_at = last_ts.unwrap_or_else(|| file_mtime_rfc3339(path));

    Some(ParsedAiSession {
        cli_type,
        session_id,
        cwd,
        git_branch,
        title: first_user,
        preview,
        message_count,
        updated_at,
        messages,
    })
}

pub fn parse_claude_jsonl(path: &Path) -> Option<ParsedAiSession> {
    let file = File::open(path).ok()?;
    let reader = BufReader::new(file);
    let mut session_id = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();
    let mut cwd = String::new();
    let mut git_branch = None;
    let mut last_ts = None;
    let mut messages = Vec::new();

    for line in reader.lines().map_while(Result::ok) {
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
        if val.get("isMeta").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let kind = val.get("type").and_then(Value::as_str).unwrap_or("");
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
        messages.push(AiSessionMessage {
            role: kind.to_string(),
            content: text,
            timestamp: non_empty_str(val.get("timestamp")),
        });
    }

    finalize_parsed(
        SessionCliKind::Claude,
        session_id,
        cwd,
        git_branch,
        last_ts,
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

pub fn parse_codex_jsonl(path: &Path) -> Option<ParsedAiSession> {
    let file = File::open(path).ok()?;
    let reader = BufReader::new(file);
    let mut session_id = extract_codex_fallback_id(path);
    let mut cwd = String::new();
    let mut git_branch = None;
    let mut last_ts = None;
    let mut resp_messages = Vec::new();
    let mut evt_messages = Vec::new();

    for line in reader.lines().map_while(Result::ok) {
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
            if let Some(id) = non_empty_str(payload.get("id")) {
                session_id = id;
            }
            if let Some(dir) = non_empty_str(payload.get("cwd")) {
                cwd = dir;
            }
            if let Some(branch) = non_empty_str(payload.get("git").and_then(|g| g.get("branch"))) {
                git_branch = Some(branch);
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
                    resp_messages.push(AiSessionMessage {
                        role: role.to_string(),
                        content: text,
                        timestamp: ts,
                    });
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
                    evt_messages.push(AiSessionMessage {
                        role: r.to_string(),
                        content: msg,
                        timestamp: ts,
                    });
                }
            }
        }
    }

    let chosen = if resp_messages.is_empty() {
        evt_messages
    } else {
        resp_messages
    };
    finalize_parsed(
        SessionCliKind::Codex,
        session_id,
        cwd,
        git_branch,
        last_ts,
        path,
        &chosen,
    )
}

fn normalize_gemini_role(raw: &str) -> Option<&'static str> {
    match raw {
        "user" => Some("user"),
        "gemini" | "model" | "assistant" => Some("assistant"),
        _ => None,
    }
}

pub fn parse_gemini_chat(path: &Path) -> Option<ParsedAiSession> {
    let raw = fs::read_to_string(path).ok()?;
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();
    let mut session_id = stem;
    let mut cwd = String::new();
    let mut last_ts = None;
    let mut messages = Vec::new();

    if let Ok(doc) = serde_json::from_str::<Value>(&raw) {
        if let Some(sid) = non_empty_str(doc.get("sessionId")) {
            session_id = sid;
        }
        if let Some(dir) = non_empty_str(doc.get("cwd")) {
            cwd = dir;
        }
        if let Some(ts) = non_empty_str(doc.get("lastUpdated")) {
            last_ts = Some(ts);
        }
        if let Some(arr) = doc.get("messages").and_then(Value::as_array) {
            for item in arr {
                let role_raw = item
                    .get("type")
                    .or_else(|| item.get("role"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let Some(role) = normalize_gemini_role(role_raw) else {
                    continue;
                };
                let text = item
                    .get("content")
                    .or_else(|| item.get("parts"))
                    .map_or_else(String::new, extract_text_from_value);
                if text.is_empty() {
                    continue;
                }
                let ts = non_empty_str(item.get("timestamp"));
                if let Some(ref ts_str) = ts {
                    last_ts = Some(ts_str.clone());
                }
                messages.push(AiSessionMessage {
                    role: role.to_string(),
                    content: text,
                    timestamp: ts,
                });
            }
        }
    } else {
        for line in raw.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(item) = serde_json::from_str::<Value>(trimmed) else {
                continue;
            };
            if let Some(sid) = non_empty_str(item.get("sessionId")) {
                session_id = sid;
            }
            if let Some(dir) = non_empty_str(item.get("cwd")) {
                cwd = dir;
            }
            let role_raw = item
                .get("role")
                .or_else(|| item.get("type"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let Some(role) = normalize_gemini_role(role_raw) else {
                continue;
            };
            let text = item
                .get("content")
                .or_else(|| item.get("parts"))
                .map_or_else(String::new, extract_text_from_value);
            if !text.is_empty() {
                let ts = non_empty_str(item.get("timestamp"));
                if let Some(ref ts_str) = ts {
                    last_ts = Some(ts_str.clone());
                }
                messages.push(AiSessionMessage {
                    role: role.to_string(),
                    content: text,
                    timestamp: ts,
                });
            }
        }
    }

    finalize_parsed(
        SessionCliKind::Gemini,
        session_id,
        cwd,
        None,
        last_ts,
        path,
        &messages,
    )
}

pub fn parse_session_file(cli_type: SessionCliKind, path: &Path) -> Option<ParsedAiSession> {
    match cli_type {
        SessionCliKind::Claude => parse_claude_jsonl(path),
        SessionCliKind::Codex => parse_codex_jsonl(path),
        SessionCliKind::Gemini => parse_gemini_chat(path),
    }
}
