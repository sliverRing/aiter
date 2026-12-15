use std::fs;
use std::path::Path;

use rusqlite::Connection;

use crate::error::{AppError, ErrorCode};

const SCHEMA_SQL: &str = r"
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 3000;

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

CREATE TABLE IF NOT EXISTS ai_binding_evidence (
  id TEXT PRIMARY KEY REFERENCES ai_sessions(id) ON DELETE CASCADE,
  prompt_digest BLOB NOT NULL,
  created_ms INTEGER
);

CREATE TABLE IF NOT EXISTS ai_file_stamps (
  id TEXT PRIMARY KEY REFERENCES ai_sessions(id) ON DELETE CASCADE,
  stamp TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_sessions_updated
  ON ai_sessions (updated_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS ai_sessions_fts USING fts5(
  id UNINDEXED,
  title,
  preview,
  cwd
);

CREATE TABLE IF NOT EXISTS ai_scan_state (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  deletion_epoch INTEGER NOT NULL
);
INSERT OR IGNORE INTO ai_scan_state VALUES (1, 0);

CREATE TABLE IF NOT EXISTS deleted_ai_sessions (
  cli_type TEXT NOT NULL,
  session_id TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  PRIMARY KEY (cli_type, session_id)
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

CREATE TABLE IF NOT EXISTS peer_audit_logs (
  id TEXT PRIMARY KEY,
  peer_node_id TEXT NOT NULL,
  peer_name TEXT NOT NULL,
  event_kind TEXT NOT NULL,
  detail TEXT NOT NULL,
  remote_addr TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_peer_audit_logs_created
  ON peer_audit_logs (created_at DESC);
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
    Ok(conn)
}
