use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use portable_pty::{
    native_pty_system, Child, ChildKiller, CommandBuilder, ExitStatus, MasterPty, PtySize,
};
use uuid::Uuid;

use crate::contracts::{PtySpawnRequest, PtySpawnResponse, PtyTailResponse};
use crate::error::{AppError, ErrorCode};
use crate::services::ansi::compile_triggers;
use crate::services::env_probe::EnvService;
use crate::services::pty_runner::{
    build_shell_argv, spawn_output_pipeline, PtyEventSink, PtyOutputSink, PtyStreamState,
};
use crate::services::shell_integration::{
    prepare_shell_integration_with_command, PreparedShellLaunch,
};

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
    fn kill_all(&self);
}

enum SessionChild {
    Shell(Box<dyn Child + Send + Sync>),
    Installer(Box<dyn ChildKiller + Send + Sync>),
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
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    child: Mutex<SessionChild>,
    #[cfg(unix)]
    child_pid: Option<u32>,
    #[cfg(windows)]
    job: Option<crate::services::windows_job::WindowsJobObject>,
    agy_log_path: Option<PathBuf>,
    stream_state: Arc<PtyStreamState>,
}

pub use crate::services::pty_runner::{agy_log_dir, agy_log_path_for_pty, cleanup_stale_agy_logs};

pub(crate) fn matches_cli_binary_name(command: Option<&str>, expected_stem: &str) -> bool {
    let Some(file_name) = command
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|c| c.rsplit(['/', '\\']).next())
    else {
        return false;
    };
    let name_path = Path::new(file_name);
    let matches_stem = name_path
        .file_stem()
        .and_then(|s| s.to_str())
        .is_some_and(|s| s.eq_ignore_ascii_case(expected_stem));
    let valid_ext = match name_path.extension().and_then(|s| s.to_str()) {
        None => true,
        Some(ext) => ["exe", "cmd", "bat", "com"]
            .iter()
            .any(|known| ext.eq_ignore_ascii_case(known)),
    };
    matches_stem && valid_ext
}

fn prepare_cli_session_hooks(
    req: &PtySpawnRequest,
    pty_id: &str,
) -> (Vec<String>, Option<String>, Option<PathBuf>) {
    let mut args = req.args.clone().unwrap_or_default();
    if req.ssh_host_id.is_some() {
        return (args, None, None);
    }
    let preset = req
        .preset_id
        .as_deref()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();

    if preset == "antigravity" || matches_cli_binary_name(req.command.as_deref(), "agy") {
        let has_log_flag = args
            .iter()
            .any(|a| a == "--log-file" || a.starts_with("--log-file="));
        if !has_log_flag {
            if let Some(log_path) = agy_log_path_for_pty(&std::env::temp_dir(), pty_id) {
                if let Some(parent) = log_path.parent() {
                    let _ = std::fs::create_dir_all(parent);
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        let _ = std::fs::set_permissions(
                            parent,
                            std::fs::Permissions::from_mode(0o700),
                        );
                    }
                }
                args.push("--log-file".to_string());
                args.push(log_path.to_string_lossy().to_string());
                return (args, None, Some(log_path));
            }
        }
        return (args, None, None);
    }

    if preset == "claude" || matches_cli_binary_name(req.command.as_deref(), "claude") {
        let has_session_or_batch_flag = args.iter().any(|a| {
            matches!(
                a.as_str(),
                "--resume"
                    | "-r"
                    | "--continue"
                    | "-c"
                    | "--session-id"
                    | "--fork-session"
                    | "--print"
                    | "-p"
            ) || a.starts_with("--resume=")
                || a.starts_with("--session-id=")
        });
        if !has_session_or_batch_flag {
            let assigned = Uuid::new_v4().to_string();
            args.push("--session-id".to_string());
            args.push(assigned.clone());
            return (args, Some(assigned), None);
        }
    }

    (args, None, None)
}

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

fn installer_launch(id: &str, path: &str) -> std::io::Result<(PathBuf, PreparedShellLaunch)> {
    let (program, args) = super::install_recipes::resolve_install_command(id, path)?;
    #[cfg(windows)]
    return super::windows_shell::installer_launch(&program, &args);
    #[cfg(not(windows))]
    Ok((
        program,
        PreparedShellLaunch {
            argv: args,
            extra_env: HashMap::new(),
        },
    ))
}

