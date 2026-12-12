use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use portable_pty::{native_pty_system, Child, ChildKiller, ExitStatus, MasterPty, PtySize};
use uuid::Uuid;

use crate::contracts::{
    OmniCommandBlock, PaneStatus, PtySpawnRequest, PtySpawnResponse, PtyTailResponse,
};
use crate::error::{AppError, ErrorCode};
use crate::services::ansi::compile_triggers;
use crate::services::env_probe::EnvService;
use crate::services::pty_command_blocks::CommandBlockLookup;
use crate::services::pty_runner::{
    spawn_output_pipeline, PtyEventSink, PtyOutputSink, PtyStreamState,
};

struct TempFilesGuard(Vec<PathBuf>);

impl TempFilesGuard {
    fn take(&mut self) -> Vec<PathBuf> {
        std::mem::take(&mut self.0)
    }
}

impl Drop for TempFilesGuard {
    fn drop(&mut self) {
        for path in &self.0 {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[derive(Debug, Clone)]
pub struct PtyRuntimeSnapshot {
    pub pty_id: String,
    pub window_label: String,
    pub pane_id: Option<String>,
    pub preset_id: Option<String>,
    pub ssh_host_id: Option<String>,
    pub pid: Option<u32>,
    pub live_cwd: Option<String>,
    pub status: PaneStatus,
    pub detected_ports: Vec<u16>,
    pub last_command_exit_code: Option<i32>,
    pub buffer_cursor: u64,
}

#[derive(Debug, Clone)]
pub struct PtyReadSlice {
    pub pty_id: String,
    pub lines: Vec<String>,
    pub next_cursor: u64,
    pub truncated: bool,
    pub total_buffered: usize,
}

#[derive(Debug, Clone)]
pub struct PtyCommandReadSlice {
    pub pty_id: String,
    pub command: OmniCommandBlock,
    pub lines: Vec<String>,
    pub next_cursor: u64,
    pub truncated: bool,
    pub total_buffered: usize,
}

#[derive(Debug, Clone)]
pub enum PtyCommandLookup {
    Found(PtyCommandReadSlice),
    Pending,
    NotFound,
}

pub trait PtyManager: Send + Sync {
    #[allow(clippy::too_many_lines)]
    fn spawn(
        &self,
        req: &PtySpawnRequest,
        output_sink: Arc<dyn PtyOutputSink>,
        event_sink: Arc<dyn PtyEventSink>,
    ) -> Result<PtySpawnResponse, AppError>;
    fn write(&self, pty_id: &str, data: &[u8]) -> Result<(), AppError>;
    fn write_batch(&self, pty_ids: &[String], data: &[u8]) -> Result<(), AppError>;
    fn resize(
        &self,
        pty_id: &str,
        cols: u16,
        rows: u16,
        pixel_width: u16,
        pixel_height: u16,
    ) -> Result<(), AppError>;
    fn kill(&self, pty_id: &str) -> Result<(), AppError>;
    fn ack(&self, pty_id: &str, bytes: usize) -> Result<(), AppError>;
    fn kill_by_window(&self, window_label: &str);
    fn authorize_window(&self, pty_id: &str, window_label: &str) -> Result<(), AppError>;
    fn authorize_window_if_present(&self, pty_id: &str, window_label: &str)
        -> Result<(), AppError>;
    fn read_tail(&self, pty_id: &str, lines: usize) -> Result<PtyTailResponse, AppError>;
    fn inspect_runtime(&self, pty_id: &str) -> Option<PtyRuntimeSnapshot>;
    fn read_lines_since(
        &self,
        pty_id: &str,
        tail_lines: usize,
        since_cursor: Option<u64>,
    ) -> Result<PtyReadSlice, AppError>;
    fn read_last_command(
        &self,
        _pty_id: &str,
        _max_lines: usize,
    ) -> Result<Option<PtyCommandReadSlice>, AppError> {
        Ok(None)
    }
    fn recent_commands(
        &self,
        _pty_id: &str,
        _limit: usize,
    ) -> Result<Vec<OmniCommandBlock>, AppError> {
        Ok(Vec::new())
    }
    fn enqueue_command_id(
        &self,
        _pty_id: &str,
        _command_id: String,
        _expected_cmdline: Option<String>,
    ) -> Result<(), AppError> {
        Ok(())
    }
    fn remove_pending_command_id(&self, _pty_id: &str, _command_id: &str) {}
    fn has_pending_command_id(&self, _pty_id: &str, _command_id: &str) -> bool {
        false
    }
    fn read_command_by_id(
        &self,
        _pty_id: &str,
        _command_id: &str,
        _max_lines: usize,
    ) -> Result<Option<PtyCommandReadSlice>, AppError> {
        Ok(None)
    }
    fn lookup_command_by_id(
        &self,
        pty_id: &str,
        command_id: &str,
        max_lines: usize,
    ) -> Result<PtyCommandLookup, AppError> {
        if let Some(slice) = self.read_command_by_id(pty_id, command_id, max_lines)? {
            return Ok(PtyCommandLookup::Found(slice));
        }
        if self.has_pending_command_id(pty_id, command_id) {
            return Ok(PtyCommandLookup::Pending);
        }
        Ok(PtyCommandLookup::NotFound)
    }
    fn kill_all(&self);
}

enum SessionChild {
    Shell(Box<dyn Child + Send + Sync>),
    KillHandle(Box<dyn ChildKiller + Send + Sync>),
}

fn exit_info(status: Option<ExitStatus>) -> (Option<i32>, Option<String>) {
    let Some(status) = status else {
        return (None, None);
    };
    let signal = status.signal().map(str::to_owned);
    // Native Windows installers can return HRESULTs with the high bit set.
    let code = signal
        .is_none()
        .then(|| i32::from_ne_bytes(status.exit_code().to_ne_bytes()));
    (code, signal)
}

struct PtySession {
    window_label: String,
    pane_id: Option<String>,
    preset_id: Option<String>,
    ssh_host_id: Option<String>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    child: Mutex<SessionChild>,
    child_pid: Option<u32>,
    #[cfg(windows)]
    job: Option<crate::services::windows_job::WindowsJobObject>,
    temp_files: Vec<PathBuf>,
    stream_state: Arc<PtyStreamState>,
}

#[cfg(test)]
pub(crate) use crate::services::pty_launch::{build_spawn_command, matches_cli_binary_name};
use crate::services::pty_launch::{build_spawn_command_with_hooks, prepare_cli_session_hooks};
pub use crate::services::pty_runner::{agy_log_dir, agy_log_path_for_pty, cleanup_stale_agy_logs};

pub struct PortablePtyManager {
    env_service: EnvService,
    shell_integration_dir: PathBuf,
    sessions: Arc<Mutex<HashMap<String, Arc<PtySession>>>>,
    spawn_lock: Mutex<()>,
}

impl PortablePtyManager {
    pub fn new(env_service: EnvService, shell_integration_dir: PathBuf) -> Self {
        Self {
            env_service,
            shell_integration_dir,
            sessions: Arc::new(Mutex::new(HashMap::new())),
            spawn_lock: Mutex::new(()),
        }
    }

    fn get_session(&self, pty_id: &str) -> Result<Arc<PtySession>, AppError> {
        let guard = self
            .sessions
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "PTY registry lock poisoned"))?;
        guard.get(pty_id).cloned().ok_or_else(|| {
            AppError::with_param(ErrorCode::PtyNotFound, "PTY not found", "ptyId", pty_id)
        })
    }

    fn resolve_cwd(requested: Option<&str>) -> PathBuf {
        if let Some(dir) = requested.map(Path::new).filter(|dir| dir.is_dir()) {
            return dunce::simplified(dir).to_owned();
        }
        crate::services::platform::resolve_home_dir_path()
    }
}

fn resolve_pane_title(shell: &str, command: Option<&str>) -> String {
    command
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map_or_else(
            || {
                Path::new(shell)
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("shell")
                    .to_string()
            },
            str::to_string,
        )
}

impl PtyManager for PortablePtyManager {
    #[allow(clippy::too_many_lines)]
    fn spawn(
        &self,
        req: &PtySpawnRequest,
        output_sink: Arc<dyn PtyOutputSink>,
        event_sink: Arc<dyn PtyEventSink>,
    ) -> Result<PtySpawnResponse, AppError> {
        if req.cols == 0 || req.rows == 0 {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Terminal dimensions must be positive",
            ));
        }

