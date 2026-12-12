use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::Value;
use uuid::Uuid;

use crate::contracts::{LspDetectItem, LspRpcRecvEvent, LspServerId, LspStartResult};
use crate::error::{AppError, ErrorCode};
use crate::services::env_probe::{
    executable_at, find_executable_in_path, resolve_path_from_env, ResolvedEnv,
};
use crate::services::platform::{background_command, canonicalize_clean};

pub type LspEventSink = Arc<dyn Fn(LspRpcRecvEvent, Vec<String>) + Send + Sync>;

struct LspServerSpec {
    id: LspServerId,
    language_label: &'static str,
    bins: &'static [&'static str],
    args: &'static [&'static str],
}

const LSP_SERVER_SPECS: &[LspServerSpec] = &[
    LspServerSpec {
        id: LspServerId::Typescript,
        language_label: "TypeScript / JS",
        bins: &["typescript-language-server"],
        args: &["--stdio"],
    },
    LspServerSpec {
        id: LspServerId::Rust,
        language_label: "Rust",
        bins: &["rust-analyzer"],
        args: &[],
    },
    LspServerSpec {
        id: LspServerId::Python,
        language_label: "Python",
        bins: &["basedpyright-langserver", "pyright-langserver"],
        args: &["--stdio"],
    },
    LspServerSpec {
        id: LspServerId::Go,
        language_label: "Go",
        bins: &["gopls"],
        args: &[],
    },
    LspServerSpec {
        id: LspServerId::Clangd,
        language_label: "C / C++",
        bins: &["clangd"],
        args: &[],
    },
    LspServerSpec {
        id: LspServerId::Yaml,
        language_label: "YAML",
        bins: &["yaml-language-server"],
        args: &["--stdio"],
    },
    LspServerSpec {
        id: LspServerId::Json,
        language_label: "JSON",
        bins: &["vscode-json-language-server"],
        args: &["--stdio"],
    },
];

fn spec_for(server_id: LspServerId) -> Option<&'static LspServerSpec> {
    LSP_SERVER_SPECS.iter().find(|spec| spec.id == server_id)
}

pub fn find_lsp_bin(
    canon_root: &Path,
    bins: &[&str],
    resolved_env: &ResolvedEnv,
    trust_local_binaries: bool,
) -> Option<(String, PathBuf)> {
    let path_str = resolve_path_from_env(resolved_env);
    for bin in bins {
        if trust_local_binaries {
            let local_node_bin = canon_root.join("node_modules/.bin").join(bin);
            if let Some(resolved) = executable_at(&local_node_bin) {
                return Some(((*bin).to_string(), resolved));
            }
        }
        if let Some(resolved) = find_executable_in_path(bin, path_str) {
            return Some(((*bin).to_string(), resolved));
        }
    }
    None
}

pub fn encode_lsp_frame(json_payload: &str) -> Vec<u8> {
    let header = format!("Content-Length: {}\r\n\r\n", json_payload.len());
    let mut out = Vec::with_capacity(header.len() + json_payload.len());
    out.extend_from_slice(header.as_bytes());
    out.extend_from_slice(json_payload.as_bytes());
    out
}

pub fn read_lsp_frame<R: BufRead>(reader: &mut R) -> std::io::Result<Option<String>> {
    const MAX_LSP_FRAME_BYTES: usize = 32 * 1024 * 1024;
    let mut content_length: Option<usize> = None;
    let mut line = String::new();

    loop {
        line.clear();
        let read_bytes = reader.read_line(&mut line)?;
        if read_bytes == 0 {
            return Ok(None);
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((name, val)) = trimmed.split_once(':') {
            if name.trim().eq_ignore_ascii_case("content-length") {
                if let Ok(len) = val.trim().parse::<usize>() {
                    content_length = Some(len);
                }
            }
        }
    }

    let Some(len) = content_length else {
        return Ok(None);
    };
    if len > MAX_LSP_FRAME_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("LSP frame Content-Length {len} exceeds 32MB limit"),
        ));
    }
    let mut body = vec![0_u8; len];
    reader.read_exact(&mut body)?;
    Ok(Some(String::from_utf8_lossy(&body).to_string()))
}

