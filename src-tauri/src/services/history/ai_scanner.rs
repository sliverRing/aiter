use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::Stdio;

use rusqlite::{params, Connection, OpenFlags};
use serde_json::Value;

use crate::contracts::{
    AiSessionDetail, AiSessionMessage, AiSessionSummary, HistoryScope, SessionCliKind,
};
use crate::error::{AppError, ErrorCode};
use crate::services::platform::{background_command, canonicalize_clean};

use super::ai_parsers::{
    clean_single_line, cwd_matches_root, parse_claude_jsonl, parse_session_file, truncate_chars,
};
use super::ai_parsers_extra::{
    load_antigravity_hints, open_opencode, parse_antigravity_jsonl, read_opencode_session_messages,
    summarize_opencode_messages,
};
use super::db::{build_fts_query, map_sqlite_err};

use super::transcripts::{recent_transcripts, Transcript};

pub fn cli_kind_str(kind: SessionCliKind) -> &'static str {
    match kind {
        SessionCliKind::Claude => "claude",
        SessionCliKind::Codex => "codex",
        SessionCliKind::Antigravity => "antigravity",
        SessionCliKind::Opencode => "opencode",
    }
}

pub fn parse_cli_kind(raw: &str) -> SessionCliKind {
    match raw {
        "codex" => SessionCliKind::Codex,
        "antigravity" => SessionCliKind::Antigravity,
        "opencode" => SessionCliKind::Opencode,
        _ => SessionCliKind::Claude,
    }
}

fn push_unique_root(roots: &mut Vec<String>, raw: &str) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return;
    }
    let owned = trimmed.to_string();
    if !roots.contains(&owned) {
        roots.push(owned);
    }
    if let Ok(canon) = canonicalize_clean(trimmed) {
        let norm = canon.to_string_lossy().to_string();
        if !norm.is_empty() && !roots.contains(&norm) {
            roots.push(norm);
        }
    }
}

pub fn resolve_git_worktree_roots(project_root: &str, path_env: Option<&str>) -> Vec<String> {
    let mut roots = Vec::new();
    push_unique_root(&mut roots, project_root);

    let merged_path = crate::services::env_probe::merge_fallback_paths(path_env.unwrap_or(""));
    let git_bin = crate::services::git_service::resolve_git_bin(Some(&merged_path));
    let Ok(out) = background_command(&git_bin)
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
            push_unique_root(&mut roots, raw_path);
        }
    }
    roots
}

pub(super) fn row_to_summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<AiSessionSummary> {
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
            let _ = conn.busy_timeout(std::time::Duration::from_millis(1500));
            if let Ok(mut stmt) = conn.prepare(
                "SELECT id, name, title FROM threads
                 WHERE ((name IS NOT NULL AND name != '') OR (title IS NOT NULL AND title != ''))
                   AND COALESCE(source, '') NOT LIKE '%subagent%'
                   AND attached_thread_parent_id IS NULL",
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

pub struct StagedAiSessionUpsert {
    pub row_id: String,
    pub cli_str: String,
    pub session_id: String,
    pub cwd: String,
    pub git_branch: Option<String>,
    pub title: String,
    pub preview: String,
    pub message_count: i64,
    pub source_path: String,
    pub updated_at: String,
    pub source_mtime: i64,
    file_stamp: Option<String>,
    prompt_digest: Vec<u8>,
    created_ms: Option<i64>,
}

fn deletion_epoch(conn: &Connection) -> Result<i64, AppError> {
    conn.query_row("SELECT deletion_epoch FROM ai_scan_state", [], |r| r.get(0))
        .map_err(|err| map_sqlite_err(&err))
}

pub struct AiScanSnapshot {
    pub deletion_epoch: i64,
    pub known_files: HashMap<String, (i64, String)>,
    opencode: HashMap<String, HashMap<String, i64>>,
    pub deleted_keys: HashSet<(String, String)>,
}

pub fn load_scan_snapshot(conn: &Connection) -> Result<AiScanSnapshot, AppError> {
    let deletion_epoch = deletion_epoch(conn)?;
    let mut known_files = HashMap::new();
    let mut opencode = HashMap::<String, HashMap<String, i64>>::new();
    let mut stmt = conn
        .prepare(
            "SELECT s.source_path, s.source_mtime, s.session_id, s.cli_type, f.stamp
         FROM ai_sessions s JOIN ai_binding_evidence e ON s.id=e.id
         LEFT JOIN ai_file_stamps f ON s.id = f.id
         WHERE s.cwd != '' OR s.cli_type = 'opencode'",
        )
        .map_err(|err| map_sqlite_err(&err))?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<String>>(4)?,
            ))
        })
        .map_err(|err| map_sqlite_err(&err))?;
    for row in rows {
        let (src, mt, sid, cli, stamp) = row.map_err(|err| map_sqlite_err(&err))?;
        if cli == "opencode" {
            opencode.entry(src).or_default().insert(sid, mt);
        } else if let Some(stamp) = stamp {
            known_files.insert(src, (mt, stamp));
        }
    }
    let mut deleted_keys = HashSet::new();
    if let Ok(mut stmt) = conn.prepare("SELECT cli_type, session_id FROM deleted_ai_sessions") {
        if let Ok(rows) =
            stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        {
            for (cli, sid) in rows.flatten() {
                deleted_keys.insert((cli, sid));
            }
        }
    }
    Ok(AiScanSnapshot {
        deletion_epoch,
        known_files,
        opencode,
        deleted_keys,
    })
}