        if req.install_recipe_id.is_some()
            && (req.preset_id.is_some()
                || req.command.is_some()
                || req.args.is_some()
                || req.ssh_host_id.is_some())
        {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Install recipes launch as standalone local commands",
            ));
        }

        let is_plain_interactive_shell = req.command.as_deref().map_or("", str::trim).is_empty()
            && req.install_recipe_id.is_none()
            && req.ssh_host_id.is_none();
        let resolved_env = if is_plain_interactive_shell {
            self.env_service.get_fast_or_fallback()
        } else {
            self.env_service.get_or_probe()
        };
        let resolved_cwd = Self::resolve_cwd(req.cwd.as_deref());
        let pty_id = Uuid::new_v4().to_string();
        let runtime_dir = crate::services::platform::resolve_app_data_dir().join("runtime");
        let hooks = prepare_cli_session_hooks(req, &pty_id, &resolved_env.env_map, &runtime_dir);
        let mut temp_guard = TempFilesGuard(hooks.temp_files);
        let cmd = build_spawn_command_with_hooks(
            &self.shell_integration_dir,
            &resolved_env.shell,
            &resolved_env.env_map,
            req,
            &resolved_cwd,
            &hooks.args,
            &hooks.extra_env,
        )
        .map_err(|err| AppError::new(ErrorCode::PtySpawnFailed, err.to_string()))?;

        // Serialize openpty + spawn_command + slave close to avoid FD/ConPTY inheritance races across concurrent panes.
        let (master, child) = {
            let _spawn_guard = self
                .spawn_lock
                .lock()
                .map_err(|_| AppError::new(ErrorCode::PtySpawnFailed, "PTY spawn lock poisoned"))?;
            let pair = native_pty_system()
                .openpty(PtySize {
                    rows: req.rows,
                    cols: req.cols,
                    pixel_width: req.pixel_width.unwrap_or(0),
                    pixel_height: req.pixel_height.unwrap_or(0),
                })
                .map_err(|err| AppError::new(ErrorCode::PtySpawnFailed, err.to_string()))?;
            let child = pair
                .slave
                .spawn_command(cmd)
                .map_err(|err| AppError::new(ErrorCode::PtySpawnFailed, err.to_string()))?;
            drop(pair.slave);
            (pair.master, child)
        };

        let reader = master
            .try_clone_reader()
            .map_err(|err| AppError::new(ErrorCode::PtySpawnFailed, err.to_string()))?;
        let writer = master
            .take_writer()
            .map_err(|err| AppError::new(ErrorCode::PtySpawnFailed, err.to_string()))?;

        let child_pid = child.process_id();
        #[cfg(windows)]
        let job = child_pid.and_then(crate::services::windows_job::create_kill_on_close_for_pid);
        // Windows shells and installers need an independent waiter: ConPTY can
        // hold the output pipe open until the master is dropped after process exit.
        let (session_child, wait_child) = if cfg!(windows) || req.install_recipe_id.is_some() {
            (SessionChild::KillHandle(child.clone_killer()), Some(child))
        } else {
            (SessionChild::Shell(child), None)
        };
        let stream_state = Arc::new(PtyStreamState::with_size(req.rows, req.cols));
        stream_state.set_live_cwd(resolved_cwd.to_string_lossy().to_string());
        let session = Arc::new(PtySession {
            window_label: req.window_label.clone(),
            pane_id: req.pane_id.clone(),
            preset_id: req.preset_id.clone(),
            ssh_host_id: req.ssh_host_id.clone(),
            master: Mutex::new(master),
            writer: Mutex::new(writer),
            child: Mutex::new(session_child),
            child_pid,
            #[cfg(windows)]
            job,
            temp_files: temp_guard.take(),
            stream_state: Arc::clone(&stream_state),
        });

        self.sessions
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "PTY registry lock poisoned"))?
            .insert(pty_id.clone(), session);

        let triggers = compile_triggers(req.triggers.as_deref().unwrap_or(&[]));
        let sessions_ref = Arc::clone(&self.sessions);
        let eof_pty_id = pty_id.clone();
        let child_exit = wait_child.map(|mut child| {
            let registry = Arc::clone(&self.sessions);
            let id = pty_id.clone();
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let status = exit_info(child.wait().ok());
                let session = registry
                    .lock()
                    .ok()
                    .and_then(|mut sessions| sessions.remove(&id));
                let _ = tx.send(status);
                drop(session);
            });
            rx
        });
        let on_eof = Box::new(move |sink_alive: bool| -> (Option<i32>, Option<String>) {
            if let Some(exit) = child_exit.filter(|_| sink_alive) {
                return exit.recv().unwrap_or_default();
            }
            let removed = sessions_ref
                .lock()
                .ok()
                .and_then(|mut guard| guard.remove(&eof_pty_id));
            let Some(sess) = removed else {
                return (None, None);
            };
            if !sink_alive {
                cleanup_session(&sess);
                return (None, None);
            }
            let status = sess
                .child
                .lock()
                .ok()
                .and_then(|mut child| match &mut *child {
                    SessionChild::Shell(process) => process.wait().ok(),
                    SessionChild::KillHandle(_) => None,
                });
            exit_info(status)
        });
        spawn_output_pipeline(
            pty_id.clone(),
            reader,
            stream_state,
            triggers,
            output_sink,
            event_sink,
            on_eof,
        );

        let resolved_title = resolve_pane_title(&resolved_env.shell, req.command.as_deref());
        Ok(PtySpawnResponse {
            pty_id,
            pid: child_pid,
            resolved_title,
            resolved_cwd: resolved_cwd.to_string_lossy().to_string(),
            shell: resolved_env.shell,
            assigned_session_id: hooks.assigned_session_id,
        })
    }

    fn write(&self, pty_id: &str, data: &[u8]) -> Result<(), AppError> {
        let session = self.get_session(pty_id)?;
        let mut writer = session
            .writer
            .lock()
            .map_err(|_| AppError::new(ErrorCode::PtyWriteFailed, "PTY writer lock poisoned"))?;
        writer
            .write_all(data)
            .and_then(|()| writer.flush())
            .map_err(|err| AppError::new(ErrorCode::PtyWriteFailed, err.to_string()))
    }

    fn write_batch(&self, pty_ids: &[String], data: &[u8]) -> Result<(), AppError> {
        if pty_ids.is_empty() {
            return Ok(());
        }
        let mut succeeded = 0usize;
        let mut first_err: Option<AppError> = None;
        for pty_id in pty_ids {
            match self.write(pty_id, data) {
                Ok(()) => succeeded += 1,
                Err(err) => {
                    if first_err.is_none() {
                        first_err = Some(err);
                    }
                }
            }
        }
        if succeeded > 0 {
            Ok(())
        } else {
            Err(first_err.unwrap_or_else(|| {
                AppError::new(ErrorCode::PtyWriteFailed, "No valid target PTYs")
            }))
        }
    }

    fn resize(
        &self,
        pty_id: &str,
        cols: u16,
        rows: u16,
        pixel_width: u16,
        pixel_height: u16,
    ) -> Result<(), AppError> {
        if cols == 0 || rows == 0 {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Terminal dimensions must be positive",
            ));
        }
        let session = self.get_session(pty_id)?;
        let master = session
            .master
            .lock()
            .map_err(|_| AppError::new(ErrorCode::PtyResizeFailed, "PTY master lock poisoned"))?;
        let res = master
            .resize(PtySize {
                rows,
                cols,
                pixel_width,
                pixel_height,
            })
            .map_err(|err| AppError::new(ErrorCode::PtyResizeFailed, err.to_string()));
        if res.is_ok() {
            session.stream_state.resize_screen(rows, cols);
        }
        res
    }

    fn kill(&self, pty_id: &str) -> Result<(), AppError> {
        let session = {
            let mut guard = self.sessions.lock().map_err(|_| {
                AppError::new(ErrorCode::PtyKillFailed, "PTY registry lock poisoned")
            })?;
            guard.remove(pty_id)
        };
        let Some(session) = session else {
            return Ok(());
        };
        cleanup_session(&session);
        Ok(())
    }

    fn ack(&self, pty_id: &str, bytes: usize) -> Result<(), AppError> {
        let session = self
            .sessions
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "PTY registry lock poisoned"))?
            .get(pty_id)
            .cloned();
        if let Some(session) = session {
            session.stream_state.flow_control.ack(bytes);
        }
        Ok(())
    }

    fn kill_by_window(&self, window_label: &str) {
        let targets: Vec<(String, Arc<PtySession>)> = {
            let Ok(mut guard) = self.sessions.lock() else {
                return;
            };
            let ids: Vec<String> = guard
                .iter()
                .filter(|(_, s)| s.window_label == window_label)
                .map(|(id, _)| id.clone())
                .collect();
            ids.into_iter()
                .filter_map(|id| guard.remove(&id).map(|s| (id, s)))
                .collect()
        };
        let list: Vec<Arc<PtySession>> = targets.into_iter().map(|(_, s)| s).collect();
        cleanup_sessions_parallel(&list);
    }

    fn authorize_window(&self, pty_id: &str, window_label: &str) -> Result<(), AppError> {
        let session = self.get_session(pty_id)?;
        if session.window_label != window_label {
            return Err(AppError::new(
                ErrorCode::PathOutOfBounds,
                format!("PTY {pty_id} does not belong to window {window_label}"),
            ));
        }
        Ok(())
    }

    fn authorize_window_if_present(
        &self,
        pty_id: &str,
        window_label: &str,
    ) -> Result<(), AppError> {
        match self.authorize_window(pty_id, window_label) {
            Ok(()) => Ok(()),
            Err(err) if err.code == ErrorCode::PtyNotFound => Ok(()),
            Err(err) => Err(err),
        }
    }

    fn read_tail(&self, pty_id: &str, lines: usize) -> Result<PtyTailResponse, AppError> {
        let session = self.get_session(pty_id)?;
        let (tail_lines, total_buffered) = session.stream_state.tail(lines);
        Ok(PtyTailResponse {
            pty_id: pty_id.to_string(),
            lines: tail_lines,
            total_buffered,
        })
    }

    fn inspect_runtime(&self, pty_id: &str) -> Option<PtyRuntimeSnapshot> {
        let session = self.get_session(pty_id).ok()?;
        let (live_cwd, status, detected_ports, last_command_exit_code, buffer_cursor) =
            session.stream_state.snapshot_stream_meta();
        Some(PtyRuntimeSnapshot {
            pty_id: pty_id.to_string(),
            window_label: session.window_label.clone(),
            pane_id: session.pane_id.clone(),
            preset_id: session.preset_id.clone(),
            ssh_host_id: session.ssh_host_id.clone(),
            pid: session.child_pid,
            live_cwd,
            status,
            detected_ports,
            last_command_exit_code,
            buffer_cursor,
        })
    }

    fn read_lines_since(
        &self,
        pty_id: &str,
        tail_lines: usize,
        since_cursor: Option<u64>,
    ) -> Result<PtyReadSlice, AppError> {
        let session = self.get_session(pty_id)?;
        let (lines, next_cursor, truncated, total_buffered) =
            session.stream_state.tail_since(tail_lines, since_cursor);
        Ok(PtyReadSlice {
            pty_id: pty_id.to_string(),
            lines,
            next_cursor,
            truncated,
            total_buffered,
        })
    }

    fn read_last_command(
        &self,
        pty_id: &str,
        max_lines: usize,
    ) -> Result<Option<PtyCommandReadSlice>, AppError> {
        let session = self.get_session(pty_id)?;
        let Some((command, lines, next_cursor, truncated, total_buffered)) =
            session.stream_state.read_last_command(max_lines)
        else {
            return Ok(None);
        };
        Ok(Some(PtyCommandReadSlice {
            pty_id: pty_id.to_string(),
            command,
            lines,
            next_cursor,
            truncated,
            total_buffered,
        }))
    }

    fn recent_commands(
        &self,
        pty_id: &str,
        limit: usize,
    ) -> Result<Vec<OmniCommandBlock>, AppError> {
        let session = self.get_session(pty_id)?;
        Ok(session.stream_state.recent_commands(limit))
    }

    fn enqueue_command_id(
        &self,
        pty_id: &str,
        command_id: String,
        expected_cmdline: Option<String>,
    ) -> Result<(), AppError> {
        let session = self.get_session(pty_id)?;
        session
            .stream_state
            .enqueue_command_id(command_id, expected_cmdline);
        Ok(())
    }

    fn remove_pending_command_id(&self, pty_id: &str, command_id: &str) {
        if let Ok(session) = self.get_session(pty_id) {
            session.stream_state.remove_pending_command_id(command_id);
        }
    }

    fn has_pending_command_id(&self, pty_id: &str, command_id: &str) -> bool {
        self.get_session(pty_id)
            .is_ok_and(|s| s.stream_state.has_pending_command_id(command_id))
    }

    fn read_command_by_id(
        &self,
        pty_id: &str,
        command_id: &str,
        max_lines: usize,
    ) -> Result<Option<PtyCommandReadSlice>, AppError> {
        let session = self.get_session(pty_id)?;
        let Some((command, lines, next_cursor, truncated, total_buffered)) = session
            .stream_state
            .read_command_by_id(command_id, max_lines)
        else {
            return Ok(None);
        };
        Ok(Some(PtyCommandReadSlice {
            pty_id: pty_id.to_string(),
            command,
            lines,
            next_cursor,
            truncated,
            total_buffered,
        }))
    }

    fn lookup_command_by_id(
        &self,
        pty_id: &str,
        command_id: &str,
        max_lines: usize,
    ) -> Result<PtyCommandLookup, AppError> {
        let session = self.get_session(pty_id)?;
        match session
            .stream_state
            .lookup_command_by_id(command_id, max_lines)
        {
            CommandBlockLookup::Found {
                command,
                lines,
                next_cursor,
                truncated,
                total_buffered,
            } => Ok(PtyCommandLookup::Found(PtyCommandReadSlice {
                pty_id: pty_id.to_string(),
                command,
                lines,
                next_cursor,
                truncated,
                total_buffered,
            })),
            CommandBlockLookup::Pending => Ok(PtyCommandLookup::Pending),
            CommandBlockLookup::NotFound => Ok(PtyCommandLookup::NotFound),
        }
    }

    fn kill_all(&self) {
        let drained: Vec<Arc<PtySession>> = {
            let Ok(mut guard) = self.sessions.lock() else {
                return;
            };
            guard.drain().map(|(_, s)| s).collect()
        };
        cleanup_sessions_parallel(&drained);
    }
}

