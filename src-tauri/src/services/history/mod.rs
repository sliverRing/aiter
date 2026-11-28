use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use chrono::Utc;
use rusqlite::Connection;

use crate::contracts::{
    AiSessionBindRequest, AiSessionDetail, AiSessionSummary, CommandHistoryEntry, DbEngine,
    DbQueryHistoryEntry, DraftHistoryEntry, HistoryScope, HotExitState, NamedLayoutTemplate,
    ProjectLastLayout, SavedWindowEntry, SessionCliKind, TurnCheckpoint, WindowRestorePlan,
    WorkspaceSnapshotRecord,
};
use crate::error::{AppError, ErrorCode};

pub mod ai_parsers;
pub mod ai_parsers_extra;
pub mod ai_scanner;
pub mod db;
pub mod db_history;
pub mod hot_exit;
pub mod omni_history;
pub mod redact;
pub mod snapshots;
pub mod window_session;

#[cfg(test)]
mod ai_history_tests;
#[cfg(test)]
mod history_tests;

pub struct AiSessionQuery<'a> {
    pub home_dir: &'a Path,
    pub scope: HistoryScope,
    pub project_root: Option<&'a str>,
    pub path_env: Option<&'a str>,
    pub cli_filter: Option<SessionCliKind>,
    pub query: &'a str,
    pub limit: u32,
}

#[derive(Clone)]
pub struct HistoryService {
    data_dir: PathBuf,
    conn: Arc<Mutex<Connection>>,
    window_session_lock: Arc<Mutex<()>>,
}

impl HistoryService {
    pub fn new(data_dir: PathBuf) -> Result<Self, AppError> {
        let db_path = data_dir.join("history.db");
        let conn = db::open_history_db(&db_path)?;
        Ok(Self {
            data_dir,
            conn: Arc::new(Mutex::new(conn)),
            window_session_lock: Arc::new(Mutex::new(())),
        })
    }