pub fn collect_changed_ai_sessions(
    home_dir: &Path,
    snap: &AiScanSnapshot,
) -> Vec<StagedAiSessionUpsert> {
    let mut out = Vec::new();
    let candidates = recent_transcripts(home_dir);
    let codex_titles = load_codex_title_map(home_dir);
    let agy_hints = load_antigravity_hints(home_dir);
    for Transcript {
        cli: cli_type,
        path,
        modified,
        stamp,
    } in candidates
    {
        let mtime = i64::try_from(modified.as_secs()).unwrap_or(i64::MAX);
        let source_str = path.to_string_lossy().to_string();
        if snap
            .known_files
            .get(&source_str)
            .is_some_and(|(mt, fingerprint)| *mt == mtime && fingerprint == &stamp)
        {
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
        let cli_str = cli_kind_str(parsed.cli_type).to_string();
        if snap
            .deleted_keys
            .contains(&(cli_str.clone(), parsed.session_id.clone()))
        {
            continue;
        }
        let row_id = format!("{cli_str}:{}", parsed.session_id);
        let last_prompt = parsed
            .messages
            .iter()
            .rev()
            .find(|m| m.role == "user" && !m.is_injected)
            .map_or_default(|m| truncate_chars(&clean_single_line(&m.content), 96));
        out.push(StagedAiSessionUpsert {
            prompt_digest: super::ai_binding::prompt_digest(&last_prompt),
            created_ms: parsed.created_ms,
            row_id,
            cli_str,
            session_id: parsed.session_id,
            cwd: parsed.cwd,
            git_branch: parsed.git_branch,
            title: parsed.title,
            preview: parsed.preview,
            message_count: i64::from(parsed.message_count),
            source_path: source_str,
            updated_at: parsed.updated_at,
            source_mtime: mtime,
            file_stamp: Some(stamp),
        });
    }

    collect_opencode_upserts(home_dir, snap, &mut out);
    out
}

pub fn apply_staged_ai_sessions(
    conn: &mut Connection,
    expected_epoch: i64,
    upserts: &[StagedAiSessionUpsert],
) -> Result<u32, AppError> {
    if upserts.is_empty() {
        return Ok(0);
    }
    let tx = conn.transaction().map_err(|err| map_sqlite_err(&err))?;
    if deletion_epoch(&tx)? != expected_epoch {
        // Keep the current index. A later refresh can safely collect fresh sources.
        return Ok(0);
    }
    let mut updated_count = 0u32;
    for item in upserts {
        let is_deleted: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM deleted_ai_sessions WHERE cli_type = ?1 AND session_id = ?2)",
                params![item.cli_str, item.session_id],
                |r| r.get(0),
            )
            .map_err(|err| map_sqlite_err(&err))?;
        if is_deleted {
            continue;
        }
        tx.execute(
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
                item.row_id,
                item.cli_str,
                item.session_id,
                item.cwd,
                item.git_branch,
                item.title,
                item.preview,
                item.message_count,
                item.source_path,
                item.updated_at,
                item.source_mtime
            ],
        )
        .map_err(|err| map_sqlite_err(&err))?;
        tx.execute(
            "INSERT INTO ai_binding_evidence(id,prompt_digest,created_ms)
            VALUES (?1,?2,?3) ON CONFLICT(id) DO UPDATE SET
            prompt_digest=excluded.prompt_digest,created_ms=excluded.created_ms",
            params![item.row_id, item.prompt_digest, item.created_ms],
        )
        .map_err(|err| map_sqlite_err(&err))?;
        if let Some(stamp) = &item.file_stamp {
            tx.execute(
                "INSERT INTO ai_file_stamps (id,stamp) VALUES (?1,?2)
                ON CONFLICT(id) DO UPDATE SET stamp = excluded.stamp",
                params![item.row_id, stamp],
            )
            .map_err(|err| map_sqlite_err(&err))?;
        }
        tx.execute(
            "DELETE FROM ai_sessions_fts WHERE id = ?1",
            params![item.row_id],
        )
        .map_err(|err| map_sqlite_err(&err))?;
        tx.execute(
            "INSERT INTO ai_sessions_fts (id, title, preview, cwd) VALUES (?1, ?2, ?3, ?4)",
            params![item.row_id, item.title, item.preview, item.cwd],
        )
        .map_err(|err| map_sqlite_err(&err))?;
        updated_count = updated_count.saturating_add(1);
    }
    tx.commit().map_err(|err| map_sqlite_err(&err))?;
    Ok(updated_count)
}

