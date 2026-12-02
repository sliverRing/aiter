use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::hash::{BuildHasher, Hash, Hasher};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OpenFlags};
use serde_json::Value;

use crate::contracts::{AiSessionMessage, SessionCliKind};

use super::ai_parsers::{
    clean_single_line, finalize_parsed, is_absolute_local_path, make_session_message,
    normalize_history_path, truncate_chars, ParsedAiSession, SessionMetaInput,
};

#[derive(Debug, Clone, Default)]
pub struct AgyHint {
    pub cwd: Option<String>,
    pub title: Option<String>,
    pub is_child: bool,
}

pub fn decode_file_uri_to_path(raw_uri: &str) -> Option<String> {
    let trimmed = raw_uri.trim();
    let rest = trimmed
        .strip_prefix("file://localhost")
        .or_else(|| trimmed.strip_prefix("file://"))?;
    if rest.is_empty() {
        return None;
    }
    let bytes = rest.as_bytes();
    let mut decoded: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                if let Ok(b) = u8::try_from((h << 4) | l) {
                    decoded.push(b);
                    i += 3;
                    continue;
                }
            }
        }
        decoded.push(bytes[i]);
        i += 1;
    }
    let mut path_str = String::from_utf8(decoded).ok()?;
    if path_str.len() >= 3
        && path_str.starts_with('/')
        && path_str.as_bytes()[1].is_ascii_alphabetic()
        && path_str.as_bytes()[2] == b':'
    {
        path_str.remove(0);
    }
    let clean = normalize_history_path(&path_str, false);
    (!clean.is_empty()).then_some(clean)
}

fn first_workspace_path_from_uris_json(raw_json: &str) -> Option<String> {
    let trimmed = raw_json.trim();
    if trimmed.is_empty() {
        return None;
    }
    let val: Value = serde_json::from_str(trimmed).ok()?;
    let arr = val.as_array()?;
    for item in arr {
        if let Some(uri) = item.as_str() {
            if let Some(path) = decode_file_uri_to_path(uri) {
                return Some(path);
            }
        }
    }
    None
}

pub fn extract_active_agy_conversation_from_log(log_path: &Path) -> Option<String> {
    let file = File::open(log_path).ok()?;
    let mut latest_cid: Option<String> = None;
    for line in BufReader::new(file).lines().map_while(Result::ok) {
        for marker in [
            "Created conversation ",
            "Resuming conversation ",
            "Streaming conversation ",
        ] {
            if let Some(idx) = line.find(marker) {
                let after = &line[idx + marker.len()..];
                let token: String = after
                    .chars()
                    .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
                    .collect();
                if token.len() >= 8 {
                    latest_cid = Some(token);
                }
            }
        }
    }
    latest_cid
}

