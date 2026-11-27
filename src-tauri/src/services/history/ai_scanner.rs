use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::UNIX_EPOCH;

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::Value;

use crate::contracts::{AiSessionDetail, AiSessionSummary, HistoryScope, SessionCliKind};
use crate::error::{AppError, ErrorCode};
use crate::services::env_probe::find_executable_in_path;

use super::ai_parsers::parse_session_file;
use super::ai_parsers_extra::{
    discover_known_project_roots, load_antigravity_hints, parse_antigravity_jsonl,
    read_opencode_session_messages, split_aider_history_sessions, summarize_opencode_messages,
};
use super::db::{build_fts_query, map_sqlite_err};

const MAX_SCAN_FILES: usize = 500;

pub fn cli_kind_str(kind: SessionCliKind) -> &'static str {
    match kind {
        SessionCliKind::Claude => "claude",
        SessionCliKind::Codex => "codex",
        SessionCliKind::Antigravity => "antigravity",
        SessionCliKind::Aider => "aider",
        SessionCliKind::Opencode => "opencode",
    }
}

pub fn parse_cli_kind(raw: &str) -> SessionCliKind {
    match raw {
        "codex" => SessionCliKind::Codex,
        "antigravity" => SessionCliKind::Antigravity,
        "aider" => SessionCliKind::Aider,
        "opencode" => SessionCliKind::Opencode,
        _ => SessionCliKind::Claude,
    }
}

fn cwd_matches_root(cwd: &str, root: &str) -> bool {
    let norm_cwd = cwd.trim().trim_end_matches('/');
    let norm_root = root.trim().trim_end_matches('/');
    if norm_cwd.is_empty() || norm_root.is_empty() {
        return false;
    }
    norm_cwd == norm_root
        || norm_cwd
            .strip_prefix(norm_root)
            .is_some_and(|rest| rest.starts_with('/'))
}

pub fn resolve_git_worktree_roots(project_root: &str, path_env: Option<&str>) -> Vec<String> {
    let mut roots = Vec::new();
    let canon_main = fs::canonicalize(project_root)
        .unwrap_or_else(|_| PathBuf::from(project_root))
        .to_string_lossy()
        .to_string();
    roots.push(canon_main);

    let merged_path = crate::services::env_probe::merge_fallback_paths(path_env.unwrap_or(""));
    let git_bin = find_executable_in_path("git", &merged_path).map_or_else(
        || "git".to_string(),
        |resolved| resolved.to_string_lossy().to_string(),
    );
    let Ok(out) = Command::new(&git_bin)
        .args(["-C", project_root, "worktree", "list", "--porcelain"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    else {
        return roots;
    };
    if !out.status.success() {
        return roots;
    }
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        if let Some(raw_path) = line.strip_prefix("worktree ") {
            let trimmed = raw_path.trim();
            if !trimmed.is_empty() {
                let norm = fs::canonicalize(trimmed)
                    .unwrap_or_else(|_| PathBuf::from(trimmed))
                    .to_string_lossy()
                    .to_string();
                if !roots.contains(&norm) {
                    roots.push(norm);
                }
            }
        }
    }
    roots
}

fn file_mtime_secs(path: &Path) -> i64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .and_then(|d| i64::try_from(d.as_secs()).ok())
        .unwrap_or(0)
}

fn collect_files_recursive(
    dir: &Path,
    depth: usize,
    cli_type: SessionCliKind,
    out: &mut Vec<(SessionCliKind, PathBuf, i64)>,
) {
    if !dir.is_dir() {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(ftype) = entry.file_type() else {
            continue;
        };
        if ftype.is_dir() {
            if depth > 0 {
                collect_files_recursive(&path, depth - 1, cli_type, out);
            }
            continue;
        }
        if !ftype.is_file() {
            continue;
        }
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        if ext != "jsonl" {
            continue;
        }
        let mtime = file_mtime_secs(&path);
        out.push((cli_type, path, mtime));
    }
}

