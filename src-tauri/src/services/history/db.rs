use std::fs;
use std::path::Path;

use rusqlite::Connection;

use crate::error::{AppError, ErrorCode};

const SCHEMA_SQL: &str = r"
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 3000;

CREATE TABLE IF NOT EXISTS workspace_snapshots (
  id TEXT PRIMARY KEY,
  project_root TEXT NOT NULL,
  created_at TEXT NOT NULL,
  label TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  structure_hash TEXT NOT NULL,
  tab_count INTEGER NOT NULL,
  pane_count INTEGER NOT NULL,
  layout_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_workspace_snapshots_project
  ON workspace_snapshots (project_root, created_at DESC);

CREATE TABLE IF NOT EXISTS named_layouts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  project_root TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  layout_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_named_layouts_project
  ON named_layouts (project_root, updated_at DESC);

CREATE TABLE IF NOT EXISTS command_history (
  id TEXT PRIMARY KEY,
  project_root TEXT,
  cwd TEXT,
  command TEXT NOT NULL,
  exit_code INTEGER,
  duration_ms INTEGER,
  created_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS command_history_fts USING fts5(
  id UNINDEXED,
  command,
  cwd
);

CREATE TABLE IF NOT EXISTS draft_history (
  id TEXT PRIMARY KEY,
  project_root TEXT,
  prompt_text TEXT NOT NULL,
  target_mode TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS draft_history_fts USING fts5(
  id UNINDEXED,
  prompt_text
);

CREATE TABLE IF NOT EXISTS ai_sessions (
  id TEXT PRIMARY KEY,
  cli_type TEXT NOT NULL,
  session_id TEXT NOT NULL,
  cwd TEXT NOT NULL,
  git_branch TEXT,
  title TEXT NOT NULL,
  preview TEXT NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0,
  source_path TEXT NOT NULL,
  archived_path TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  source_mtime INTEGER NOT NULL DEFAULT 0,
  UNIQUE(cli_type, session_id)
);

CREATE INDEX IF NOT EXISTS idx_ai_sessions_updated
  ON ai_sessions (updated_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS ai_sessions_fts USING fts5(
  id UNINDEXED,
  title,
  preview,
  cwd
);

CREATE TABLE IF NOT EXISTS db_query_history (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL,
  connection_name TEXT NOT NULL,
  engine TEXT NOT NULL,
  sql_text TEXT NOT NULL,
  elapsed_ms INTEGER NOT NULL DEFAULT 0,
  row_count INTEGER NOT NULL DEFAULT 0,
  favorite INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_db_query_history_conn
  ON db_query_history (connection_id, created_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS db_query_history_fts USING fts5(
  id UNINDEXED,
  sql_text,
  connection_name
);

CREATE TABLE IF NOT EXISTS turn_checkpoints (
  id TEXT PRIMARY KEY,
  project_root TEXT NOT NULL,
  pane_id TEXT NOT NULL,
  tree_oid TEXT NOT NULL,
  head_oid TEXT,
  created_at TEXT NOT NULL,
  summary TEXT NOT NULL,
  file_count INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_turn_checkpoints_project
  ON turn_checkpoints (project_root, created_at DESC);
";

pub fn map_sqlite_err(err: &rusqlite::Error) -> AppError {
    AppError::new(ErrorCode::ConfigIoError, err.to_string())
}

pub fn build_fts_query(raw: &str) -> Option<String> {
    let tokens: Vec<String> = raw
        .split_whitespace()
        .map(|part| part.replace(['"', '*'], "").trim().to_string())
        .filter(|part| !part.is_empty())
        .map(|clean| format!("\"{clean}\"*"))
        .collect();
    if tokens.is_empty() {
        None
    } else {
        Some(tokens.join(" AND "))
    }
}

pub fn open_history_db(db_path: &Path) -> Result<Connection, AppError> {
    if let Some(parent) = db_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
        }
    }
    let conn = Connection::open(db_path).map_err(|err| map_sqlite_err(&err))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(db_path, fs::Permissions::from_mode(0o600));
    }
    conn.execute_batch(SCHEMA_SQL)
        .map_err(|err| map_sqlite_err(&err))?;
    let user_version: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap_or(0);
    if user_version < 2 {
        conn.execute_batch("UPDATE ai_sessions SET source_mtime = 0; PRAGMA user_version = 2;")
            .map_err(|err| map_sqlite_err(&err))?;
    }
    if user_version < 5 {
        conn.execute_batch(
            "DELETE FROM ai_sessions WHERE cli_type NOT IN ('claude', 'codex', 'antigravity', 'aider', 'opencode');
             DELETE FROM ai_sessions_fts WHERE id NOT IN (SELECT id FROM ai_sessions);
             PRAGMA user_version = 5;",
        )
        .map_err(|err| map_sqlite_err(&err))?;
    }
    Ok(conn)
}