#[allow(clippy::too_many_lines)]
pub fn load_antigravity_hints(home_dir: &Path) -> HashMap<String, AgyHint> {
    let mut map: HashMap<String, AgyHint> = HashMap::new();

    let summary_db = home_dir.join(".gemini/antigravity-cli/conversation_summaries.db");
    if summary_db.is_file() {
        let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        if let Ok(conn) = Connection::open_with_flags(&summary_db, flags) {
            let _ = conn.busy_timeout(std::time::Duration::from_millis(1500));
            if let Ok(mut pstmt) = conn.prepare("SELECT conversation_id FROM conversation_parents")
            {
                if let Ok(rows) = pstmt.query_map([], |r| r.get::<_, String>(0)) {
                    for cid in rows.flatten() {
                        if !cid.trim().is_empty() {
                            map.entry(cid.trim().to_string()).or_default().is_child = true;
                        }
                    }
                }
            }
            if let Ok(mut stmt) = conn.prepare(
                "SELECT conversation_id, title, workspace_uris, parent_conversation_id, nesting_depth
                 FROM conversation_summaries",
            ) {
                if let Ok(rows) = stmt.query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, i64>(4)?,
                    ))
                }) {
                    for (cid, title, ws_uris, parent_id, depth) in rows.flatten() {
                        let cid_clean = cid.trim();
                        if cid_clean.is_empty() {
                            continue;
                        }
                        let entry = map.entry(cid_clean.to_string()).or_default();
                        if depth > 0 || !parent_id.trim().is_empty() {
                            entry.is_child = true;
                        }
                        if let Some(ws) = first_workspace_path_from_uris_json(&ws_uris) {
                            entry.cwd = Some(ws);
                        }
                        let t_clean = title.trim();
                        if !t_clean.is_empty() {
                            entry.title = Some(t_clean.to_string());
                        }
                    }
                }
            }
        }
    }

    let p = home_dir.join(".gemini/antigravity-cli/history.jsonl");
    if let Ok(file) = File::open(&p) {
        for line in BufReader::new(file).lines().map_while(Result::ok) {
            let Ok(val) = serde_json::from_str::<Value>(line.trim()) else {
                continue;
            };
            let Some(cid) = val
                .get("conversationId")
                .or_else(|| val.get("id"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            let entry = map.entry(cid.to_string()).or_default();
            if entry.cwd.is_none() {
                if let Some(ws) = val
                    .get("workspace")
                    .or_else(|| val.get("cwd"))
                    .or_else(|| val.get("projectRoot"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    entry.cwd = Some(ws.to_string());
                }
            }
            if entry.title.is_none() {
                if let Some(t) = val
                    .get("title")
                    .or_else(|| val.get("summary"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    entry.title = Some(t.to_string());
                }
            }
            if val
                .get("parentConversationId")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty())
            {
                entry.is_child = true;
            }
        }
    }

    let last_conv_path = home_dir.join(".gemini/antigravity-cli/cache/last_conversations.json");
    if let Ok(raw) = fs::read_to_string(&last_conv_path) {
        if let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(&raw) {
            for (k, v) in obj {
                if let Some(cid_str) = v.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    if is_absolute_local_path(&k) {
                        map.entry(cid_str.to_string()).or_default().cwd = Some(k);
                    }
                } else if let Some(cid_str) = v
                    .get("conversationId")
                    .or_else(|| v.get("id"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let entry = map.entry(cid_str.to_string()).or_default();
                    if is_absolute_local_path(&k) && entry.cwd.is_none() {
                        entry.cwd = Some(k);
                    }
                    if let Some(ws) = v.get("workspace").and_then(Value::as_str) {
                        if !ws.trim().is_empty() {
                            entry.cwd = Some(ws.trim().to_string());
                        }
                    }
                }
            }
        }
    }
    map
}

fn extract_agy_conversation_id(path: &Path) -> String {
    // Matches .../brain/<conversation-id>/.system_generated/logs/transcript.jsonl
    if let Some(conv_dir) = path
        .parent()
        .and_then(Path::parent)
        .and_then(Path::parent)
        .and_then(Path::file_name)
        .and_then(|s| s.to_str())
    {
        if path
            .parent()
            .and_then(Path::file_name)
            .and_then(|s| s.to_str())
            == Some("logs")
        {
            return conv_dir.to_string();
        }
    }
    path.file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string()
}

fn extract_user_request_tag(raw: &str) -> String {
    if let Some(start_idx) = raw.find("<USER_REQUEST>") {
        let after = &raw[start_idx + "<USER_REQUEST>".len()..];
        if let Some(end_idx) = after.find("</USER_REQUEST>") {
            return after[..end_idx].trim().to_string();
        }
    }
    raw.trim().to_string()
}

fn infer_repo_root_from_tool_path(raw_arg: &str) -> Option<String> {
    let unquoted = raw_arg.trim().trim_matches('"').trim();
    if !is_absolute_local_path(unquoted) {
        return None;
    }
    let clean = normalize_history_path(unquoted, false);
    let clean_lower = clean.to_ascii_lowercase();
    if clean.is_empty()
        || clean_lower.contains("/.gemini/antigravity")
        || clean_lower.starts_with("/tmp/")
        || clean_lower.contains("/appdata/local/temp/")
        || clean_lower.contains("/windows/temp/")
    {
        return None;
    }
    let mut cur = if Path::new(&clean).is_dir() {
        Some(clean)
    } else {
        clean.rsplit_once('/').map(|(parent, _)| {
            if parent.is_empty() {
                "/".to_string()
            } else if parent.len() == 2 && parent.ends_with(':') {
                format!("{parent}/")
            } else {
                parent.to_string()
            }
        })
    };
    let mut fallback_dir: Option<String> = None;
    while let Some(dir) = cur {
        let lower = dir.to_ascii_lowercase();
        let is_win_root = lower.len() == 3 && lower.ends_with(":/");
        let is_win_users = lower.len() == 8
            && lower.as_bytes().get(1) == Some(&b':')
            && lower.ends_with(":/users");
        if dir == "/"
            || dir == "/Users"
            || dir == "/Volumes"
            || dir == "/home"
            || is_win_root
            || is_win_users
        {
            break;
        }
        if fallback_dir.is_none() {
            fallback_dir = Some(dir.clone());
        }
        if Path::new(&dir).join(".git").exists() {
            return Some(dir);
        }
        cur = dir.rsplit_once('/').and_then(|(parent, _)| {
            if parent.is_empty() || (parent.len() == 2 && parent.ends_with(':')) {
                None
            } else {
                Some(parent.to_string())
            }
        });
    }
    fallback_dir
}

pub fn parse_antigravity_jsonl<S: BuildHasher>(
    path: &Path,
    hints: &HashMap<String, AgyHint, S>,
) -> Option<ParsedAiSession> {
    let session_id = extract_agy_conversation_id(path);
    if session_id.is_empty() {
        return None;
    }
    let hint = hints.get(&session_id);
    if hint.is_some_and(|h| h.is_child) {
        return None;
    }

    let file = File::open(path).ok()?;
    let mut cwd = hint.and_then(|h| h.cwd.clone()).unwrap_or_default();
    let native_title = hint.and_then(|h| h.title.clone());
    let mut last_ts: Option<String> = None;
    let mut messages: Vec<AiSessionMessage> = Vec::new();
    let mut first_non_slash_prompt: Option<String> = None;

    for line in BufReader::new(file).lines().map_while(Result::ok) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let ts = val
            .get("created_at")
            .or_else(|| val.get("timestamp"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        if let Some(ref ts_str) = ts {
            last_ts = Some(ts_str.clone());
        }

        let source = val.get("source").and_then(Value::as_str).unwrap_or("");
        let step_type = val.get("type").and_then(Value::as_str).unwrap_or("");
        let status = val.get("status").and_then(Value::as_str).unwrap_or("DONE");

        if step_type == "USER_INPUT" || source == "USER_EXPLICIT" {
            if let Some(raw_content) = val.get("content").and_then(Value::as_str) {
                let text = extract_user_request_tag(raw_content);
                if !text.is_empty() {
                    if first_non_slash_prompt.is_none() && !text.starts_with('/') {
                        first_non_slash_prompt = Some(text.clone());
                    }
                    messages.push(make_session_message("user", text, ts));
                }
            }
            continue;
        }

        if source == "MODEL" {
            if cwd.is_empty() {
                if let Some(calls) = val.get("tool_calls").and_then(Value::as_array) {
                    for call in calls {
                        let Some(args) = call.get("args") else {
                            continue;
                        };
                        let candidate = args
                            .get("Path")
                            .or_else(|| args.get("Cwd"))
                            .and_then(Value::as_str);
                        if let Some(inferred) = candidate.and_then(infer_repo_root_from_tool_path) {
                            cwd = inferred;
                            break;
                        }
                    }
                }
            }
            if status == "DONE"
                && matches!(
                    step_type,
                    "PLANNER_RESPONSE" | "FINAL_RESPONSE" | "MODEL_RESPONSE" | "ASSISTANT_RESPONSE"
                )
            {
                if let Some(reply) = val
                    .get("content")
                    .or_else(|| val.get("response"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    messages.push(make_session_message("assistant", reply.to_string(), ts));
                }
            }
        }
    }

    finalize_parsed(
        SessionMetaInput {
            cli_type: SessionCliKind::Antigravity,
            session_id,
            cwd,
            git_branch: None,
            native_title: native_title.or(first_non_slash_prompt),
            last_ts,
        },
        path,
        &messages,
    )
}

pub fn short_path_hash(input: &str) -> String {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    input.hash(&mut hasher);
    format!("{:012x}", hasher.finish() & 0xffff_ffff_ffff)
}

pub fn parse_aider_markdown_messages(raw: &str) -> (Option<String>, Vec<AiSessionMessage>) {
    let mut started_ts: Option<String> = None;
    let mut messages: Vec<AiSessionMessage> = Vec::new();
    let mut user_buf: Vec<String> = Vec::new();
    let mut assistant_buf: Vec<String> = Vec::new();

    let flush_user =
        |buf: &mut Vec<String>, out: &mut Vec<AiSessionMessage>, ts: &Option<String>| {
            if !buf.is_empty() {
                let joined = buf.join("\n").trim().to_string();
                buf.clear();
                if !joined.is_empty() {
                    out.push(make_session_message("user", joined, ts.clone()));
                }
            }
        };
    let flush_assistant =
        |buf: &mut Vec<String>, out: &mut Vec<AiSessionMessage>, ts: &Option<String>| {
            if !buf.is_empty() {
                let joined = buf.join("\n").trim().to_string();
                buf.clear();
                if !joined.is_empty() {
                    out.push(make_session_message("assistant", joined, ts.clone()));
                }
            }
        };

    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix("# aider chat started at ") {
            flush_user(&mut user_buf, &mut messages, &started_ts);
            flush_assistant(&mut assistant_buf, &mut messages, &started_ts);
            let ts_clean = rest.trim().replace(' ', "T");
            if !ts_clean.is_empty() {
                started_ts = Some(if ts_clean.ends_with('Z') {
                    ts_clean
                } else {
                    format!("{ts_clean}Z")
                });
            }
            continue;
        }
        if let Some(prompt_line) = line.strip_prefix("#### ") {
            flush_assistant(&mut assistant_buf, &mut messages, &started_ts);
            user_buf.push(prompt_line.to_string());
        } else if line == "####" {
            flush_assistant(&mut assistant_buf, &mut messages, &started_ts);
            user_buf.push(String::new());
        } else {
            flush_user(&mut user_buf, &mut messages, &started_ts);
            if line.starts_with("> ") || line == ">" {
                continue;
            }
            if !messages.is_empty() {
                assistant_buf.push(line.to_string());
            }
        }
    }
    flush_user(&mut user_buf, &mut messages, &started_ts);
    flush_assistant(&mut assistant_buf, &mut messages, &started_ts);
    (started_ts, messages)
}

pub fn split_aider_history_sessions(
    history_md_path: &Path,
    repo_cwd: &str,
    slices_dir: &Path,
) -> Vec<(PathBuf, ParsedAiSession)> {
    let Ok(raw) = fs::read_to_string(history_md_path) else {
        return Vec::new();
    };
    let mut raw_blocks: Vec<String> = Vec::new();
    let mut current = String::new();
    for line in raw.lines() {
        if line.starts_with("# aider chat started at ") && !current.trim().is_empty() {
            raw_blocks.push(std::mem::take(&mut current));
        }
        current.push_str(line);
        current.push('\n');
    }
    if !current.trim().is_empty() {
        raw_blocks.push(current);
    }

    let valid_blocks: Vec<(String, Option<String>, Vec<AiSessionMessage>)> = raw_blocks
        .into_iter()
        .filter_map(|blk| {
            let (ts, msgs) = parse_aider_markdown_messages(&blk);
            msgs.iter()
                .any(|m| m.role == "user" && !m.content.trim().is_empty())
                .then_some((blk, ts, msgs))
        })
        .collect();

    if valid_blocks.is_empty() {
        return Vec::new();
    }
    let _ = fs::create_dir_all(slices_dir);
    let resumed_dir = slices_dir
        .parent()
        .unwrap_or(slices_dir)
        .join("aider-resumed");
    let _ = fs::create_dir_all(&resumed_dir);
    let cwd_hash = short_path_hash(repo_cwd);
    let total = valid_blocks.len();
    let mut out = Vec::with_capacity(total);

    for (idx, (blk_text, ts, msgs)) in valid_blocks.into_iter().enumerate() {
        let is_latest = idx + 1 == total;
        let slice_name = if is_latest {
            format!("aider-{cwd_hash}-latest.md")
        } else {
            format!("aider-{cwd_hash}-{idx}.md")
        };
        let slice_path = slices_dir.join(&slice_name);
        let _ = fs::write(&slice_path, &blk_text);
        let session_id = if is_latest {
            format!("latest:{cwd_hash}")
        } else {
            let resumed_path = resumed_dir.join(&slice_name);
            if !resumed_path.exists() {
                let _ = fs::write(&resumed_path, &blk_text);
            }
            resumed_path.to_string_lossy().to_string()
        };
        if let Some(parsed) = finalize_parsed(
            SessionMetaInput {
                cli_type: SessionCliKind::Aider,
                session_id,
                cwd: repo_cwd.to_string(),
                git_branch: None,
                native_title: None,
                last_ts: ts,
            },
            history_md_path,
            &msgs,
        ) {
            out.push((slice_path, parsed));
        }
    }
    out
}

pub fn parse_aider_slice_file(path: &Path, fallback_cwd: &str) -> Option<ParsedAiSession> {
    let raw = fs::read_to_string(path).ok()?;
    let (ts, msgs) = parse_aider_markdown_messages(&raw);
    let sid = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("aider")
        .to_string();
    finalize_parsed(
        SessionMetaInput {
            cli_type: SessionCliKind::Aider,
            session_id: sid,
            cwd: fallback_cwd.to_string(),
            git_branch: None,
            native_title: None,
            last_ts: ts,
        },
        path,
        &msgs,
    )
}

pub fn read_opencode_session_messages(db_path: &Path, session_id: &str) -> Vec<AiSessionMessage> {
    if !db_path.is_file() || session_id.trim().is_empty() {
        return Vec::new();
    }
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let Ok(conn) = Connection::open_with_flags(db_path, flags) else {
        return Vec::new();
    };
    let _ = conn.busy_timeout(std::time::Duration::from_millis(1500));

    let mut parts_by_msg: HashMap<String, Vec<String>> = HashMap::new();
    if let Ok(mut part_stmt) = conn.prepare(
        "SELECT message_id, data FROM part WHERE session_id = ?1 ORDER BY time_created ASC, id ASC",
    ) {
        if let Ok(rows) = part_stmt.query_map(params![session_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        }) {
            for (msg_id, raw_json) in rows.flatten() {
                if let Ok(val) = serde_json::from_str::<Value>(&raw_json) {
                    let ptype = val.get("type").and_then(Value::as_str).unwrap_or("text");
                    if matches!(ptype, "text" | "input_text" | "output_text" | "") {
                        if let Some(txt) = val
                            .get("text")
                            .or_else(|| val.get("content"))
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        {
                            parts_by_msg
                                .entry(msg_id)
                                .or_default()
                                .push(txt.to_string());
                        }
                    }
                }
            }
        }
    }

    let mut out: Vec<AiSessionMessage> = Vec::new();
    let Ok(mut msg_stmt) = conn.prepare(
        "SELECT id, data, COALESCE(time_created, 0) FROM message WHERE session_id = ?1 ORDER BY time_created ASC, id ASC LIMIT 200",
    ) else {
        return out;
    };
    let Ok(rows) = msg_stmt.query_map(params![session_id], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, i64>(2)?,
        ))
    }) else {
        return out;
    };

    for (msg_id, data_str, ts_raw) in rows.flatten() {
        let Ok(val) = serde_json::from_str::<Value>(&data_str) else {
            continue;
        };
        let role = val.get("role").and_then(Value::as_str).unwrap_or("");
        if role != "user" && role != "assistant" {
            continue;
        }
        let text = parts_by_msg
            .remove(&msg_id)
            .map(|items| items.join("\n"))
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                val.get("text")
                    .or_else(|| val.get("content"))
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
            });
        let Some(content) = text else {
            continue;
        };
        let ts = (ts_raw > 0).then(|| {
            let secs = if ts_raw > 10_000_000_000 {
                ts_raw / 1000
            } else {
                ts_raw
            };
            chrono::DateTime::<chrono::Utc>::from_timestamp(secs, 0)
                .map_or_else(|| chrono::Utc::now().to_rfc3339(), |dt| dt.to_rfc3339())
        });
        out.push(make_session_message(role, content, ts));
    }
    out
}