fn row_to_summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<AiSessionSummary> {
    let cli_raw: String = row.get(1)?;
    let msg_cnt: i64 = row.get(7)?;
    let archived_path: Option<String> = row.get(8)?;
    let pinned_int: i64 = row.get(9)?;
    Ok(AiSessionSummary {
        id: row.get(0)?,
        cli_type: parse_cli_kind(&cli_raw),
        session_id: row.get(2)?,
        cwd: row.get(3)?,
        git_branch: row.get(4)?,
        title: row.get(5)?,
        preview: row.get(6)?,
        message_count: u32::try_from(msg_cnt.max(0)).unwrap_or(u32::MAX),
        pinned: pinned_int != 0,
        archived: archived_path.is_some(),
        updated_at: row.get(10)?,
    })
}

fn insert_codex_title(map: &mut HashMap<String, String>, id: String, candidate: &str) {
    let clean = candidate.trim();
    if id.trim().is_empty() || clean.is_empty() {
        return;
    }
    match map.get(&id) {
        Some(existing) if existing != "Guardian review" => {}
        Some(_) if clean == "Guardian review" => {}
        _ => {
            map.insert(id, clean.to_string());
        }
    }
}

pub fn load_codex_title_map(home_dir: &Path) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let idx_path = home_dir.join(".codex/session_index.jsonl");
    if let Ok(file) = File::open(&idx_path) {
        for line in BufReader::new(file).lines().map_while(Result::ok) {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                if let (Some(id), Some(name)) = (
                    val.get("id").and_then(Value::as_str),
                    val.get("thread_name").and_then(Value::as_str),
                ) {
                    insert_codex_title(&mut map, id.to_string(), name);
                }
            }
        }
    }

    let db_path = home_dir.join(".codex/state_5.sqlite");
    if db_path.is_file() {
        let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        if let Ok(conn) = Connection::open_with_flags(&db_path, flags) {
            if let Ok(mut stmt) = conn.prepare(
                "SELECT id, name, title FROM threads WHERE (name IS NOT NULL AND name != '') OR (title IS NOT NULL AND title != '')",
            ) {
                if let Ok(rows) = stmt.query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ))
                }) {
                    for row in rows.flatten() {
                        let candidate = row
                            .1
                            .as_deref()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .or_else(|| row.2.as_deref().map(str::trim).filter(|s| !s.is_empty()));
                        if let Some(title) = candidate {
                            insert_codex_title(&mut map, row.0, title);
                        }
                    }
                }
            }
        }
    }

    map
}

fn collect_antigravity_transcripts(home_dir: &Path, out: &mut Vec<(SessionCliKind, PathBuf, i64)>) {
    for rel in [".gemini/antigravity-cli/brain", ".gemini/antigravity/brain"] {
        let brain_dir = home_dir.join(rel);
        let Ok(entries) = fs::read_dir(&brain_dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let conv_dir = entry.path();
            if !conv_dir.is_dir() {
                continue;
            }
            let transcript = conv_dir.join(".system_generated/logs/transcript.jsonl");
            if transcript.is_file() {
                let mtime = file_mtime_secs(&transcript);
                out.push((SessionCliKind::Antigravity, transcript, mtime));
            }
        }
    }
}

