use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use chrono::Utc;
use rusqlite::Connection;

use crate::contracts::{
    AiSessionBindRequest, AiSessionDeleteResult, AiSessionDetail, AiSessionSummary,
    CommandHistoryEntry, DbEngine, DbQueryHistoryEntry, DraftHistoryEntry, HistoryScope,
    HotExitState, SavedWindowEntry, SessionCliKind, WindowRestorePlan,
};
use crate::error::{AppError, ErrorCode};

pub mod ai_delete;
pub mod ai_parsers;
pub mod ai_parsers_extra;
pub mod ai_scanner;
pub mod db;
pub mod db_history;
pub mod hot_exit;
pub mod omni_history;
pub mod redact;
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

#[derive(Default)]
struct WindowSessionWriteState {
    last_written_seq: u64,
    finalized: bool,
}

#[derive(Clone)]
pub struct HistoryService {
    data_dir: PathBuf,
    conn: Arc<Mutex<Connection>>,
    window_session_seq: Arc<AtomicU64>,
    window_session_state: Arc<Mutex<WindowSessionWriteState>>,
}

impl HistoryService {
    pub fn new(data_dir: PathBuf) -> Result<Self, AppError> {
        let db_path = data_dir.join("history.db");
        let conn = db::open_history_db(&db_path)?;
        Ok(Self {
            data_dir,
            conn: Arc::new(Mutex::new(conn)),
            window_session_seq: Arc::new(AtomicU64::new(0)),
            window_session_state: Arc::new(Mutex::new(WindowSessionWriteState::default())),
        })
    }

    fn lock_conn(&self) -> Result<MutexGuard<'_, Connection>, AppError> {
        self.conn
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "History DB lock poisoned"))
    }

    fn lock_window_session(&self) -> Result<MutexGuard<'_, WindowSessionWriteState>, AppError> {
        self.window_session_state.lock().map_err(|_| {
            AppError::new(
                ErrorCode::InternalError,
                "Window session file lock poisoned",
            )
        })
    }

    pub fn next_window_session_seq(&self) -> u64 {
        self.window_session_seq.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub fn begin_boot_and_build_restore_plan(&self) -> Result<WindowRestorePlan, AppError> {
        let _guard = self.lock_window_session()?;
        window_session::begin_boot_and_build_restore_plan(&self.data_dir, Utc::now().timestamp())
    }

    pub fn ack_boot_heartbeat(&self) -> Result<(), AppError> {
        let _guard = self.lock_window_session()?;
        window_session::ack_boot_heartbeat(&self.data_dir)
    }

    pub fn save_window_session_ordered(
        &self,
        seq: u64,
        windows: Vec<SavedWindowEntry>,
        clean_quit: bool,
    ) -> Result<bool, AppError> {
        let mut state = self.lock_window_session()?;
        if state.finalized {
            return Ok(false);
        }
        if !clean_quit && seq <= state.last_written_seq {
            return Ok(false);
        }
        window_session::save_window_session(&self.data_dir, windows, clean_quit)?;
        state.last_written_seq = state.last_written_seq.max(seq);
        if clean_quit {
            state.finalized = true;
        }
        Ok(true)
    }

    pub fn save_window_session(
        &self,
        windows: Vec<SavedWindowEntry>,
        clean_quit: bool,
    ) -> Result<(), AppError> {
        let seq = self.next_window_session_seq();
        let _ = self.save_window_session_ordered(seq, windows, clean_quit)?;
        Ok(())
    }

    pub fn remove_window_from_session(&self, window_label: &str) -> Result<(), AppError> {
        let state = self.lock_window_session()?;
        if state.finalized {
            return Ok(());
        }
        window_session::remove_window_from_session(&self.data_dir, window_label)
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
        let snap = {
            let conn = self.lock_conn()?;
            ai_scanner::load_scan_snapshot(&conn)?
        };
        let staged = ai_scanner::collect_changed_ai_sessions(req.home_dir, &snap);
        let mut conn = self.lock_conn()?;
        let _ = ai_scanner::apply_staged_ai_sessions(&mut conn, snap.deletion_epoch, &staged)?;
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

    pub fn lookup_ai_session_identity(
        &self,
        id: &str,
    ) -> Result<(SessionCliKind, String), AppError> {
        let conn = self.lock_conn()?;
        ai_delete::lookup_ai_session_identity(&conn, id)
    }

    pub fn delete_ai_session(
        &self,
        home_dir: &Path,
        path_env: Option<&str>,
        id: &str,
    ) -> Result<AiSessionDeleteResult, AppError> {
        let mut conn = self.lock_conn()?;
        ai_delete::delete_ai_session(&mut conn, home_dir, &self.data_dir, path_env, id)
    }

    pub fn bind_latest_ai_session(
        &self,
        home_dir: &Path,
        temp_root: &Path,
        req: &AiSessionBindRequest,
    ) -> Result<Option<AiSessionSummary>, AppError> {
        let mut conn = self.lock_conn()?;
        ai_scanner::bind_pane_ai_session(&mut conn, home_dir, temp_root, req)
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