fn build_spawn_command(
    integration_dir: &Path,
    shell: &str,
    env_map: &HashMap<String, String>,
    req: &PtySpawnRequest,
    resolved_cwd: &Path,
    effective_args: &[String],
) -> std::io::Result<CommandBuilder> {
    let (mut cmd, shell_launch) = if let Some(id) = &req.install_recipe_id {
        let path = req
            .env
            .as_ref()
            .and_then(|env| env.get("PATH"))
            .or_else(|| env_map.get("PATH"))
            .map_or("", String::as_str);
        let (program, launch) = installer_launch(id, path)?;
        (CommandBuilder::new(program), Some(launch))
    } else {
        let original_zdotdir = req
            .env
            .as_ref()
            .and_then(|env| env.get("ZDOTDIR"))
            .or_else(|| env_map.get("ZDOTDIR"))
            .map(String::as_str);
        let launch = prepare_shell_integration_with_command(
            integration_dir,
            shell,
            original_zdotdir,
            req.command.as_deref(),
            effective_args,
        )?;
        (CommandBuilder::new(shell), launch)
    };
    if let Some(ref launch) = shell_launch {
        cmd.args(&launch.argv);
    } else {
        cmd.args(build_shell_argv(
            shell,
            req.command.as_deref(),
            effective_args,
        ));
    }
    cmd.cwd(resolved_cwd);
    cmd.env_clear();
    let mut env_pairs: Vec<(String, String)> = env_map
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    // Baseline terminal capability env vars applied before preset/request overrides.
    for (k, v) in [
        ("TERM", "xterm-256color"),
        ("COLORTERM", "truecolor"),
        ("TERM_PROGRAM", "Aiter"),
        ("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION")),
        ("FORCE_HYPERLINK", "1"),
    ] {
        env_pairs.push((k.to_string(), v.to_string()));
    }
    if let Some(extra_env) = &req.env {
        env_pairs.extend(extra_env.iter().map(|(k, v)| (k.clone(), v.clone())));
        if let Some(fgbg) = extra_env.get("COLORFGBG") {
            if !fgbg.trim().is_empty() {
                env_pairs.push(("AITER_COLORFGBG".to_string(), fgbg.clone()));
            }
            if is_local_aider_launch(req) && !has_explicit_aider_theme(req, env_map, extra_env) {
                let is_light = fgbg
                    .rsplit(';')
                    .next()
                    .is_some_and(|bg| matches!(bg.trim(), "7" | "15"));
                let aider_var = if is_light {
                    "AIDER_LIGHT_MODE"
                } else {
                    "AIDER_DARK_MODE"
                };
                env_pairs.push((aider_var.to_string(), "true".to_string()));
            }
        }
    }
    if let Some(launch) = shell_launch {
        env_pairs.extend(launch.extra_env);
    }
    #[cfg(windows)]
    {
        inject_windows_runtime_env(&mut env_pairs, env_map, req.env.as_ref());
        env_pairs = super::windows_shell::merge_env_case_insensitive(
            env_pairs.iter().map(|(k, v)| (k.as_str(), v.as_str())),
        );
    }
    for (k, v) in env_pairs {
        cmd.env(k, v);
    }
    Ok(cmd)
}

#[cfg(windows)]
fn find_env_ci<'a>(map: &'a HashMap<String, String>, target: &str) -> Option<&'a str> {
    map.iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(target))
        .map(|(_, v)| v.as_str())
}