pub fn scan_ai_sessions(
    conn: &Connection,
    home_dir: &Path,
    data_dir: &Path,
    extra_roots: &[String],
) -> Result<u32, AppError> {
    conn.execute(
        "DELETE FROM ai_sessions_fts WHERE id IN (SELECT id FROM ai_sessions WHERE cli_type NOT IN ('claude', 'codex', 'antigravity', 'aider', 'opencode'))",
        [],
    )
    .map_err(|err| map_sqlite_err(&err))?;
    conn.execute(
        "DELETE FROM ai_sessions WHERE cli_type NOT IN ('claude', 'codex', 'antigravity', 'aider', 'opencode')",
        [],
    )
    .map_err(|err| map_sqlite_err(&err))?;

    let mut candidates = Vec::new();
    collect_files_recursive(
        &home_dir.join(".claude/projects"),
        2,
        SessionCliKind::Claude,
        &mut candidates,
    );
    collect_files_recursive(
        &home_dir.join(".codex/sessions"),
        4,
        SessionCliKind::Codex,
        &mut candidates,
    );
    collect_files_recursive(
        &home_dir.join(".codex/archived_sessions"),
        4,
        SessionCliKind::Codex,
        &mut candidates,
    );
    collect_antigravity_transcripts(home_dir, &mut candidates);
    candidates.sort_by(|a, b| b.2.cmp(&a.2));
    candidates.truncate(MAX_SCAN_FILES);

    let codex_titles = load_codex_title_map(home_dir);
    let agy_hints = load_antigravity_hints(home_dir);
    let mut updated_count: u32 = 0;
    for (cli_type, path, mtime) in candidates {
        let source_str = path.to_string_lossy().to_string();
        let existing_mtime: Option<i64> = conn
            .query_row(
                "SELECT source_mtime FROM ai_sessions WHERE source_path = ?1",
                params![source_str],
                |r| r.get(0),
            )
            .optional()
            .map_err(|err| map_sqlite_err(&err))?;
        if existing_mtime == Some(mtime) {
            continue;
        }
        let parsed_opt = if cli_type == SessionCliKind::Antigravity {
            parse_antigravity_jsonl(&path, &agy_hints)
        } else {
            parse_session_file(cli_type, &path, &codex_titles)
        };
        let Some(parsed) = parsed_opt else {
            continue;
        };
        let cli_str = cli_kind_str(parsed.cli_type);
        let row_id = format!("{cli_str}:{}", parsed.session_id);
        conn.execute(
            "INSERT INTO ai_sessions (id, cli_type, session_id, cwd, git_branch, title, preview, message_count, source_path, archived_path, pinned, updated_at, source_mtime)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL, 0, ?10, ?11)
             ON CONFLICT(cli_type, session_id) DO UPDATE SET
               cwd = excluded.cwd,
               git_branch = excluded.git_branch,
               title = excluded.title,
               preview = excluded.preview,
               message_count = excluded.message_count,
               source_path = excluded.source_path,
               updated_at = excluded.updated_at,
               source_mtime = excluded.source_mtime",
            params![
                row_id,
                cli_str,
                parsed.session_id,
                parsed.cwd,
                parsed.git_branch,
                parsed.title,
                parsed.preview,
                i64::from(parsed.message_count),
                source_str,
                parsed.updated_at,
                mtime
            ],
        )
        .map_err(|err| map_sqlite_err(&err))?;
        conn.execute("DELETE FROM ai_sessions_fts WHERE id = ?1", params![row_id])
            .map_err(|err| map_sqlite_err(&err))?;
        conn.execute(
            "INSERT INTO ai_sessions_fts (id, title, preview, cwd) VALUES (?1, ?2, ?3, ?4)",
            params![row_id, parsed.title, parsed.preview, parsed.cwd],
        )
        .map_err(|err| map_sqlite_err(&err))?;
        updated_count = updated_count.saturating_add(1);
    }

    updated_count = updated_count.saturating_add(scan_aider_histories(conn, data_dir, extra_roots));
    updated_count = updated_count.saturating_add(scan_opencode_sqlite(conn, home_dir));
    Ok(updated_count)
}