pub fn scan_ai_sessions(conn: &mut Connection, home_dir: &Path) -> Result<u32, AppError> {
    let snap = load_scan_snapshot(conn)?;
    let staged = collect_changed_ai_sessions(home_dir, &snap);
    apply_staged_ai_sessions(conn, snap.deletion_epoch, &staged)
}

// Both native OpenCode schemas can coexist in one database. The v2 row
// owns an ID even if an older row with the same ID has a newer timestamp.
fn opencode_index_sql(conn: &Connection) -> Option<String> {
    let mut sources = Vec::new();
    let v2 = conn
        .prepare("SELECT id, directory, title, time_updated, time_created FROM session_v2 LIMIT 0")
        .is_ok();
    if v2 {
        // In the native v2 format parent_id identifies agent children. A user
        // session can have its own history origin and still be independently resumable.
        let filter = if conn
            .prepare("SELECT parent_id FROM session_v2 LIMIT 0")
            .is_ok()
        {
            "WHERE parent_id IS NULL OR parent_id=''"
        } else {
            ""
        };
        sources.push(format!(
            "SELECT time_created, id, directory, title, time_updated, 1 FROM session_v2 {filter}"
        ));
    }
    if conn
        .prepare("SELECT id, directory, title, time_updated FROM session LIMIT 0")
        .is_ok()
    {
        let created = if conn
            .prepare("SELECT time_created FROM session LIMIT 0")
            .is_ok()
        {
            "time_created"
        } else {
            "NULL"
        };
        let filter = if v2 {
            "WHERE NOT EXISTS (SELECT 1 FROM session_v2 v WHERE v.id=session.id)"
        } else {
            ""
        };
        sources.push(format!(
            "SELECT {created}, id, directory, title, time_updated, 0 FROM session {filter}"
        ));
    }
    (!sources.is_empty()).then(|| {
        format!(
            "{} ORDER BY time_updated DESC LIMIT 200",
            sources.join(" UNION ALL ")
        )
    })
}

pub(super) fn opencode_candidate_dirs(
    home_dir: &Path,
    xdg_data_home: Option<&std::ffi::OsStr>,
    local_app_data: Option<&std::ffi::OsStr>,
) -> Vec<PathBuf> {
    let mut candidate_dirs = Vec::new();
    if let Some(xdg) = xdg_data_home.filter(|v| !v.is_empty()) {
        candidate_dirs.push(PathBuf::from(xdg).join("opencode"));
    }
    let default_dir = home_dir.join(".local/share/opencode");
    if !candidate_dirs.contains(&default_dir) {
        candidate_dirs.push(default_dir);
    }
    if let Some(local_app_data) = local_app_data.filter(|v| !v.is_empty()) {
        let win_dir = PathBuf::from(local_app_data).join("opencode");
        if !candidate_dirs.contains(&win_dir) {
            candidate_dirs.push(win_dir);
        }
    }
    candidate_dirs
}