fn cleanup_sessions_parallel(sessions: &[Arc<PtySession>]) {
    match sessions.len() {
        0 => {}
        1 => {
            if let Some(first) = sessions.first() {
                cleanup_session(first);
            }
        }
        _ => {
            std::thread::scope(|scope| {
                for session in sessions {
                    scope.spawn(move || cleanup_session(session));
                }
            });
        }
    }
}

fn cleanup_session(session: &PtySession) {
    session.stream_state.flow_control.close();
    #[cfg(unix)]
    if let Some(pid) = session.child_pid {
        crate::services::unix_pgid::terminate_process_group(pid);
    }
    #[cfg(windows)]
    if let Some(ref job) = session.job {
        job.terminate();
    }
    if let Ok(mut child) = session.child.lock() {
        match &mut *child {
            SessionChild::Shell(process) => {
                let _ = process.kill();
                let _ = process.wait();
            }
            SessionChild::KillHandle(killer) => {
                let _ = killer.kill();
            }
        }
    }
    for path in &session.temp_files {
        let _ = std::fs::remove_file(path);
    }
}

impl Drop for PtySession {
    fn drop(&mut self) {
        for path in &self.temp_files {
            let _ = std::fs::remove_file(path);
        }
    }
}

pub fn export_terminal_text(path: &str, content: &str) -> Result<(), AppError> {
    export_terminal_bytes(path, content.as_bytes())
}

pub fn export_terminal_bytes(path: &str, bytes: &[u8]) -> Result<(), AppError> {
    let target = crate::services::fs_service::validate_safe_export_path(path)?;
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
        }
    }
    std::fs::write(&target, bytes).map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))
}

#[cfg(test)]
#[path = "pty_service_tests.rs"]
mod tests;