fn scan_aider_histories(conn: &Connection, data_dir: &Path, extra_roots: &[String]) -> u32 {
    let roots = discover_known_project_roots(conn, data_dir, extra_roots);
    let slices_dir = data_dir.join("aider-slices");
    let mut added = 0u32;
    for repo in roots {
        let hist_path = Path::new(&repo).join(".aider.chat.history.md");
        if !hist_path.is_file() {
            continue;
        }
        let mtime = file_mtime_secs(&hist_path);
        let prev_mtime: Option<i64> = conn
            .query_row(
                "SELECT MAX(source_mtime) FROM ai_sessions WHERE cli_type = 'aider' AND cwd = ?1",
                params![repo],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten();
        if prev_mtime == Some(mtime) {
            continue;
        }
        for (slice_path, parsed) in split_aider_history_sessions(&hist_path, &repo, &slices_dir) {
            let row_id = format!("aider:{}", parsed.session_id);
            let slice_str = slice_path.to_string_lossy().to_string();
            if conn
                .execute(
                    "INSERT INTO ai_sessions (id, cli_type, session_id, cwd, git_branch, title, preview, message_count, source_path, archived_path, pinned, updated_at, source_mtime)
                     VALUES (?1, 'aider', ?2, ?3, NULL, ?4, ?5, ?6, ?7, NULL, 0, ?8, ?9)
                     ON CONFLICT(cli_type, session_id) DO UPDATE SET
                       cwd = excluded.cwd, title = excluded.title, preview = excluded.preview,
                       message_count = excluded.message_count, source_path = excluded.source_path,
                       updated_at = excluded.updated_at, source_mtime = excluded.source_mtime",
                    params![
                        row_id,
                        parsed.session_id,
                        parsed.cwd,
                        parsed.title,
                        parsed.preview,
                        i64::from(parsed.message_count),
                        slice_str,
                        parsed.updated_at,
                        mtime
                    ],
                )
                .is_ok()
            {
                let _ = conn.execute("DELETE FROM ai_sessions_fts WHERE id = ?1", params![row_id]);
                let _ = conn.execute(
                    "INSERT INTO ai_sessions_fts (id, title, preview, cwd) VALUES (?1, ?2, ?3, ?4)",
                    params![row_id, parsed.title, parsed.preview, parsed.cwd],
                );
                added = added.saturating_add(1);
            }
        }
    }
    added
}

fn scan_opencode_sqlite(conn: &Connection, home_dir: &Path) -> u32 {
    let base = home_dir.join(".local/share/opencode");
    if !base.is_dir() {
        return 0;
    }
    let Ok(entries) = fs::read_dir(&base) else {
        return 0;
    };
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let mut added = 0u32;
    for entry in entries.flatten() {
        let path = entry.path();
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        if !path.is_file() || (ext != "db" && ext != "sqlite") {
            continue;
        }
        let Ok(oc_conn) = Connection::open_with_flags(&path, flags) else {
            continue;
        };
        let Ok(mut stmt) = oc_conn.prepare(
            "SELECT id, COALESCE(directory, ''), COALESCE(title, 'OpenCode session'), COALESCE(time_updated, 0)
             FROM session ORDER BY time_updated DESC LIMIT 60",
        ) else {
            continue;
        };
        let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?,
            ))
        }) else {
            continue;
        };
        let src_str = path.to_string_lossy().to_string();
        for row in rows.flatten() {
            let (sid, cwd, title, ts_ms) = row;
            if sid.trim().is_empty() {
                continue;
            }
            let row_id = format!("opencode:{sid}");
            let secs = if ts_ms > 10_000_000_000 {
                ts_ms / 1000
            } else {
                ts_ms
            };
            let updated_at = chrono::DateTime::<chrono::Utc>::from_timestamp(secs, 0)
                .map_or_else(|| chrono::Utc::now().to_rfc3339(), |dt| dt.to_rfc3339());
            let oc_msgs = read_opencode_session_messages(&path, &sid);
            let (clean_title, preview, msg_cnt) = summarize_opencode_messages(&title, &oc_msgs);
            if conn
                .execute(
                    "INSERT INTO ai_sessions (id, cli_type, session_id, cwd, git_branch, title, preview, message_count, source_path, archived_path, pinned, updated_at, source_mtime)
                     VALUES (?1, 'opencode', ?2, ?3, NULL, ?4, ?5, ?6, ?7, NULL, 0, ?8, ?9)
                     ON CONFLICT(cli_type, session_id) DO UPDATE SET
                       cwd = excluded.cwd, title = excluded.title, preview = excluded.preview,
                       message_count = excluded.message_count, updated_at = excluded.updated_at",
                    params![
                        row_id,
                        sid,
                        cwd,
                        clean_title,
                        preview,
                        i64::from(msg_cnt),
                        src_str,
                        updated_at,
                        ts_ms
                    ],
                )
                .is_ok()
            {
                let _ = conn.execute("DELETE FROM ai_sessions_fts WHERE id = ?1", params![row_id]);
                let _ = conn.execute(
                    "INSERT INTO ai_sessions_fts (id, title, preview, cwd) VALUES (?1, ?2, ?3, ?4)",
                    params![row_id, clean_title, preview, cwd],
                );
                added = added.saturating_add(1);
            }
        }
    }
    added
}