fn collect_opencode_upserts(
    home_dir: &Path,
    snap: &AiScanSnapshot,
    out: &mut Vec<StagedAiSessionUpsert>,
) {
    let xdg_data_home = std::env::var_os("XDG_DATA_HOME");
    let local_app_data = std::env::var_os("LOCALAPPDATA");
    let candidate_dirs = opencode_candidate_dirs(
        home_dir,
        xdg_data_home.as_deref(),
        local_app_data.as_deref(),
    );
    for base in candidate_dirs {
        if !base.is_dir() {
            continue;
        }
        let Ok(entries) = fs::read_dir(&base) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
            if !path.is_file() || (ext != "db" && ext != "sqlite") {
                continue;
            }
            let Ok(oc_conn) = open_opencode(&path) else {
                continue;
            };
            let Some(sql) = opencode_index_sql(&oc_conn) else {
                continue;
            };
            let Ok(mut stmt) = oc_conn.prepare(&sql) else {
                continue;
            };
            let Ok(rows) = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, Option<i64>>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                    r.get::<_, Option<String>>(3)?.unwrap_or_default(),
                    r.get::<_, Option<i64>>(4)?.unwrap_or_default(),
                    r.get::<_, bool>(5)?,
                ))
            }) else {
                continue;
            };
            let src_str = path.to_string_lossy().to_string();
            for row in rows.flatten() {
                let (created_ms, sid, cwd, title, ts_ms, v2) = row;
                if sid.trim().is_empty()
                    || snap
                        .deleted_keys
                        .contains(&("opencode".to_string(), sid.clone()))
                    || (ts_ms > 0
                        && snap
                            .opencode
                            .get(&src_str)
                            .and_then(|sessions| sessions.get(&sid))
                            == Some(&ts_ms))
                {
                    continue;
                }
                let secs = if ts_ms > 10_000_000_000 {
                    ts_ms / 1000
                } else {
                    ts_ms
                };
                let updated_at = chrono::DateTime::<chrono::Utc>::from_timestamp(secs, 0)
                    .map_or_else(|| chrono::Utc::now().to_rfc3339(), |dt| dt.to_rfc3339());
                let Ok((clean_title, preview, msg_cnt, last_prompt)) =
                    summarize_opencode_messages(&oc_conn, &sid, &title, v2)
                else {
                    continue;
                };
                out.push(StagedAiSessionUpsert {
                    row_id: format!("opencode:{sid}"),
                    cli_str: "opencode".to_string(),
                    session_id: sid,
                    cwd,
                    git_branch: None,
                    title: clean_title,
                    preview,
                    message_count: i64::from(msg_cnt),
                    source_path: src_str.clone(),
                    updated_at,
                    source_mtime: ts_ms,
                    file_stamp: None,
                    prompt_digest: super::ai_binding::prompt_digest(&last_prompt),
                    created_ms,
                });
            }
        }
    }
}

fn session_matches_scope(
    item: &AiSessionSummary,
    scope: HistoryScope,
    project_root: Option<&str>,
    worktree_roots: &[String],
) -> bool {
    match scope {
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
    }
}