    fn lock_conn(&self) -> Result<MutexGuard<'_, Connection>, AppError> {
        self.conn
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "History DB lock poisoned"))
    }

    fn lock_window_session(&self) -> Result<MutexGuard<'_, ()>, AppError> {
        self.window_session_lock.lock().map_err(|_| {
            AppError::new(
                ErrorCode::InternalError,
                "Window session file lock poisoned",
            )
        })
    }

    pub fn begin_boot_and_build_restore_plan(&self) -> Result<WindowRestorePlan, AppError> {
        let _guard = self.lock_window_session()?;
        window_session::begin_boot_and_build_restore_plan(&self.data_dir, Utc::now().timestamp())
    }

    pub fn ack_boot_heartbeat(&self) -> Result<(), AppError> {
        let _guard = self.lock_window_session()?;
        window_session::ack_boot_heartbeat(&self.data_dir)
    }

    pub fn save_window_session(
        &self,
        windows: Vec<SavedWindowEntry>,
        clean_quit: bool,
    ) -> Result<(), AppError> {
        let _guard = self.lock_window_session()?;
        window_session::save_window_session(&self.data_dir, windows, clean_quit)
    }

    pub fn remove_window_from_session(&self, window_label: &str) -> Result<(), AppError> {
        let _guard = self.lock_window_session()?;
        window_session::remove_window_from_session(&self.data_dir, window_label)
    }

    pub fn save_snapshot(
        &self,
        project_root: &str,
        label: Option<&str>,
        pinned: bool,
        layout: &ProjectLastLayout,
    ) -> Result<WorkspaceSnapshotRecord, AppError> {
        let conn = self.lock_conn()?;
        snapshots::save_snapshot(&conn, project_root, label, pinned, layout)
    }

    pub fn list_snapshots(
        &self,
        project_root: &str,
    ) -> Result<Vec<WorkspaceSnapshotRecord>, AppError> {
        let conn = self.lock_conn()?;
        snapshots::list_snapshots(&conn, project_root)
    }

    pub fn toggle_pin_snapshot(
        &self,
        snapshot_id: &str,
    ) -> Result<WorkspaceSnapshotRecord, AppError> {
        let conn = self.lock_conn()?;
        snapshots::toggle_pin_snapshot(&conn, snapshot_id)
    }

    pub fn delete_snapshot(&self, snapshot_id: &str) -> Result<(), AppError> {
        let conn = self.lock_conn()?;
        snapshots::delete_snapshot(&conn, snapshot_id)
    }

    pub fn save_layout_template(
        &self,
        name: &str,
        project_root: Option<&str>,
        layout: &ProjectLastLayout,
    ) -> Result<NamedLayoutTemplate, AppError> {
        let conn = self.lock_conn()?;
        snapshots::save_layout_template(&conn, name, project_root, layout)
    }

    pub fn list_layout_templates(
        &self,
        project_root: Option<&str>,
    ) -> Result<Vec<NamedLayoutTemplate>, AppError> {
        let conn = self.lock_conn()?;
        snapshots::list_layout_templates(&conn, project_root)
    }

    pub fn delete_layout_template(&self, template_id: &str) -> Result<(), AppError> {
        let conn = self.lock_conn()?;
        snapshots::delete_layout_template(&conn, template_id)
    }

    pub fn scan_and_list_ai_sessions(
        &self,
        req: &AiSessionQuery<'_>,
    ) -> Result<Vec<AiSessionSummary>, AppError> {
        let worktree_roots = if req.scope == HistoryScope::Worktrees {
            req.project_root
                .filter(|r| !r.trim().is_empty())
                .map_or_else(Vec::new, |root| {
                    ai_scanner::resolve_git_worktree_roots(root, req.path_env)
                })
        } else {
            Vec::new()
        };
        let mut scan_roots = worktree_roots.clone();
        if let Some(root) = req.project_root.filter(|r| !r.trim().is_empty()) {
            let root_s = root.to_string();
            if !scan_roots.contains(&root_s) {
                scan_roots.push(root_s);
            }
        }
        let snap = {
            let conn = self.lock_conn()?;
            ai_scanner::load_scan_snapshot(&conn, &self.data_dir, &scan_roots)
        };
        let staged = ai_scanner::collect_changed_ai_sessions(req.home_dir, &self.data_dir, &snap);
        let mut conn = self.lock_conn()?;
        let _ = ai_scanner::apply_staged_ai_sessions(&mut conn, &staged)?;
        ai_scanner::query_ai_sessions(
            &conn,
            req.scope,
            req.project_root,
            &worktree_roots,
            req.cli_filter,
            req.query,
            req.limit,
        )
    }

    pub fn read_ai_session_detail(&self, id: &str) -> Result<AiSessionDetail, AppError> {
        let home_dir = PathBuf::from(crate::services::platform::resolve_home_dir());
        let conn = self.lock_conn()?;
        ai_scanner::read_ai_session_detail(&conn, &home_dir, id)
    }

    pub fn toggle_pin_ai_session(&self, id: &str) -> Result<AiSessionSummary, AppError> {
        let conn = self.lock_conn()?;
        ai_scanner::toggle_pin_ai_session(&conn, &self.data_dir, id)
    }

    pub fn bind_latest_ai_session(
        &self,
        home_dir: &Path,
        temp_root: &Path,
        req: &AiSessionBindRequest,
    ) -> Result<Option<AiSessionSummary>, AppError> {
        let mut conn = self.lock_conn()?;
        ai_scanner::bind_pane_ai_session(&mut conn, home_dir, &self.data_dir, temp_root, req)
    }

    pub fn record_command(
        &self,
        project_root: Option<&str>,
        cwd: Option<&str>,
        command: &str,
        exit_code: Option<i32>,
        duration_ms: Option<u32>,
    ) -> Result<Option<CommandHistoryEntry>, AppError> {
        let conn = self.lock_conn()?;
        omni_history::record_command(&conn, project_root, cwd, command, exit_code, duration_ms)
    }

    pub fn search_commands(
        &self,
        query: &str,
        project_root: Option<&str>,
        failed_only: bool,
        limit: u32,
    ) -> Result<Vec<CommandHistoryEntry>, AppError> {
        let conn = self.lock_conn()?;
        omni_history::search_commands(&conn, query, project_root, failed_only, limit)
    }

    pub fn delete_command(&self, id: &str) -> Result<(), AppError> {
        let conn = self.lock_conn()?;
        omni_history::delete_command(&conn, id)
    }

    pub fn record_draft(
        &self,
        project_root: Option<&str>,
        prompt_text: &str,
        target_mode: &str,
    ) -> Result<Option<DraftHistoryEntry>, AppError> {
        let conn = self.lock_conn()?;
        omni_history::record_draft(&conn, project_root, prompt_text, target_mode)
    }

    pub fn search_drafts(
        &self,
        query: &str,
        project_root: Option<&str>,
        limit: u32,
    ) -> Result<Vec<DraftHistoryEntry>, AppError> {
        let conn = self.lock_conn()?;
        omni_history::search_drafts(&conn, query, project_root, limit)
    }

    pub fn delete_draft(&self, id: &str) -> Result<(), AppError> {
        let conn = self.lock_conn()?;
        omni_history::delete_draft(&conn, id)
    }

    pub fn save_hot_exit(&self, project_root: &str, state: &HotExitState) -> Result<(), AppError> {
        hot_exit::save_hot_exit(&self.data_dir, project_root, state)
    }

    pub fn load_hot_exit(&self, project_root: &str) -> Result<Option<HotExitState>, AppError> {
        hot_exit::load_hot_exit(&self.data_dir, project_root)
    }

    pub fn clear_hot_exit(&self, project_root: &str) -> Result<(), AppError> {
        hot_exit::clear_hot_exit(&self.data_dir, project_root)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn record_db_query(
        &self,
        connection_id: &str,
        connection_name: &str,
        engine: DbEngine,
        sql_text: &str,
        elapsed_ms: u64,
        row_count: u64,
        error_message: Option<&str>,
    ) -> Result<Option<DbQueryHistoryEntry>, AppError> {
        let conn = self.lock_conn()?;
        db_history::record_db_query(
            &conn,
            connection_id,
            connection_name,
            engine,
            sql_text,
            elapsed_ms,
            row_count,
            error_message,
        )
    }

    pub fn search_db_queries(
        &self,
        query: &str,
        connection_id: Option<&str>,
        favorites_only: bool,
        limit: u32,
    ) -> Result<Vec<DbQueryHistoryEntry>, AppError> {
        let conn = self.lock_conn()?;
        db_history::search_db_queries(&conn, query, connection_id, favorites_only, limit)
    }

    pub fn toggle_favorite_db_query(&self, id: &str) -> Result<bool, AppError> {
        let conn = self.lock_conn()?;
        db_history::toggle_favorite_db_query(&conn, id)
    }

    pub fn delete_db_query(&self, id: &str) -> Result<(), AppError> {
        let conn = self.lock_conn()?;
        db_history::delete_db_query(&conn, id)
    }

    pub fn insert_turn_checkpoint(&self, cp: &TurnCheckpoint) -> Result<(), AppError> {
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO turn_checkpoints
             (id, project_root, pane_id, tree_oid, head_oid, created_at, summary, file_count)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            rusqlite::params![
                cp.id,
                cp.project_root,
                cp.pane_id,
                cp.tree_oid,
                cp.head_oid,
                cp.created_at,
                cp.summary,
                i64::from(cp.file_count),
            ],
        )
        .map_err(|e| db::map_sqlite_err(&e))?;
        conn.execute(
            "DELETE FROM turn_checkpoints WHERE project_root = ?1 AND id NOT IN (
               SELECT id FROM turn_checkpoints WHERE project_root = ?1
               ORDER BY created_at DESC LIMIT 20
             )",
            rusqlite::params![cp.project_root],
        )
        .map_err(|e| db::map_sqlite_err(&e))?;
        Ok(())
    }

    pub fn list_turn_checkpoints(
        &self,
        project_root: &str,
    ) -> Result<Vec<TurnCheckpoint>, AppError> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, project_root, pane_id, tree_oid, head_oid, created_at, summary, file_count
                 FROM turn_checkpoints WHERE project_root = ?1
                 ORDER BY created_at DESC LIMIT 20",
            )
            .map_err(|e| db::map_sqlite_err(&e))?;
        let rows = stmt
            .query_map(rusqlite::params![project_root], |row| {
                let raw_count: i64 = row.get(7)?;
                Ok(TurnCheckpoint {
                    id: row.get(0)?,
                    project_root: row.get(1)?,
                    pane_id: row.get(2)?,
                    tree_oid: row.get(3)?,
                    head_oid: row.get(4)?,
                    created_at: row.get(5)?,
                    summary: row.get(6)?,
                    file_count: u32::try_from(raw_count.max(0)).unwrap_or(0),
                })
            })
            .map_err(|e| db::map_sqlite_err(&e))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| db::map_sqlite_err(&e))
    }

    pub fn get_turn_checkpoint(&self, id: &str) -> Result<TurnCheckpoint, AppError> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT id, project_root, pane_id, tree_oid, head_oid, created_at, summary, file_count
             FROM turn_checkpoints WHERE id = ?1",
            rusqlite::params![id],
            |row| {
                let raw_count: i64 = row.get(7)?;
                Ok(TurnCheckpoint {
                    id: row.get(0)?,
                    project_root: row.get(1)?,
                    pane_id: row.get(2)?,
                    tree_oid: row.get(3)?,
                    head_oid: row.get(4)?,
                    created_at: row.get(5)?,
                    summary: row.get(6)?,
                    file_count: u32::try_from(raw_count.max(0)).unwrap_or(0),
                })
            },
        )
        .map_err(|e| db::map_sqlite_err(&e))
    }

    pub fn record_peer_audit(
        &self,
        peer_node_id: &str,
        peer_name: &str,
        event_kind: &str,
        detail: &str,
        remote_addr: Option<&str>,
    ) -> Result<(), AppError> {
        let conn = self.lock_conn()?;
        let id = uuid::Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO peer_audit_logs (id, peer_node_id, peer_name, event_kind, detail, remote_addr, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![id, peer_node_id, peer_name, event_kind, detail, remote_addr, now],
        )
        .map_err(|e| db::map_sqlite_err(&e))?;
        Ok(())
    }
}