pub fn query_ai_sessions(
    conn: &Connection,
    scope: HistoryScope,
    project_root: Option<&str>,
    worktree_roots: &[String],
    cli_filter: Option<SessionCliKind>,
    query: &str,
    limit: u32,
) -> Result<Vec<AiSessionSummary>, AppError> {
    let cli_str = cli_filter.map(cli_kind_str);
    let max_items = usize::try_from(limit.clamp(1, 100)).unwrap_or(50);

    let all_rows: Vec<AiSessionSummary> = if let Some(fts) = build_fts_query(query) {
        let mut stmt = conn
            .prepare(
                "SELECT s.id, s.cli_type, s.session_id, s.cwd, s.git_branch, s.title, s.preview, s.message_count, s.archived_path, s.pinned, s.updated_at
                 FROM ai_sessions s
                 JOIN ai_sessions_fts f ON f.id = s.id
                 WHERE ai_sessions_fts MATCH ?1 AND s.cli_type IN ('claude', 'codex', 'antigravity', 'aider', 'opencode') AND (?2 IS NULL OR s.cli_type = ?2)
                 ORDER BY s.pinned DESC, s.updated_at DESC
                 LIMIT 300",
            )
            .map_err(|err| map_sqlite_err(&err))?;
        let rows = stmt
            .query_map(params![fts, cli_str], row_to_summary)
            .map_err(|err| map_sqlite_err(&err))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|err| map_sqlite_err(&err))?
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT id, cli_type, session_id, cwd, git_branch, title, preview, message_count, archived_path, pinned, updated_at
                 FROM ai_sessions
                 WHERE cli_type IN ('claude', 'codex', 'antigravity', 'aider', 'opencode') AND (?1 IS NULL OR cli_type = ?1)
                 ORDER BY pinned DESC, updated_at DESC
                 LIMIT 300",
            )
            .map_err(|err| map_sqlite_err(&err))?;
        let rows = stmt
            .query_map(params![cli_str], row_to_summary)
            .map_err(|err| map_sqlite_err(&err))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|err| map_sqlite_err(&err))?
    };

    let filtered = all_rows
        .into_iter()
        .filter(|item| match scope {
            HistoryScope::Global => true,
            HistoryScope::Project => project_root
                .filter(|r| !r.trim().is_empty())
                .is_none_or(|root| cwd_matches_root(&item.cwd, root)),
            HistoryScope::Worktrees => {
                if worktree_roots.is_empty() {
                    project_root
                        .filter(|r| !r.trim().is_empty())
                        .is_none_or(|root| cwd_matches_root(&item.cwd, root))
                } else {
                    worktree_roots
                        .iter()
                        .any(|r| cwd_matches_root(&item.cwd, r))
                }
            }
        })
        .take(max_items)
        .collect();
    Ok(filtered)
}

