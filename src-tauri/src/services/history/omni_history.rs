use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use uuid::Uuid;

use crate::contracts::{CommandHistoryEntry, DraftHistoryEntry};
use crate::error::AppError;

use super::ai_parsers::{cwd_matches_root, normalize_history_path};
use super::db::{build_fts_query, map_sqlite_err};
use super::redact::redact_secrets;

const MAX_COMMAND_ROWS: i64 = 5000;
const MAX_DRAFT_ROWS: i64 = 1000;

fn clean_opt(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn clean_normalized_path(raw: Option<&str>) -> Option<String> {
    clean_opt(raw).map(|s| normalize_history_path(&s, cfg!(windows)))
}

fn matches_project_filter(
    row_root: Option<&str>,
    target_root: Option<&str>,
    include_global: bool,
) -> bool {
    let Some(target) = target_root else {
        return true;
    };
    match row_root {
        None => include_global,
        Some(row) => cwd_matches_root(row, target),
    }
}

fn row_to_command(row: &rusqlite::Row<'_>) -> rusqlite::Result<CommandHistoryEntry> {
    let exit_i64: Option<i64> = row.get(4)?;
    let dur_i64: Option<i64> = row.get(5)?;
    Ok(CommandHistoryEntry {
        id: row.get(0)?,
        project_root: row.get(1)?,
        cwd: row.get(2)?,
        command: row.get(3)?,
        exit_code: exit_i64.and_then(|v| i32::try_from(v).ok()),
        duration_ms: dur_i64.map(|v| u32::try_from(v.max(0)).unwrap_or(u32::MAX)),
        created_at: row.get(6)?,
    })
}

fn row_to_draft(row: &rusqlite::Row<'_>) -> rusqlite::Result<DraftHistoryEntry> {
    Ok(DraftHistoryEntry {
        id: row.get(0)?,
        project_root: row.get(1)?,
        prompt_text: row.get(2)?,
        target_mode: row.get(3)?,
        created_at: row.get(4)?,
    })
}

pub fn record_command(
    conn: &Connection,
    project_root: Option<&str>,
    cwd: Option<&str>,
    command: &str,
    exit_code: Option<i32>,
    duration_ms: Option<u32>,
) -> Result<Option<CommandHistoryEntry>, AppError> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let cleaned_cmd = redact_secrets(trimmed);
    let clean_root = clean_normalized_path(project_root);
    let clean_cwd = clean_normalized_path(cwd);
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let exit_i64 = exit_code.map(i64::from);
    let dur_i64 = duration_ms.map(i64::from);

    conn.execute(
        "INSERT INTO command_history (id, project_root, cwd, command, exit_code, duration_ms, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![id, clean_root, clean_cwd, cleaned_cmd, exit_i64, dur_i64, now],
    )
    .map_err(|err| map_sqlite_err(&err))?;
    conn.execute(
        "INSERT INTO command_history_fts (id, command, cwd) VALUES (?1, ?2, ?3)",
        params![id, cleaned_cmd, clean_cwd.as_deref().unwrap_or("")],
    )
    .map_err(|err| map_sqlite_err(&err))?;
    conn.execute(
        "DELETE FROM command_history_fts WHERE id IN (SELECT id FROM command_history ORDER BY created_at DESC LIMIT -1 OFFSET ?1)",
        params![MAX_COMMAND_ROWS],
    )
    .map_err(|err| map_sqlite_err(&err))?;
    conn.execute(
        "DELETE FROM command_history WHERE id IN (SELECT id FROM command_history ORDER BY created_at DESC LIMIT -1 OFFSET ?1)",
        params![MAX_COMMAND_ROWS],
    )
    .map_err(|err| map_sqlite_err(&err))?;

    Ok(Some(CommandHistoryEntry {
        id,
        project_root: clean_root,
        cwd: clean_cwd,
        command: cleaned_cmd,
        exit_code,
        duration_ms,
        created_at: now,
    }))
}

pub fn search_commands(
    conn: &Connection,
    query: &str,
    project_root: Option<&str>,
    failed_only: bool,
    limit: u32,
) -> Result<Vec<CommandHistoryEntry>, AppError> {
    let limit_usize = usize::try_from(limit.clamp(1, 200)).unwrap_or(50);
    let clean_root = clean_normalized_path(project_root);
    let fetch_cap = if clean_root.is_some() {
        500_i64
    } else {
        i64::from(limit.clamp(1, 200))
    };
    let fail_flag = i32::from(failed_only);
    let raw_items: Vec<CommandHistoryEntry> = if let Some(fts) = build_fts_query(query) {
        let mut stmt = conn
            .prepare(
                "SELECT c.id, c.project_root, c.cwd, c.command, c.exit_code, c.duration_ms, c.created_at FROM command_history c JOIN command_history_fts f ON f.id = c.id WHERE command_history_fts MATCH ?1 AND (?2 = 0 OR (c.exit_code IS NOT NULL AND c.exit_code != 0)) ORDER BY c.created_at DESC LIMIT ?3",
            )
            .map_err(|err| map_sqlite_err(&err))?;
        let rows = stmt
            .query_map(params![fts, fail_flag, fetch_cap], row_to_command)
            .map_err(|err| map_sqlite_err(&err))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|err| map_sqlite_err(&err))?
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT id, project_root, cwd, command, exit_code, duration_ms, created_at FROM command_history WHERE (?1 = 0 OR (exit_code IS NOT NULL AND exit_code != 0)) ORDER BY created_at DESC LIMIT ?2",
            )
            .map_err(|err| map_sqlite_err(&err))?;
        let rows = stmt
            .query_map(params![fail_flag, fetch_cap], row_to_command)
            .map_err(|err| map_sqlite_err(&err))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|err| map_sqlite_err(&err))?
    };

    Ok(raw_items
        .into_iter()
        .filter(|entry| {
            matches_project_filter(entry.project_root.as_deref(), clean_root.as_deref(), false)
        })
        .take(limit_usize)
        .collect())
}