pub fn summarize_opencode_messages(
    fallback_title: &str,
    messages: &[AiSessionMessage],
) -> (String, String, u32) {
    let count = u32::try_from(messages.len()).unwrap_or(u32::MAX).max(1);
    let clean_title = clean_single_line(fallback_title);
    let title = if clean_title.is_empty() || clean_title == "OpenCode session" {
        messages
            .iter()
            .find(|m| m.role == "user" && !m.content.trim().is_empty())
            .map_or_else(
                || "OpenCode session".to_string(),
                |m| truncate_chars(&clean_single_line(&m.content), 96),
            )
    } else {
        truncate_chars(&clean_title, 96)
    };
    let preview = messages
        .iter()
        .rfind(|m| !m.content.trim().is_empty())
        .map_or_else(
            || title.clone(),
            |m| truncate_chars(&clean_single_line(&m.content), 240),
        );
    (title, preview, count)
}

pub fn discover_known_project_roots(
    conn: &Connection,
    data_dir: &Path,
    extra_roots: &[String],
) -> Vec<String> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut roots: Vec<String> = Vec::new();
    let mut push_root = |raw: &str| {
        let trimmed = raw.trim();
        if trimmed.is_empty() || !is_absolute_local_path(trimmed) {
            return;
        }
        let norm = normalize_history_path(trimmed, cfg!(windows));
        if norm.is_empty() {
            return;
        }
        let dedup_key = if norm.as_bytes().get(1) == Some(&b':') {
            norm.to_ascii_lowercase()
        } else {
            norm.clone()
        };
        if seen.insert(dedup_key) {
            roots.push(norm);
        }
    };

    for r in extra_roots {
        push_root(r);
    }

    let projects_file = data_dir.join("projects.json");
    if let Ok(raw) = fs::read_to_string(&projects_file) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            if let Some(arr) = val.get("recentOrder").and_then(Value::as_array) {
                for item in arr {
                    if let Some(s) = item.as_str() {
                        push_root(s);
                    }
                }
            }
            if let Some(obj) = val.get("projects").and_then(Value::as_object) {
                for k in obj.keys() {
                    push_root(k);
                }
            }
        }
    }

    for sql in [
        "SELECT DISTINCT project_root FROM command_history WHERE project_root IS NOT NULL LIMIT 50",
        "SELECT DISTINCT cwd FROM ai_sessions WHERE cwd != '' LIMIT 80",
    ] {
        if let Ok(mut stmt) = conn.prepare(sql) {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                for r in rows.flatten() {
                    push_root(&r);
                }
            }
        }
    }
    roots
}