/// SQL fetch window. Global can stop at `limit`; project/worktree scopes need a
/// larger pre-filter window because precise `cwd` matching happens in Rust.
fn query_fetch_limit(scope: HistoryScope, max_items: usize) -> i64 {
    let capped = match scope {
        HistoryScope::Global => max_items,
        HistoryScope::Project | HistoryScope::Worktrees => {
            max_items.saturating_mul(40).clamp(500, 8_000)
        }
    };
    i64::try_from(capped).unwrap_or(500)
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
    let fetch_limit = query_fetch_limit(scope, max_items);

    // Path equality cannot be fully expressed in SQL (symlink canonicalize lives in
    // Rust `cwd_matches_root`). Project/Worktrees therefore fetch a wider window
    // then filter, instead of a global LIMIT 300 that starves quieter projects.
    let all_rows: Vec<AiSessionSummary> = if let Some(fts) = build_fts_query(query) {
        let mut stmt = conn
            .prepare(
                "SELECT s.id, s.cli_type, s.session_id, s.cwd, s.git_branch, s.title, s.preview, s.message_count, s.archived_path, s.pinned, s.updated_at
                 FROM ai_sessions s
                 JOIN ai_sessions_fts f ON f.id = s.id
                 WHERE ai_sessions_fts MATCH ?1 AND s.cli_type IN ('claude', 'codex', 'antigravity', 'opencode') AND (?2 IS NULL OR s.cli_type = ?2)
                   AND NOT EXISTS (SELECT 1 FROM deleted_ai_sessions d WHERE d.cli_type = s.cli_type AND d.session_id = s.session_id)
                 ORDER BY s.pinned DESC, s.updated_at DESC
                 LIMIT ?3",
            )
            .map_err(|err| map_sqlite_err(&err))?;
        let rows = stmt
            .query_map(params![fts, cli_str, fetch_limit], row_to_summary)
            .map_err(|err| map_sqlite_err(&err))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|err| map_sqlite_err(&err))?
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT id, cli_type, session_id, cwd, git_branch, title, preview, message_count, archived_path, pinned, updated_at
                 FROM ai_sessions
                 WHERE cli_type IN ('claude', 'codex', 'antigravity', 'opencode') AND (?1 IS NULL OR cli_type = ?1)
                   AND NOT EXISTS (SELECT 1 FROM deleted_ai_sessions d WHERE d.cli_type = ai_sessions.cli_type AND d.session_id = ai_sessions.session_id)
                 ORDER BY pinned DESC, updated_at DESC
                 LIMIT ?2",
            )
            .map_err(|err| map_sqlite_err(&err))?;
        let rows = stmt
            .query_map(params![cli_str, fetch_limit], row_to_summary)
            .map_err(|err| map_sqlite_err(&err))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|err| map_sqlite_err(&err))?
    };

    let filtered = all_rows
        .into_iter()
        .filter(|item| session_matches_scope(item, scope, project_root, worktree_roots))
        .take(max_items)
        .collect();
    Ok(filtered)
}

pub fn read_ai_session_detail(
    conn: &Connection,
    home_dir: &Path,
    id: &str,
) -> Result<AiSessionDetail, AppError> {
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
    let messages = match summary.cli_type {
        SessionCliKind::Opencode => {
            if target.extension().and_then(|e| e.to_str()) == Some("jsonl") {
                File::open(&target).ok().map_or_default(|f| {
                    BufReader::new(f)
                        .lines()
                        .map_while(Result::ok)
                        .filter_map(|line| {
                            serde_json::from_str::<AiSessionMessage>(line.trim()).ok()
                        })
                        .collect()
                })
            } else {
                read_opencode_session_messages(&target, &summary.session_id)
            }
        }
        SessionCliKind::Antigravity => {
            let hints = load_antigravity_hints(home_dir);
            parse_antigravity_jsonl(&target, &hints).map_or_else(Vec::new, |p| p.messages)
        }
        SessionCliKind::Claude => parse_claude_jsonl(&target).map_or_else(Vec::new, |p| p.messages),
        SessionCliKind::Codex => {
            let codex_titles = load_codex_title_map(home_dir);
            parse_session_file(summary.cli_type, &target, &codex_titles)
                .map_or_else(Vec::new, |p| p.messages)
        }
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
        let dest_str = if (ext == "db" || ext == "sqlite") && src.is_file() {
            let msgs = read_opencode_session_messages(src, &session_id);
            let dest_dir = data_dir.join("archives").join(&cli_str);
            fs::create_dir_all(&dest_dir)
                .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
            let dest = dest_dir.join(format!("{safe_sid}.jsonl"));
            let tmp = dest_dir.join(format!(".{safe_sid}.jsonl.tmp"));
            let mut buf = String::new();
            for m in &msgs {
                if let Ok(line) = serde_json::to_string(m) {
                    buf.push_str(&line);
                    buf.push('\n');
                }
            }
            fs::write(&tmp, buf)
                .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
            fs::rename(&tmp, &dest)
                .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
            dest.is_file().then(|| dest.to_string_lossy().to_string())
        } else if src.is_file() {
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