pub fn read_ai_session_detail(conn: &Connection, id: &str) -> Result<AiSessionDetail, AppError> {
    let (summary, source_path, archived_path): (AiSessionSummary, String, Option<String>) = conn
        .query_row(
            "SELECT id, cli_type, session_id, cwd, git_branch, title, preview, message_count, archived_path, pinned, updated_at, source_path
             FROM ai_sessions WHERE id = ?1",
            params![id],
            |r| Ok((row_to_summary(r)?, r.get(11)?, r.get(8)?)),
        )
        .map_err(|err| map_sqlite_err(&err))?;

    let target = archived_path
        .map(PathBuf::from)
        .filter(|p| p.is_file())
        .unwrap_or_else(|| PathBuf::from(source_path));
    if !target.is_file() {
        return Err(AppError::new(
            ErrorCode::FsError,
            "Session file not found on disk",
        ));
    }
    let messages = if summary.cli_type == SessionCliKind::Opencode {
        read_opencode_session_messages(&target, &summary.session_id)
    } else {
        let empty_titles = HashMap::new();
        parse_session_file(summary.cli_type, &target, &empty_titles)
            .map_or_else(Vec::new, |p| p.messages)
    };
    Ok(AiSessionDetail { summary, messages })
}

pub fn toggle_pin_ai_session(
    conn: &Connection,
    data_dir: &Path,
    id: &str,
) -> Result<AiSessionSummary, AppError> {
    let (cli_str, session_id, source_path, archived_path, pinned_int): (
        String,
        String,
        String,
        Option<String>,
        i64,
    ) = conn
        .query_row(
            "SELECT cli_type, session_id, source_path, archived_path, pinned FROM ai_sessions WHERE id = ?1",
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .map_err(|err| map_sqlite_err(&err))?;

    if pinned_int == 0 {
        let src = Path::new(&source_path);
        let safe_sid: String = session_id
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("jsonl");
        let dest_str = if ext != "db" && ext != "sqlite" && src.is_file() {
            let dest_dir = data_dir.join("archives").join(&cli_str);
            fs::create_dir_all(&dest_dir)
                .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
            let dest = dest_dir.join(format!("{safe_sid}.{ext}"));
            let tmp = dest_dir.join(format!(".{safe_sid}.{ext}.tmp"));
            fs::copy(src, &tmp)
                .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
            fs::rename(&tmp, &dest)
                .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
            dest.is_file().then(|| dest.to_string_lossy().to_string())
        } else {
            None
        };
        conn.execute(
            "UPDATE ai_sessions SET pinned = 1, archived_path = ?1 WHERE id = ?2",
            params![dest_str, id],
        )
        .map_err(|err| map_sqlite_err(&err))?;
    } else {
        if let Some(old_arc) = archived_path {
            let _ = fs::remove_file(old_arc);
        }
        conn.execute(
            "UPDATE ai_sessions SET pinned = 0, archived_path = NULL WHERE id = ?1",
            params![id],
        )
        .map_err(|err| map_sqlite_err(&err))?;
    }

    conn.query_row(
        "SELECT id, cli_type, session_id, cwd, git_branch, title, preview, message_count, archived_path, pinned, updated_at
         FROM ai_sessions WHERE id = ?1",
        params![id],
        row_to_summary,
    )
    .map_err(|err| map_sqlite_err(&err))
}

pub fn find_latest_session_for_cwd(
    conn: &Connection,
    home_dir: &Path,
    data_dir: &Path,
    cli_type: SessionCliKind,
    cwd: &str,
) -> Result<Option<AiSessionSummary>, AppError> {
    let extra = [cwd.to_string()];
    let _ = scan_ai_sessions(conn, home_dir, data_dir, &extra);
    let matches = query_ai_sessions(
        conn,
        HistoryScope::Project,
        Some(cwd),
        &[],
        Some(cli_type),
        "",
        1,
    )?;
    Ok(matches.into_iter().next())
}