pub fn delete_command(conn: &Connection, id: &str) -> Result<(), AppError> {
    conn.execute("DELETE FROM command_history_fts WHERE id = ?1", params![id])
        .map_err(|err| map_sqlite_err(&err))?;
    conn.execute("DELETE FROM command_history WHERE id = ?1", params![id])
        .map_err(|err| map_sqlite_err(&err))?;
    Ok(())
}

pub fn record_draft(
    conn: &Connection,
    project_root: Option<&str>,
    prompt_text: &str,
    target_mode: &str,
) -> Result<Option<DraftHistoryEntry>, AppError> {
    let trimmed = prompt_text.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let cleaned_prompt = redact_secrets(trimmed);
    let clean_root = clean_normalized_path(project_root);
    let clean_mode = if target_mode.trim().is_empty() {
        "active".to_string()
    } else {
        target_mode.trim().to_string()
    };
    let now = Utc::now().to_rfc3339();

    let latest: Option<(String, String)> = conn
        .query_row(
            "SELECT id, prompt_text FROM draft_history WHERE (?1 IS NULL AND project_root IS NULL) OR project_root = ?1 ORDER BY created_at DESC LIMIT 1",
            params![clean_root],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|err| map_sqlite_err(&err))?;

    if let Some((prev_id, prev_prompt)) = latest {
        if prev_prompt == cleaned_prompt {
            conn.execute(
                "UPDATE draft_history SET created_at = ?1, target_mode = ?2 WHERE id = ?3",
                params![now, clean_mode, prev_id],
            )
            .map_err(|err| map_sqlite_err(&err))?;
            return Ok(Some(DraftHistoryEntry {
                id: prev_id,
                project_root: clean_root,
                prompt_text: cleaned_prompt,
                target_mode: clean_mode,
                created_at: now,
            }));
        }
    }

    let id = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO draft_history (id, project_root, prompt_text, target_mode, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![id, clean_root, cleaned_prompt, clean_mode, now],
    )
    .map_err(|err| map_sqlite_err(&err))?;
    conn.execute(
        "INSERT INTO draft_history_fts (id, prompt_text) VALUES (?1, ?2)",
        params![id, cleaned_prompt],
    )
    .map_err(|err| map_sqlite_err(&err))?;
    conn.execute(
        "DELETE FROM draft_history_fts WHERE id IN (SELECT id FROM draft_history ORDER BY created_at DESC LIMIT -1 OFFSET ?1)",
        params![MAX_DRAFT_ROWS],
    )
    .map_err(|err| map_sqlite_err(&err))?;
    conn.execute(
        "DELETE FROM draft_history WHERE id IN (SELECT id FROM draft_history ORDER BY created_at DESC LIMIT -1 OFFSET ?1)",
        params![MAX_DRAFT_ROWS],
    )
    .map_err(|err| map_sqlite_err(&err))?;

    Ok(Some(DraftHistoryEntry {
        id,
        project_root: clean_root,
        prompt_text: cleaned_prompt,
        target_mode: clean_mode,
        created_at: now,
    }))
}

pub fn search_drafts(
    conn: &Connection,
    query: &str,
    project_root: Option<&str>,
    limit: u32,
) -> Result<Vec<DraftHistoryEntry>, AppError> {
    let limit_usize = usize::try_from(limit.clamp(1, 100)).unwrap_or(50);
    let clean_root = clean_normalized_path(project_root);
    let fetch_cap = if clean_root.is_some() {
        500_i64
    } else {
        i64::from(limit.clamp(1, 100))
    };
    let raw_items: Vec<DraftHistoryEntry> = if let Some(fts) = build_fts_query(query) {
        let mut stmt = conn
            .prepare(
                "SELECT d.id, d.project_root, d.prompt_text, d.target_mode, d.created_at FROM draft_history d JOIN draft_history_fts f ON f.id = d.id WHERE draft_history_fts MATCH ?1 ORDER BY d.created_at DESC LIMIT ?2",
            )
            .map_err(|err| map_sqlite_err(&err))?;
        let rows = stmt
            .query_map(params![fts, fetch_cap], row_to_draft)
            .map_err(|err| map_sqlite_err(&err))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|err| map_sqlite_err(&err))?
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT id, project_root, prompt_text, target_mode, created_at FROM draft_history ORDER BY created_at DESC LIMIT ?1",
            )
            .map_err(|err| map_sqlite_err(&err))?;
        let rows = stmt
            .query_map(params![fetch_cap], row_to_draft)
            .map_err(|err| map_sqlite_err(&err))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|err| map_sqlite_err(&err))?
    };

    Ok(raw_items
        .into_iter()
        .filter(|entry| {
            matches_project_filter(entry.project_root.as_deref(), clean_root.as_deref(), true)
        })
        .take(limit_usize)
        .collect())
}

pub fn delete_draft(conn: &Connection, id: &str) -> Result<(), AppError> {
    conn.execute("DELETE FROM draft_history_fts WHERE id = ?1", params![id])
        .map_err(|err| map_sqlite_err(&err))?;
    conn.execute("DELETE FROM draft_history WHERE id = ?1", params![id])
        .map_err(|err| map_sqlite_err(&err))?;
    Ok(())
}