struct LspSessionState {
    stdin: Option<ChildStdin>,
    child: Child,
    #[cfg(windows)]
    job: Option<crate::services::windows_job::WindowsJobObject>,
    window_labels: HashSet<String>,
    open_docs: HashSet<String>,
    last_activity: Instant,
    closed: bool,
}

struct LspSession {
    id: String,
    server_id: LspServerId,
    project_root: String,
    bin_path: String,
    inner: Mutex<LspSessionState>,
}

#[derive(Default)]
struct LspRegistry {
    sessions: HashMap<String, Arc<LspSession>>,
    by_key: HashMap<(String, LspServerId), String>,
}

#[derive(Clone)]
pub struct LspManager {
    registry: Arc<Mutex<LspRegistry>>,
    idle_timeout_secs: Arc<AtomicU64>,
    gc_started: Arc<AtomicBool>,
}

impl Default for LspManager {
    fn default() -> Self {
        Self::new(300)
    }
}

impl LspManager {
    pub fn new(idle_timeout_secs: u32) -> Self {
        let clamped = u64::from(idle_timeout_secs.clamp(60, 3600));
        Self {
            registry: Arc::new(Mutex::new(LspRegistry::default())),
            idle_timeout_secs: Arc::new(AtomicU64::new(clamped)),
            gc_started: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn set_idle_timeout_secs(&self, secs: u32) {
        self.idle_timeout_secs
            .store(u64::from(secs.clamp(60, 3600)), Ordering::SeqCst);
    }

    fn ensure_gc_loop(&self) {
        if self.gc_started.swap(true, Ordering::SeqCst) {
            return;
        }
        let manager = self.clone();
        thread::spawn(move || loop {
            thread::sleep(Duration::from_secs(15));
            let secs = manager.idle_timeout_secs.load(Ordering::SeqCst);
            let _ = manager.reap_idle_now(Duration::from_secs(secs));
        });
    }

    pub fn detect(
        &self,
        project_root: &str,
        resolved_env: &ResolvedEnv,
        trust_local_binaries: bool,
    ) -> Result<Vec<LspDetectItem>, AppError> {
        let canon_root = canonicalize_clean(project_root).map_err(|err| {
            AppError::with_param(
                ErrorCode::ProjectNotFound,
                format!("Invalid project root: {err}"),
                "projectRoot",
                project_root,
            )
        })?;
        let canon_str = canon_root.to_string_lossy().to_string();

        let running_ids: HashMap<LspServerId, String> = {
            let guard = self
                .registry
                .lock()
                .map_err(|_| AppError::new(ErrorCode::LspError, "LSP registry lock poisoned"))?;
            LSP_SERVER_SPECS
                .iter()
                .filter_map(|spec| {
                    guard
                        .by_key
                        .get(&(canon_str.clone(), spec.id))
                        .map(|sid| (spec.id, sid.clone()))
                })
                .collect()
        };

        Ok(LSP_SERVER_SPECS
            .iter()
            .map(|spec| {
                let found =
                    find_lsp_bin(&canon_root, spec.bins, resolved_env, trust_local_binaries);
                let session_id = running_ids.get(&spec.id).cloned();
                let (binary_name, bin_path) = match found {
                    Some((bin, path)) => (bin, Some(path.to_string_lossy().to_string())),
                    None => (
                        spec.bins.first().copied().unwrap_or_default().to_string(),
                        None,
                    ),
                };
                LspDetectItem {
                    server_id: spec.id,
                    language_label: spec.language_label.to_string(),
                    binary_name,
                    available: bin_path.is_some(),
                    bin_path,
                    running: session_id.is_some(),
                    session_id,
                }
            })
            .collect())
    }

    pub fn start(
        &self,
        project_root: &str,
        server_id: LspServerId,
        window_label: &str,
        resolved_env: &ResolvedEnv,
        trust_local_binaries: bool,
        sink: LspEventSink,
    ) -> Result<LspStartResult, AppError> {
        self.ensure_gc_loop();
        let canon_root = canonicalize_clean(project_root).map_err(|err| {
            AppError::with_param(
                ErrorCode::ProjectNotFound,
                format!("Invalid project root: {err}"),
                "projectRoot",
                project_root,
            )
        })?;
        let canon_str = canon_root.to_string_lossy().to_string();

        if let Some(existing) = self.try_reuse_session(&canon_str, server_id, window_label)? {
            return Ok(existing);
        }

        let spec = spec_for(server_id)
            .ok_or_else(|| AppError::new(ErrorCode::InvalidInput, "Unknown LSP server"))?;
        let (_, bin_path) =
            find_lsp_bin(&canon_root, spec.bins, resolved_env, trust_local_binaries).ok_or_else(
                || {
                    AppError::new(
                        ErrorCode::LspError,
                        format!(
                            "Language server binary not found for {}",
                            spec.language_label
                        ),
                    )
                },
            )?;
        let bin_str = bin_path.to_string_lossy().to_string();

        let mut cmd = build_lsp_command(&bin_path, spec.args, &canon_root, resolved_env);

        let mut child = cmd
            .spawn()
            .map_err(|err| AppError::new(ErrorCode::LspError, err.to_string()))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| AppError::new(ErrorCode::LspError, "Failed to capture LSP stdin"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| AppError::new(ErrorCode::LspError, "Failed to capture LSP stdout"))?;

        let session_id = Uuid::new_v4().to_string();
        let session = new_session_arc(
            session_id.clone(),
            server_id,
            canon_str.clone(),
            bin_str.clone(),
            window_label,
            stdin,
            child,
        );

        if let Some(reused) =
            self.register_or_dedup_session(&canon_str, server_id, window_label, &session)?
        {
            return Ok(reused);
        }

        spawn_lsp_reader_thread(
            Arc::clone(&self.registry),
            Arc::clone(&session),
            stdout,
            sink,
        );

        Ok(LspStartResult {
            session_id,
            server_id,
            bin_path: bin_str,
            reused: false,
        })
    }

    fn register_or_dedup_session(
        &self,
        canon_str: &str,
        server_id: LspServerId,
        window_label: &str,
        session: &Arc<LspSession>,
    ) -> Result<Option<LspStartResult>, AppError> {
        let mut guard = self
            .registry
            .lock()
            .map_err(|_| AppError::new(ErrorCode::LspError, "LSP registry lock poisoned"))?;
        if let Some(race_id) = guard
            .by_key
            .get(&(canon_str.to_string(), server_id))
            .cloned()
        {
            if let Some(race_sess) = guard.sessions.get(&race_id).cloned() {
                if let Ok(mut st) = race_sess.inner.lock() {
                    if !st.closed {
                        st.window_labels.insert(window_label.to_string());
                        st.last_activity = Instant::now();
                        drop(st);
                        drop(guard);
                        terminate_session_locked(session);
                        return Ok(Some(LspStartResult {
                            session_id: race_sess.id.clone(),
                            server_id,
                            bin_path: race_sess.bin_path.clone(),
                            reused: true,
                        }));
                    }
                }
            }
        }
        guard
            .sessions
            .insert(session.id.clone(), Arc::clone(session));
        guard
            .by_key
            .insert((canon_str.to_string(), server_id), session.id.clone());
        Ok(None)
    }

    fn try_reuse_session(
        &self,
        canon_str: &str,
        server_id: LspServerId,
        window_label: &str,
    ) -> Result<Option<LspStartResult>, AppError> {
        let existing = {
            let guard = self
                .registry
                .lock()
                .map_err(|_| AppError::new(ErrorCode::LspError, "LSP registry lock poisoned"))?;
            guard
                .by_key
                .get(&(canon_str.to_string(), server_id))
                .and_then(|id| guard.sessions.get(id).cloned())
        };
        let Some(session) = existing else {
            return Ok(None);
        };
        if let Ok(mut st) = session.inner.lock() {
            if !st.closed {
                st.window_labels.insert(window_label.to_string());
                st.last_activity = Instant::now();
                return Ok(Some(LspStartResult {
                    session_id: session.id.clone(),
                    server_id,
                    bin_path: session.bin_path.clone(),
                    reused: true,
                }));
            }
        }
        Ok(None)
    }

    pub fn send_rpc(&self, session_id: &str, message: &str) -> Result<(), AppError> {
        let session = {
            let guard = self
                .registry
                .lock()
                .map_err(|_| AppError::new(ErrorCode::LspError, "LSP registry lock poisoned"))?;
            guard.sessions.get(session_id).cloned()
        }
        .ok_or_else(|| AppError::new(ErrorCode::LspError, "LSP session not found"))?;

        let frame = encode_lsp_frame(message);
        let parsed = serde_json::from_str::<Value>(message).ok();

        let mut st = session
            .inner
            .lock()
            .map_err(|_| AppError::new(ErrorCode::LspError, "LSP session lock poisoned"))?;
        if st.closed {
            return Err(AppError::new(
                ErrorCode::LspError,
                "LSP session already closed",
            ));
        }
        if let Some(val) = parsed.as_ref() {
            update_open_docs_from_rpc(&mut st.open_docs, val);
        }
        let Some(stdin) = st.stdin.as_mut() else {
            return Err(AppError::new(ErrorCode::LspError, "LSP stdin unavailable"));
        };
        stdin
            .write_all(&frame)
            .and_then(|()| stdin.flush())
            .map_err(|err| AppError::new(ErrorCode::LspError, err.to_string()))?;
        st.last_activity = Instant::now();
        Ok(())
    }

    pub fn stop(&self, session_id: &str) -> Result<(), AppError> {
        let removed = {
            let mut guard = self
                .registry
                .lock()
                .map_err(|_| AppError::new(ErrorCode::LspError, "LSP registry lock poisoned"))?;
            let sess = guard.sessions.remove(session_id);
            if let Some(ref s) = sess {
                if guard
                    .by_key
                    .get(&(s.project_root.clone(), s.server_id))
                    .is_some_and(|id| id == session_id)
                {
                    guard.by_key.remove(&(s.project_root.clone(), s.server_id));
                }
            }
            sess
        };
        if let Some(session) = removed {
            terminate_session_locked(&session);
        }
        Ok(())
    }

    pub fn detach_window(&self, window_label: &str) {
        let mut to_stop = Vec::new();
        if let Ok(mut guard) = self.registry.lock() {
            let candidates: Vec<Arc<LspSession>> = guard.sessions.values().cloned().collect();
            for session in candidates {
                if let Ok(mut st) = session.inner.lock() {
                    st.window_labels.remove(window_label);
                    if st.window_labels.is_empty() {
                        guard.sessions.remove(&session.id);
                        if guard
                            .by_key
                            .get(&(session.project_root.clone(), session.server_id))
                            .is_some_and(|id| id == &session.id)
                        {
                            guard
                                .by_key
                                .remove(&(session.project_root.clone(), session.server_id));
                        }
                        to_stop.push(Arc::clone(&session));
                    }
                }
            }
        }
        for session in to_stop {
            terminate_session_locked(&session);
        }
    }

    pub fn stop_all(&self) {
        let all: Vec<Arc<LspSession>> = {
            let Ok(mut guard) = self.registry.lock() else {
                return;
            };
            guard.by_key.clear();
            guard.sessions.drain().map(|(_, s)| s).collect()
        };
        std::thread::scope(|s| {
            for session in &all {
                s.spawn(move || terminate_session_locked(session));
            }
        });
    }

    pub fn reap_idle_now(&self, threshold: Duration) -> usize {
        let mut stale = Vec::new();
        if let Ok(mut guard) = self.registry.lock() {
            let all: Vec<Arc<LspSession>> = guard.sessions.values().cloned().collect();
            for session in all {
                let should_reap = session.inner.lock().is_ok_and(|st| {
                    !st.closed && st.open_docs.is_empty() && st.last_activity.elapsed() >= threshold
                });
                if should_reap {
                    guard.sessions.remove(&session.id);
                    if guard
                        .by_key
                        .get(&(session.project_root.clone(), session.server_id))
                        .is_some_and(|id| id == &session.id)
                    {
                        guard
                            .by_key
                            .remove(&(session.project_root.clone(), session.server_id));
                    }
                    stale.push(session);
                }
            }
        }
        let count = stale.len();
        for session in stale {
            terminate_session_locked(&session);
        }
        count
    }
}

fn build_lsp_command(
    bin_path: &Path,
    args: &[&str],
    canon_root: &Path,
    resolved_env: &ResolvedEnv,
) -> Command {
    let mut cmd = background_command(bin_path);
    cmd.args(args)
        .current_dir(canon_root)
        .envs(&resolved_env.env_map)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    cmd
}

fn new_session_arc(
    id: String,
    server_id: LspServerId,
    project_root: String,
    bin_path: String,
    window_label: &str,
    stdin: ChildStdin,
    child: Child,
) -> Arc<LspSession> {
    let mut labels = HashSet::new();
    labels.insert(window_label.to_string());
    #[cfg(windows)]
    let job = crate::services::windows_job::create_kill_on_close_for_pid(child.id());
    Arc::new(LspSession {
        id,
        server_id,
        project_root,
        bin_path,
        inner: Mutex::new(LspSessionState {
            stdin: Some(stdin),
            child,
            #[cfg(windows)]
            job,
            window_labels: labels,
            open_docs: HashSet::new(),
            last_activity: Instant::now(),
            closed: false,
        }),
    })
}

fn spawn_lsp_reader_thread(
    registry_ref: Arc<Mutex<LspRegistry>>,
    reader_session: Arc<LspSession>,
    stdout: ChildStdout,
    sink: LspEventSink,
) {
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        while let Ok(Some(message)) = read_lsp_frame(&mut reader) {
            let targets = reader_session
                .inner
                .lock()
                .map_or_default(|st| st.window_labels.iter().cloned().collect::<Vec<_>>());
            if !targets.is_empty() {
                sink(
                    LspRpcRecvEvent {
                        session_id: reader_session.id.clone(),
                        server_id: reader_session.server_id,
                        project_root: reader_session.project_root.clone(),
                        message,
                    },
                    targets,
                );
            }
        }
        if let Ok(mut guard) = registry_ref.lock() {
            guard.sessions.remove(&reader_session.id);
            if guard
                .by_key
                .get(&(
                    reader_session.project_root.clone(),
                    reader_session.server_id,
                ))
                .is_some_and(|id| id == &reader_session.id)
            {
                guard.by_key.remove(&(
                    reader_session.project_root.clone(),
                    reader_session.server_id,
                ));
            }
        }
    });
}