#[cfg(windows)]
fn inject_windows_runtime_env(
    env_pairs: &mut Vec<(String, String)>,
    env_map: &HashMap<String, String>,
    req_env: Option<&HashMap<String, String>>,
) {
    let is_set = |key: &str| {
        req_env
            .and_then(|m| find_env_ci(m, key))
            .or_else(|| find_env_ci(env_map, key))
            .is_some_and(|v| !v.trim().is_empty())
    };
    for (src, dst) in [("TEMP", "AITER_WIN_TEMP"), ("TMP", "AITER_WIN_TMP")] {
        if req_env.and_then(|m| find_env_ci(m, dst)).is_some() {
            continue;
        }
        let val = find_env_ci(env_map, src)
            .map(str::to_string)
            .or_else(|| std::env::var(src).ok());
        if let Some(v) = val.filter(|v| !v.trim().is_empty() && v != "/tmp") {
            env_pairs.push((dst.to_string(), v));
        }
    }
    if !is_set("CLAUDE_CODE_GIT_BASH_PATH") {
        if let Some(bash) = crate::services::windows_git_runtime::resolve_windows_git_bash() {
            env_pairs.push((
                "CLAUDE_CODE_GIT_BASH_PATH".to_string(),
                bash.to_string_lossy().into_owned(),
            ));
        }
    }
}

fn is_local_aider_launch(req: &PtySpawnRequest) -> bool {
    if req.ssh_host_id.is_some() {
        return false;
    }
    let preset = req
        .preset_id
        .as_deref()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    preset == "aider" || matches_cli_binary_name(req.command.as_deref(), "aider")
}

fn has_explicit_aider_theme(
    req: &PtySpawnRequest,
    env_map: &HashMap<String, String>,
    extra_env: &HashMap<String, String>,
) -> bool {
    let has_arg = req.args.as_ref().is_some_and(|args| {
        args.iter().any(|a| {
            matches!(
                a.as_str(),
                "--dark-mode"
                    | "--light-mode"
                    | "--user-input-color"
                    | "--assistant-output-color"
                    | "--code-theme"
            ) || a.starts_with("--user-input-color=")
                || a.starts_with("--assistant-output-color=")
                || a.starts_with("--code-theme=")
        })
    });
    has_arg
        || env_map.contains_key("AIDER_DARK_MODE")
        || env_map.contains_key("AIDER_LIGHT_MODE")
        || extra_env.contains_key("AIDER_DARK_MODE")
        || extra_env.contains_key("AIDER_LIGHT_MODE")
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
        let (effective_args, assigned_session_id, agy_log_path) =
            prepare_cli_session_hooks(req, &pty_id);
        let cmd = build_spawn_command(
            &self.shell_integration_dir,
            &resolved_env.shell,
            &resolved_env.env_map,
            req,
            &resolved_cwd,
            &effective_args,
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
        let (session_child, installer) = if req.install_recipe_id.is_some() {
            (SessionChild::Installer(child.clone_killer()), Some(child))
        } else {
            (SessionChild::Shell(child), None)
        };
        let stream_state = Arc::new(PtyStreamState::new());
        let session = Arc::new(PtySession {
            window_label: req.window_label.clone(),
            master: Mutex::new(master),
            writer: Mutex::new(writer),
            child: Mutex::new(session_child),
            #[cfg(unix)]
            child_pid,
            #[cfg(windows)]
            job,
            agy_log_path,
            stream_state: Arc::clone(&stream_state),
        });

        self.sessions
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "PTY registry lock poisoned"))?
            .insert(pty_id.clone(), session);

        let triggers = compile_triggers(req.triggers.as_deref().unwrap_or(&[]));
        let sessions_ref = Arc::clone(&self.sessions);
        let eof_pty_id = pty_id.clone();
        // ConPTY may keep its output pipe open until the host releases the pseudoconsole.
        // Wait on the process independently; keep a separate kill handle for closing the pane.
        let install_exit = installer.map(|mut child| {
            let registry = Arc::clone(&self.sessions);
            let id = pty_id.clone();
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let _ = tx.send(exit_info(child.wait().ok()));
                let session = registry
                    .lock()
                    .ok()
                    .and_then(|mut sessions| sessions.remove(&id));
                drop(session);
            });
            rx
        });
        let on_eof = Box::new(move |sink_alive: bool| -> (Option<i32>, Option<String>) {
            if let Some(exit) = install_exit.filter(|_| sink_alive) {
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
                    SessionChild::Installer(_) => None,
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
            assigned_session_id,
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
        master
            .resize(PtySize {
                rows,
                cols,
                pixel_width,
                pixel_height,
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
            SessionChild::Installer(killer) => {
                let _ = killer.kill();
            }
        }
    }
    if let Some(ref log_path) = session.agy_log_path {
        let _ = std::fs::remove_file(log_path);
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
