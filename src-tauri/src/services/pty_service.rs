use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use uuid::Uuid;

use crate::contracts::{PtySpawnRequest, PtySpawnResponse, PtyTailResponse};
use crate::error::{AppError, ErrorCode};
use crate::services::env_probe::EnvService;
use crate::services::pty_runner::{
    build_shell_argv, spawn_output_pipeline, PtyEventSink, PtyOutputSink, PtyStreamState,
};

pub trait PtyManager: Send + Sync {
    fn spawn(
        &self,
        req: &PtySpawnRequest,
        output_sink: Arc<dyn PtyOutputSink>,
        event_sink: Arc<dyn PtyEventSink>,
    ) -> Result<PtySpawnResponse, AppError>;
    fn write(&self, pty_id: &str, data: &[u8]) -> Result<(), AppError>;
    fn write_batch(&self, pty_ids: &[String], data: &[u8]) -> Result<(), AppError>;
    fn resize(&self, pty_id: &str, cols: u16, rows: u16) -> Result<(), AppError>;
    fn kill(&self, pty_id: &str) -> Result<(), AppError>;
    fn kill_by_window(&self, window_label: &str);
    fn read_tail(&self, pty_id: &str, lines: usize) -> Result<PtyTailResponse, AppError>;
    fn kill_all(&self);
}

struct PtySession {
    window_label: String,
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    child: Mutex<Box<dyn Child + Send + Sync>>,
    child_pid: Option<u32>,
    stream_state: Arc<PtyStreamState>,
}

pub struct PortablePtyManager {
    env_service: EnvService,
    sessions: Mutex<HashMap<String, Arc<PtySession>>>,
}

impl PortablePtyManager {
    pub fn new(env_service: EnvService) -> Self {
        Self {
            env_service,
            sessions: Mutex::new(HashMap::new()),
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
        if let Some(raw) = requested {
            let candidate = Path::new(raw);
            if candidate.is_dir() {
                return candidate.to_path_buf();
            }
        }
        std::env::var_os("HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_dir())
            .unwrap_or_else(|| PathBuf::from("/"))
    }
}

impl PtyManager for PortablePtyManager {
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

        let resolved_env = self.env_service.get_or_probe();
        let resolved_cwd = Self::resolve_cwd(req.cwd.as_deref());
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: req.rows,
                cols: req.cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|err| AppError::new(ErrorCode::PtySpawnFailed, err.to_string()))?;

        let mut cmd = CommandBuilder::new(&resolved_env.shell);
        let args = req.args.as_deref().unwrap_or(&[]);
        cmd.args(build_shell_argv(
            &resolved_env.shell,
            req.command.as_deref(),
            args,
        ));
        cmd.cwd(&resolved_cwd);
        cmd.env_clear();
        for (k, v) in &resolved_env.env_map {
            cmd.env(k, v);
        }
        if let Some(extra_env) = &req.env {
            for (k, v) in extra_env {
                cmd.env(k, v);
            }
        }
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "AICLI");
        cmd.env("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"));

        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|err| AppError::new(ErrorCode::PtySpawnFailed, err.to_string()))?;
        drop(pair.slave);

        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|err| AppError::new(ErrorCode::PtySpawnFailed, err.to_string()))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|err| AppError::new(ErrorCode::PtySpawnFailed, err.to_string()))?;

        let child_pid = child.process_id();
        let pty_id = Uuid::new_v4().to_string();
        let stream_state = Arc::new(PtyStreamState::new());
        let session = Arc::new(PtySession {
            window_label: req.window_label.clone(),
            master: Mutex::new(pair.master),
            writer: Mutex::new(writer),
            child: Mutex::new(child),
            child_pid,
            stream_state: Arc::clone(&stream_state),
        });

        self.sessions
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "PTY registry lock poisoned"))?
            .insert(pty_id.clone(), session);

        spawn_output_pipeline(
            pty_id.clone(),
            reader,
            stream_state,
            output_sink,
            event_sink,
        );

        let resolved_title = req
            .command
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map_or_else(
                || {
                    Path::new(&resolved_env.shell)
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or("shell")
                        .to_string()
                },
                str::to_string,
            );

        Ok(PtySpawnResponse {
            pty_id,
            pid: child_pid,
            resolved_title,
            resolved_cwd: resolved_cwd.to_string_lossy().to_string(),
            shell: resolved_env.shell,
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
        for pty_id in pty_ids {
            self.write(pty_id, data)?;
        }
        Ok(())
    }

    fn resize(&self, pty_id: &str, cols: u16, rows: u16) -> Result<(), AppError> {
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
        master
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|err| AppError::new(ErrorCode::PtyResizeFailed, err.to_string()))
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
        for (_, session) in targets {
            cleanup_session(&session);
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

    fn kill_all(&self) {
        let drained: Vec<Arc<PtySession>> = {
            let Ok(mut guard) = self.sessions.lock() else {
                return;
            };
            guard.drain().map(|(_, s)| s).collect()
        };
        for session in drained {
            cleanup_session(&session);
        }
    }
}

fn cleanup_session(session: &PtySession) {
    #[cfg(unix)]
    if let Some(pid) = session.child_pid {
        crate::services::unix_pgid::terminate_process_group(pid);
    }
    if let Ok(mut child) = session.child.lock() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

#[cfg(test)]
#[path = "pty_service_tests.rs"]
mod tests;