fn update_open_docs_from_rpc(open_docs: &mut HashSet<String>, msg: &Value) {
    let Some(method) = msg.get("method").and_then(Value::as_str) else {
        return;
    };
    let uri = msg
        .get("params")
        .and_then(|p| p.get("textDocument"))
        .and_then(|td| td.get("uri"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let Some(uri) = uri else {
        return;
    };
    match method {
        "textDocument/didOpen" => {
            open_docs.insert(uri);
        }
        "textDocument/didClose" => {
            open_docs.remove(&uri);
        }
        _ => {}
    }
}

fn terminate_session_locked(session: &Arc<LspSession>) {
    let Ok(mut st) = session.inner.lock() else {
        return;
    };
    if st.closed {
        return;
    }
    st.closed = true;
    if let Some(mut stdin) = st.stdin.take() {
        let shutdown =
            encode_lsp_frame(r#"{"jsonrpc":"2.0","id":999999,"method":"shutdown","params":null}"#);
        let exit = encode_lsp_frame(r#"{"jsonrpc":"2.0","method":"exit"}"#);
        let _ = stdin.write_all(&shutdown);
        let _ = stdin.write_all(&exit);
        let _ = stdin.flush();
    }
    #[cfg(unix)]
    {
        let pid = st.child.id();
        crate::services::unix_pgid::terminate_process_group(pid);
    }
    #[cfg(windows)]
    if let Some(job) = st.job.take() {
        job.terminate();
    }
    let _ = st.child.kill();
    let _ = st.child.wait();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contracts::EnvProbeSource;
    use std::fs;
    use std::io::Cursor;

    #[test]
    fn encodes_and_decodes_lsp_frames_including_utf8_and_extra_headers() {
        let msg1 = r#"{"jsonrpc":"2.0","id":1,"result":{"info":"你好世界"}}"#;
        let msg2 = r#"{"jsonrpc":"2.0","method":"window/logMessage","params":{"message":"ok"}}"#;

        let mut stream = encode_lsp_frame(msg1);
        let custom_header = format!(
            "Content-Type: application/vscode-jsonrpc; charset=utf-8\r\ncontent-length: {}\r\n\r\n{}",
            msg2.len(),
            msg2
        );
        stream.extend_from_slice(custom_header.as_bytes());

        let mut cursor = Cursor::new(stream);
        assert_eq!(
            read_lsp_frame(&mut cursor).ok(),
            Some(Some(msg1.to_string()))
        );
        assert_eq!(
            read_lsp_frame(&mut cursor).ok(),
            Some(Some(msg2.to_string()))
        );
        assert_eq!(read_lsp_frame(&mut cursor).ok(), Some(None));
    }

    #[test]
    fn passively_detects_local_node_modules_lsp_binary() -> Result<(), AppError> {
        let dir = std::env::temp_dir().join(format!("aiter_lsp_detect_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let bin_dir = dir.join("node_modules/.bin");
        let _ = fs::create_dir_all(&bin_dir);
        let ts_bin = bin_dir.join("typescript-language-server");
        fs::write(&ts_bin, "#!/bin/sh\nexit 0\n")
            .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        #[cfg(windows)]
        {
            // npm ships both an extensionless POSIX shim and the native .cmd entry.
            fs::write(ts_bin.with_extension("cmd"), "@exit /b 0\r\n")
                .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&ts_bin, fs::Permissions::from_mode(0o755));
        }

        let env = ResolvedEnv {
            shell: "/bin/zsh".to_string(),
            native_path: "/nonexistent-bin".to_string(),
            env_map: HashMap::from([("PATH".to_string(), "/nonexistent-bin".to_string())]),
            source: EnvProbeSource::Fallback,
            duration_ms: 0,
        };
        let mgr = LspManager::default();
        let blocked = mgr.detect(&dir.to_string_lossy(), &env, false)?;
        let ts_blocked = blocked
            .iter()
            .find(|item| item.server_id == LspServerId::Typescript);
        assert!(matches!(ts_blocked, Some(item) if !item.available));

        let items = mgr.detect(&dir.to_string_lossy(), &env, true)?;
        let ts = items
            .iter()
            .find(|item| item.server_id == LspServerId::Typescript);
        let detected = ts
            .filter(|item| item.available)
            .and_then(|item| item.bin_path.as_deref());
        let expected = if cfg!(windows) {
            ts_bin.with_extension("cmd")
        } else {
            ts_bin
        };
        let expected = fs::canonicalize(expected)
            .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        assert_eq!(
            detected.and_then(|path| fs::canonicalize(path).ok()),
            Some(expected)
        );

        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn tracks_open_docs_and_reaps_idle_lsp_sessions() -> Result<(), AppError> {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!("aiter_lsp_reap_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let bin_dir = dir.join("node_modules/.bin");
        let _ = fs::create_dir_all(&bin_dir);
        let mock_bin = bin_dir.join("yaml-language-server");
        let _ = fs::write(
            &mock_bin,
            "#!/bin/sh\nwhile IFS= read -r line; do :; done\n",
        );
        let _ = fs::set_permissions(&mock_bin, fs::Permissions::from_mode(0o755));

        let env = ResolvedEnv {
            shell: "/bin/sh".to_string(),
            native_path: "/bin:/usr/bin".to_string(),
            env_map: HashMap::from([("PATH".to_string(), "/bin:/usr/bin".to_string())]),
            source: EnvProbeSource::Fallback,
            duration_ms: 0,
        };
        let mgr = LspManager::new(60);
        let sink: LspEventSink = Arc::new(|_, _| {});
        let started = mgr.start(
            &dir.to_string_lossy(),
            LspServerId::Yaml,
            "main",
            &env,
            true,
            sink,
        )?;

        mgr.send_rpc(
            &started.session_id,
            r#"{"jsonrpc":"2.0","method":"textDocument/didOpen","params":{"textDocument":{"uri":"file:///a.yaml"}}}"#,
        )?;
        assert_eq!(mgr.reap_idle_now(Duration::ZERO), 0);

        mgr.send_rpc(
            &started.session_id,
            r#"{"jsonrpc":"2.0","method":"textDocument/didClose","params":{"textDocument":{"uri":"file:///a.yaml"}}}"#,
        )?;
        assert_eq!(mgr.reap_idle_now(Duration::ZERO), 1);

        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }
}
