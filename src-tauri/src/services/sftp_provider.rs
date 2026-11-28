use std::cmp::Ordering;
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};
use std::sync::{Arc, Mutex};

use uuid::Uuid;

use crate::contracts::{
    ContentReplaceRequest, ContentReplaceResult, ContentSearchFileGroup, ContentSearchMatch,
    ContentSearchRequest, ContentSearchResult, DirEntryNode, FileChunkReadResult, FileReadResult,
    FsEntryKind, FuzzyFileMatch, ImagePreviewResult, SftpTransferResult, SshHostRole, SshHostStats,
};
use crate::error::{AppError, ErrorCode};
use crate::services::fs_format::{encode_base64, image_mime_for_path};
use crate::services::fs_fuzzy::{make_fuzzy_match, score_fuzzy_path};
use crate::services::fs_provider::WorkspaceFsProvider;
use crate::services::fs_service::{
    decode_chunk_utf8, decode_text_bytes, DEFAULT_CHUNK_READ_BYTES, MAX_CHUNK_READ_BYTES,
    MAX_PEEK_READ_BYTES, MIN_CHUNK_READ_BYTES,
};
use crate::services::sftp_subsystem;
use crate::services::ssh_service::{
    resolve_ssh_binary, sh_single_quote, SshHostService, SshInvocationMode,
};

const MAX_REMOTE_IMAGE_BYTES: u64 = 10 * 1024 * 1024;
const REMOTE_HASH_MISMATCH_PREFIX: &str = "AITER_HASH_MISMATCH";

struct ControlSocketGuard {
    socket_path: PathBuf,
    ssh_service: Arc<SshHostService>,
    host_id: String,
    env_map: Option<HashMap<String, String>>,
}

impl Drop for ControlSocketGuard {
    fn drop(&mut self) {
        let path_env = self
            .env_map
            .as_ref()
            .and_then(|m| m.get("PATH").map(String::as_str));
        if let Ok(inv) = self.ssh_service.build_invocation(
            &self.host_id,
            SshInvocationMode::NonInteractiveCmd,
            None,
            None,
            path_env,
        ) {
            let mut cmd = Command::new(&inv.binary_path);
            cmd.args(["-O", "exit", "-o"])
                .arg(format!(
                    "ControlPath={}",
                    self.socket_path.to_string_lossy()
                ))
                .args(&inv.args)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            crate::services::env_probe::apply_env_map(&mut cmd, self.env_map.as_ref());
            for (k, v) in &inv.extra_env {
                cmd.env(k, v);
            }
            let _ = cmd.status();
        }
        let _ = fs::remove_file(&self.socket_path);
    }
}

pub struct SftpFsProvider {
    host_id: String,
    root: String,
    ssh_service: Arc<SshHostService>,
    socket_guard: Arc<ControlSocketGuard>,
    last_seen_sig: Arc<Mutex<HashMap<String, String>>>,
    sftp_only_mode: Arc<AtomicBool>,
    env_map: Option<HashMap<String, String>>,
}

impl SftpFsProvider {
    #[must_use]
    pub fn new(
        host_id: String,
        root: &str,
        ssh_service: Arc<SshHostService>,
        path_env: Option<String>,
    ) -> Self {
        let env_map = path_env.map(|p| HashMap::from([("PATH".to_string(), p)]));
        Self::new_with_env(host_id, root, ssh_service, env_map)
    }

    #[must_use]
    pub fn new_with_env(
        host_id: String,
        root: &str,
        ssh_service: Arc<SshHostService>,
        env_map: Option<HashMap<String, String>>,
    ) -> Self {
        let normalized_root = normalize_remote_root(root);
        let initial_sftp_only = ssh_service
            .find_host(&host_id)
            .is_ok_and(|h| h.role == SshHostRole::SftpOnly);
        let socket_path =
            std::env::temp_dir().join(format!("aiter-sftp-{}.sock", Uuid::new_v4().simple()));
        let socket_guard = Arc::new(ControlSocketGuard {
            socket_path,
            ssh_service: Arc::clone(&ssh_service),
            host_id: host_id.clone(),
            env_map: env_map.clone(),
        });
        Self {
            host_id,
            root: normalized_root,
            ssh_service,
            socket_guard,
            last_seen_sig: Arc::new(Mutex::new(HashMap::new())),
            sftp_only_mode: Arc::new(AtomicBool::new(initial_sftp_only)),
            env_map,
        }
    }

    #[must_use]
    pub fn with_root(&self, new_root: &str) -> Arc<Self> {
        Arc::new(Self {
            host_id: self.host_id.clone(),
            root: normalize_remote_root(new_root),
            ssh_service: Arc::clone(&self.ssh_service),
            socket_guard: Arc::clone(&self.socket_guard),
            last_seen_sig: Arc::clone(&self.last_seen_sig),
            sftp_only_mode: Arc::clone(&self.sftp_only_mode),
            env_map: self.env_map.clone(),
        })
    }

    #[must_use]
    pub fn use_sftp_subsystem(&self) -> bool {
        self.sftp_only_mode.load(AtomicOrdering::Acquire)
    }

    #[must_use]
    pub fn has_live_control_socket(&self) -> bool {
        self.socket_guard.socket_path.exists()
    }

    fn path_env(&self) -> Option<&str> {
        self.env_map
            .as_ref()
            .and_then(|m| m.get("PATH").map(String::as_str))
    }

    #[must_use]
    pub fn host_id(&self) -> &str {
        &self.host_id
    }

    fn run_remote_shell(
        &self,
        remote_cmd: &str,
        stdin_bytes: Option<&[u8]>,
    ) -> Result<Output, AppError> {
        let timeout = if stdin_bytes.is_some() {
            std::time::Duration::from_secs(300)
        } else {
            std::time::Duration::from_secs(25)
        };
        self.run_remote_shell_with_timeout(remote_cmd, stdin_bytes, timeout)
    }

    fn run_remote_shell_with_timeout(
        &self,
        remote_cmd: &str,
        stdin_bytes: Option<&[u8]>,
        timeout: std::time::Duration,
    ) -> Result<Output, AppError> {
        use std::io::Read;

        let inv = self.ssh_service.build_invocation(
            &self.host_id,
            SshInvocationMode::NonInteractiveCmd,
            Some(&self.socket_guard.socket_path),
            None,
            self.path_env(),
        )?;
        let mut cmd = Command::new(&inv.binary_path);
        cmd.args(&inv.args)
            .arg(remote_cmd)
            .stdin(if stdin_bytes.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        crate::services::env_probe::apply_env_map(&mut cmd, self.env_map.as_ref());
        for (k, v) in &inv.extra_env {
            cmd.env(k, v);
        }

        let mut child = cmd.spawn().map_err(|err| {
            AppError::new(
                ErrorCode::SftpError,
                format!("Failed to invoke SSH transport: {err}"),
            )
        })?;

        let child_stdin = child.stdin.take();
        let mut child_stdout = child.stdout.take();
        let mut child_stderr = child.stderr.take();

        std::thread::scope(|s| {
            let writer_handle = s.spawn(move || -> Result<(), AppError> {
                if let (Some(bytes), Some(mut stdin)) = (stdin_bytes, child_stdin) {
                    if let Err(err) = stdin.write_all(bytes) {
                        if err.kind() != std::io::ErrorKind::BrokenPipe {
                            return Err(AppError::new(
                                ErrorCode::SftpError,
                                format!("Failed to stream upload payload: {err}"),
                            ));
                        }
                    }
                }
                Ok(())
            });
            let out_handle = s.spawn(move || -> Vec<u8> {
                let mut buf = Vec::new();
                if let Some(ref mut out) = child_stdout {
                    let _ = out.read_to_end(&mut buf);
                }
                buf
            });
            let err_handle = s.spawn(move || -> Vec<u8> {
                let mut buf = Vec::new();
                if let Some(ref mut err) = child_stderr {
                    let _ = err.read_to_end(&mut buf);
                }
                buf
            });

            let deadline = std::time::Instant::now() + timeout;
            let status = loop {
                match child.try_wait() {
                    Ok(Some(st)) => break st,
                    Ok(None) => {
                        if std::time::Instant::now() >= deadline {
                            let _ = child.kill();
                            let _ = child.wait();
                            return Err(AppError::new(
                                ErrorCode::Timeout,
                                "Remote SSH/SFTP operation timed out",
                            ));
                        }
                        std::thread::sleep(std::time::Duration::from_millis(20));
                    }
                    Err(err) => {
                        let _ = child.kill();
                        return Err(AppError::new(ErrorCode::SftpError, err.to_string()));
                    }
                }
            };

            let write_res = writer_handle.join().unwrap_or(Ok(()));
            let stdout = out_handle.join().unwrap_or_default();
            let stderr = err_handle.join().unwrap_or_default();
            if status.success() {
                write_res?;
            }
            Ok(Output {
                status,
                stdout,
                stderr,
            })
        })
    }

    fn run_remote_checked(&self, remote_cmd: &str) -> Result<Vec<u8>, AppError> {
        let output = self.run_remote_shell(remote_cmd, None)?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let lower = stderr.to_ascii_lowercase();
            if lower.contains("allows sftp connections only")
                || lower.contains("service allows sftp only")
            {
                self.sftp_only_mode.store(true, AtomicOrdering::Release);
            }
            return Err(AppError::new(
                ErrorCode::SftpError,
                if stderr.is_empty() {
                    "Remote SFTP command failed".to_string()
                } else {
                    stderr
                },
            ));
        }
        Ok(output.stdout)
    }

    #[allow(clippy::too_many_lines)]
    pub fn upload_local_file(
        &self,
        local_path: &str,
        remote_rel_dir: &str,
    ) -> Result<SftpTransferResult, AppError> {
        let local = Path::new(local_path);
        if !local.is_file() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Selected upload path is not a file",
            ));
        }
        let file_name = local
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| AppError::new(ErrorCode::InvalidInput, "Invalid file name"))?;
        let rel_target = if remote_rel_dir.trim().is_empty() {
            file_name.to_string()
        } else {
            format!("{}/{}", remote_rel_dir.trim_matches('/'), file_name)
        };
        let target_remote = resolve_remote_path(&self.root, &rel_target)?;
        let bytes_transferred = fs::metadata(local).map(|m| m.len()).unwrap_or(0);
        if self.use_sftp_subsystem() {
            return sftp_subsystem::subsystem_upload_file(
                &self.ssh_service,
                &self.host_id,
                &self.socket_guard.socket_path,
                self.env_map.as_ref(),
                local_path,
                &target_remote,
                bytes_transferred,
            );
        }

        let inv = self.ssh_service.build_invocation(
            &self.host_id,
            SshInvocationMode::NonInteractiveCmd,
            None,
            None,
            self.path_env(),
        )?;
        let scp_bin = resolve_ssh_binary("scp", self.path_env());
        let mut cmd = Command::new(scp_bin);
        cmd.args([
            "-q",
            "-o",
            &format!(
                "ControlPath={}",
                self.socket_guard.socket_path.to_string_lossy()
            ),
            "-o",
            "ControlMaster=auto",
            "-o",
            "ControlPersist=120",
        ]);
        if inv.host.port != 22 {
            cmd.args(["-P", &inv.host.port.to_string()]);
        }
        if let Some(key) = &inv.host.private_key_path {
            cmd.args(["-i", &crate::services::ssh_service::expand_tilde_path(key)]);
        }
        if local_path.chars().any(char::is_control) || target_remote.chars().any(char::is_control) {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Transfer paths cannot contain control characters",
            ));
        }
        let remote_spec = format!("{}:{}", format_scp_host(&inv.host), target_remote);
        cmd.arg("--")
            .arg(local_path)
            .arg(remote_spec)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        crate::services::env_probe::apply_env_map(&mut cmd, self.env_map.as_ref());
        for (k, v) in &inv.extra_env {
            cmd.env(k, v);
        }
        let child = cmd
            .spawn()
            .map_err(|err| AppError::new(ErrorCode::SftpError, err.to_string()))?;
        let timed = crate::services::env_probe::wait_child_with_timeout(
            child,
            std::time::Duration::from_secs(120),
            512 * 1024,
        )
        .map_err(|err| AppError::new(ErrorCode::SftpError, err.to_string()))?;
        if timed.timed_out {
            return Err(AppError::new(ErrorCode::Timeout, "SCP upload timed out"));
        }
        if !timed.status.is_some_and(|s| s.success()) {
            let stderr = String::from_utf8_lossy(&timed.stderr).trim().to_string();
            return Err(AppError::new(
                ErrorCode::SftpError,
                if stderr.is_empty() {
                    "SCP upload failed".to_string()
                } else {
                    stderr
                },
            ));
        }
        Ok(SftpTransferResult {
            local_path: local_path.to_string(),
            remote_path: target_remote,
            bytes_transferred,
        })
    }

    pub fn download_remote_file(
        &self,
        remote_rel_path: &str,
        local_dest_path: &str,
    ) -> Result<SftpTransferResult, AppError> {
        let remote_abs = resolve_remote_path(&self.root, remote_rel_path)?;
        if self.use_sftp_subsystem() {
            return sftp_subsystem::subsystem_download_file(
                &self.ssh_service,
                &self.host_id,
                &self.socket_guard.socket_path,
                self.env_map.as_ref(),
                &remote_abs,
                local_dest_path,
            );
        }
        let inv = self.ssh_service.build_invocation(
            &self.host_id,
            SshInvocationMode::NonInteractiveCmd,
            None,
            None,
            self.path_env(),
        )?;
        let scp_bin = resolve_ssh_binary("scp", self.path_env());
        let mut cmd = Command::new(scp_bin);
        cmd.args([
            "-q",
            "-o",
            &format!(
                "ControlPath={}",
                self.socket_guard.socket_path.to_string_lossy()
            ),
            "-o",
            "ControlMaster=auto",
            "-o",
            "ControlPersist=120",
        ]);
        if inv.host.port != 22 {
            cmd.args(["-P", &inv.host.port.to_string()]);
        }
        if let Some(key) = &inv.host.private_key_path {
            cmd.args(["-i", &crate::services::ssh_service::expand_tilde_path(key)]);
        }
        if local_dest_path.chars().any(char::is_control) || remote_abs.chars().any(char::is_control)
        {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Transfer paths cannot contain control characters",
            ));
        }
        let remote_spec = format!("{}:{}", format_scp_host(&inv.host), remote_abs);
        cmd.arg("--")
            .arg(remote_spec)
            .arg(local_dest_path)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        crate::services::env_probe::apply_env_map(&mut cmd, self.env_map.as_ref());
        for (k, v) in &inv.extra_env {
            cmd.env(k, v);
        }
        let child = cmd
            .spawn()
            .map_err(|err| AppError::new(ErrorCode::SftpError, err.to_string()))?;
        let timed = crate::services::env_probe::wait_child_with_timeout(
            child,
            std::time::Duration::from_secs(120),
            512 * 1024,
        )
        .map_err(|err| AppError::new(ErrorCode::SftpError, err.to_string()))?;
        if timed.timed_out {
            return Err(AppError::new(ErrorCode::Timeout, "SCP download timed out"));
        }
        if !timed.status.is_some_and(|s| s.success()) {
            let stderr = String::from_utf8_lossy(&timed.stderr).trim().to_string();
            return Err(AppError::new(
                ErrorCode::SftpError,
                if stderr.is_empty() {
                    "SCP download failed".to_string()
                } else {
                    stderr
                },
            ));
        }
        let bytes_transferred = fs::metadata(local_dest_path).map(|m| m.len()).unwrap_or(0);
        Ok(SftpTransferResult {
            local_path: local_dest_path.to_string(),
            remote_path: remote_abs,
            bytes_transferred,
        })
    }

    pub fn sample_host_stats(&self) -> Result<SshHostStats, AppError> {
        let cmd = concat!(
            "printf 'LOAD:'; cat /proc/loadavg 2>/dev/null || sysctl -n vm.loadavg 2>/dev/null || echo '';",
            "printf '\\nMEM:'; awk '/MemTotal|MemAvailable/{printf \"%s=%s;\",$1,$2}' /proc/meminfo 2>/dev/null || echo '';",
            "printf '\\nDISK:'; df -P / 2>/dev/null | tail -n 1 || echo '';",
            "printf '\\nCPU:'; head -n 1 /proc/stat 2>/dev/null || echo ''"
        );
        let raw = self.run_remote_checked(cmd)?;
        let text = String::from_utf8_lossy(&raw);
        Ok(parse_host_stats_output(&text))
    }

    fn remote_stat_size(&self, remote_abs: &str) -> Result<u64, AppError> {
        let q = sh_single_quote(remote_abs);
        let script = format!("if [ -d {q} ]; then echo __DIR__; else wc -c < {q}; fi");
        let raw = self.run_remote_checked(&script)?;
        let text = String::from_utf8_lossy(&raw).trim().to_string();
        if text == "__DIR__" {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Target path is a directory",
            ));
        }
        text.parse::<u64>()
            .map_err(|_| AppError::new(ErrorCode::SftpError, "Failed to read remote file size"))
    }
}

impl WorkspaceFsProvider for SftpFsProvider {
    fn root(&self) -> &str {
        &self.root
    }

    fn read_dir(&self, rel_dir: &str, show_ignored: bool) -> Result<Vec<DirEntryNode>, AppError> {
        let target_abs = resolve_remote_path(&self.root, rel_dir)?;
        if self.use_sftp_subsystem() {
            return sftp_subsystem::subsystem_read_dir(
                &self.ssh_service,
                &self.host_id,
                &self.socket_guard.socket_path,
                self.env_map.as_ref(),
                &target_abs,
                rel_dir,
                show_ignored,
            );
        }
        let q = sh_single_quote(&target_abs);
        let cmd = format!("LC_ALL=C ls -1Ap -- {q}");
        match self.run_remote_checked(&cmd) {
            Ok(raw) => {
                let stdout = String::from_utf8_lossy(&raw);
                Ok(parse_ls_output(&stdout, rel_dir, show_ignored))
            }
            Err(_) if self.use_sftp_subsystem() => sftp_subsystem::subsystem_read_dir(
                &self.ssh_service,
                &self.host_id,
                &self.socket_guard.socket_path,
                self.env_map.as_ref(),
                &target_abs,
                rel_dir,
                show_ignored,
            ),
            Err(err) => Err(err),
        }
    }

    fn fuzzy_search(&self, query: &str, limit: u32) -> Result<Vec<FuzzyFileMatch>, AppError> {
        if self.use_sftp_subsystem() {
            let max_results = usize::try_from(limit.clamp(1, 200)).unwrap_or(50);
            let entries = sftp_subsystem::subsystem_read_dir(
                &self.ssh_service,
                &self.host_id,
                &self.socket_guard.socket_path,
                self.env_map.as_ref(),
                &self.root,
                "",
                false,
            )?;
            let mut matches: Vec<FuzzyFileMatch> = entries
                .into_iter()
                .filter(|e| !e.is_dir)
                .filter_map(|e| {
                    score_fuzzy_path(&e.rel_path, query).map(|sc| make_fuzzy_match(e.rel_path, sc))
                })
                .collect();
            matches.sort_by(|a, b| {
                b.score
                    .cmp(&a.score)
                    .then_with(|| a.rel_path.cmp(&b.rel_path))
            });
            matches.truncate(max_results);
            return Ok(matches);
        }
        let q_root = sh_single_quote(&self.root);
        let max_results = usize::try_from(limit.clamp(1, 200)).unwrap_or(50);
        let cmd = format!(
            "find {q_root} -maxdepth 4 -not -path '*/.git/*' -not -path '*/node_modules/*' -type f 2>/dev/null | head -n 1500"
        );
        let raw = self.run_remote_checked(&cmd)?;
        let stdout = String::from_utf8_lossy(&raw);
        let prefix = if self.root == "/" {
            "/".to_string()
        } else {
            format!("{}/", self.root.trim_end_matches('/'))
        };
        let mut matches = Vec::new();
        for line in stdout.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let rel = trimmed
                .strip_prefix(&prefix)
                .unwrap_or(trimmed)
                .trim_start_matches('/');
            if let Some(score) = score_fuzzy_path(rel, query) {
                matches.push(make_fuzzy_match(rel.to_string(), score));
            }
        }
        matches.sort_by(|a, b| {
            b.score
                .cmp(&a.score)
                .then_with(|| a.rel_path.cmp(&b.rel_path))
        });
        matches.truncate(max_results);
        Ok(matches)
    }

    fn create_entry(&self, rel_path: &str, kind: FsEntryKind) -> Result<(), AppError> {
        if rel_path.trim().is_empty() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Entry path cannot be empty",
            ));
        }
        let target_abs = resolve_remote_path(&self.root, rel_path)?;
        if self.use_sftp_subsystem() {
            return sftp_subsystem::subsystem_create_entry(
                &self.ssh_service,
                &self.host_id,
                &self.socket_guard.socket_path,
                self.env_map.as_ref(),
                &target_abs,
                kind,
            );
        }
        let q = sh_single_quote(&target_abs);
        let cmd = match kind {
            FsEntryKind::Dir => format!("mkdir -p -- {q}"),
            FsEntryKind::File => {
                let parent = Path::new(&target_abs)
                    .parent()
                    .map_or_else(|| "/".to_string(), |p| p.to_string_lossy().to_string());
                let qp = sh_single_quote(&parent);
                format!("mkdir -p -- {qp} && test ! -e {q} && : > {q}")
            }
        };
        let _ = self.run_remote_checked(&cmd)?;
        Ok(())
    }

    fn rename_entry(&self, old_rel_path: &str, new_rel_path: &str) -> Result<(), AppError> {
        if old_rel_path.trim().is_empty() || new_rel_path.trim().is_empty() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Entry path cannot be empty",
            ));
        }
        let old_abs = resolve_remote_path(&self.root, old_rel_path)?;
        let new_abs = resolve_remote_path(&self.root, new_rel_path)?;
        if self.use_sftp_subsystem() {
            return sftp_subsystem::subsystem_rename_entry(
                &self.ssh_service,
                &self.host_id,
                &self.socket_guard.socket_path,
                self.env_map.as_ref(),
                &old_abs,
                &new_abs,
            );
        }
        let parent = Path::new(&new_abs)
            .parent()
            .map_or_else(|| "/".to_string(), |p| p.to_string_lossy().to_string());
        let cmd = format!(
            "mkdir -p -- {} && test ! -e {} && mv -- {} {}",
            sh_single_quote(&parent),
            sh_single_quote(&new_abs),
            sh_single_quote(&old_abs),
            sh_single_quote(&new_abs),
        );
        let _ = self.run_remote_checked(&cmd)?;
        Ok(())
    }

    fn trash_entry(&self, rel_path: &str) -> Result<(), AppError> {
        if rel_path.trim().is_empty() {
            return Err(AppError::new(
                ErrorCode::PathOutOfBounds,
                "Cannot delete remote workspace root",
            ));
        }
        let target_abs = resolve_remote_path(&self.root, rel_path)?;
        if target_abs == self.root || target_abs == "/" {
            return Err(AppError::new(
                ErrorCode::PathOutOfBounds,
                "Cannot delete remote root directory",
            ));
        }
        if self.use_sftp_subsystem() {
            return sftp_subsystem::subsystem_remove_entry(
                &self.ssh_service,
                &self.host_id,
                &self.socket_guard.socket_path,
                self.env_map.as_ref(),
                &target_abs,
                0,
            );
        }
        let q = sh_single_quote(&target_abs);
        let _ = self.run_remote_checked(&format!("rm -rf -- {q}"))?;
        Ok(())
    }

    fn read_file(&self, rel_path: &str) -> Result<FileReadResult, AppError> {
        if rel_path.trim().is_empty() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "File path cannot be empty",
            ));
        }
        let target_abs = resolve_remote_path(&self.root, rel_path)?;
        let (byte_size, raw) = if self.use_sftp_subsystem() {
            let full = sftp_subsystem::subsystem_fetch_bytes(
                &self.ssh_service,
                &self.host_id,
                &self.socket_guard.socket_path,
                self.env_map.as_ref(),
                &target_abs,
            )?;
            let total = u64::try_from(full.len()).unwrap_or(0);
            let max_usize = usize::try_from(MAX_PEEK_READ_BYTES).unwrap_or(full.len());
            let sliced = if full.len() > max_usize {
                full[..max_usize].to_vec()
            } else {
                full
            };
            (total, sliced)
        } else {
            let sz = self.remote_stat_size(&target_abs)?;
            let q = sh_single_quote(&target_abs);
            let bytes =
                self.run_remote_checked(&format!("head -c {MAX_PEEK_READ_BYTES} -- {q}"))?;
            (sz, bytes)
        };
        let truncated = byte_size > MAX_PEEK_READ_BYTES;
        let (content, is_binary) = decode_text_bytes(&raw, truncated);
        if !is_binary && !truncated {
            let sig = compute_content_sig(content.as_bytes());
            if let Ok(mut guard) = self.last_seen_sig.lock() {
                guard.insert(target_abs, sig);
            }
        }
        Ok(FileReadResult {
            rel_path: rel_path.trim_start_matches("./").to_string(),
            content,
            encoding: if is_binary { "binary" } else { "utf-8" }.to_string(),
            is_binary,
            byte_size,
            truncated,
        })
    }

    fn read_file_chunk(
        &self,
        rel_path: &str,
        offset: Option<u64>,
        max_bytes: Option<u32>,
        from_end: bool,
    ) -> Result<FileChunkReadResult, AppError> {
        if rel_path.trim().is_empty() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "File path cannot be empty",
            ));
        }
        let target_abs = resolve_remote_path(&self.root, rel_path)?;
        let chunk_len = u64::from(
            max_bytes
                .unwrap_or(DEFAULT_CHUNK_READ_BYTES)
                .clamp(MIN_CHUNK_READ_BYTES, MAX_CHUNK_READ_BYTES),
        );
        let (byte_size, raw_start, buf) = if self.use_sftp_subsystem() {
            let full = sftp_subsystem::subsystem_fetch_bytes(
                &self.ssh_service,
                &self.host_id,
                &self.socket_guard.socket_path,
                self.env_map.as_ref(),
                &target_abs,
            )?;
            let sz = u64::try_from(full.len()).unwrap_or(0);
            let start = if from_end {
                sz.saturating_sub(chunk_len)
            } else {
                offset.unwrap_or(0).min(sz)
            };
            let s_idx = usize::try_from(start).unwrap_or(0).min(full.len());
            let e_idx = s_idx
                .saturating_add(usize::try_from(chunk_len).unwrap_or(0))
                .min(full.len());
            (sz, start, full[s_idx..e_idx].to_vec())
        } else {
            let sz = self.remote_stat_size(&target_abs)?;
            let start = if from_end {
                sz.saturating_sub(chunk_len)
            } else {
                offset.unwrap_or(0).min(sz)
            };
            let q = sh_single_quote(&target_abs);
            let cmd = if from_end {
                format!("tail -c {chunk_len} -- {q}")
            } else {
                let skip_one_based = start.saturating_add(1);
                format!("tail -c +{skip_one_based} -- {q} | head -c {chunk_len}")
            };
            let bytes = self.run_remote_checked(&cmd)?;
            (sz, start, bytes)
        };
        let norm_rel = rel_path.trim_start_matches("./").to_string();
        let probe_len = buf.len().min(8192);
        if buf[..probe_len].contains(&0) {
            return Ok(FileChunkReadResult {
                rel_path: norm_rel,
                content: String::new(),
                encoding: "binary".to_string(),
                is_binary: true,
                byte_size,
                start_offset: raw_start,
                end_offset: raw_start,
                has_prev: raw_start > 0,
                has_next: false,
            });
        }
        let (content, is_binary) = decode_chunk_utf8(&buf, raw_start, byte_size);
        if is_binary {
            return Ok(FileChunkReadResult {
                rel_path: norm_rel,
                content: String::new(),
                encoding: "binary".to_string(),
                is_binary: true,
                byte_size,
                start_offset: raw_start,
                end_offset: raw_start,
                has_prev: raw_start > 0,
                has_next: false,
            });
        }
        let lead_skip = if raw_start > 0 {
            buf.iter()
                .take(3)
                .take_while(|b| (*b & 0xC0) == 0x80)
                .count()
        } else {
            0
        };
        let start_offset = raw_start + u64::try_from(lead_skip).unwrap_or(0);
        let end_offset = start_offset + u64::try_from(content.len()).unwrap_or(0);
        Ok(FileChunkReadResult {
            rel_path: norm_rel,
            content,
            encoding: "utf-8".to_string(),
            is_binary: false,
            byte_size,
            start_offset,
            end_offset,
            has_prev: start_offset > 0,
            has_next: end_offset < byte_size,
        })
    }

    fn write_file(&self, rel_path: &str, content: &str) -> Result<(), AppError> {
        if rel_path.trim().is_empty() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "File path cannot be empty",
            ));
        }
        let target_abs = resolve_remote_path(&self.root, rel_path)?;
        let expected_sig = self
            .last_seen_sig
            .lock()
            .ok()
            .and_then(|g| g.get(&target_abs).cloned());
        if let Some(prev_sig) = expected_sig {
            let current_raw = if self.use_sftp_subsystem() {
                sftp_subsystem::subsystem_fetch_bytes(
                    &self.ssh_service,
                    &self.host_id,
                    &self.socket_guard.socket_path,
                    self.env_map.as_ref(),
                    &target_abs,
                )
                .unwrap_or_default()
            } else {
                let q = sh_single_quote(&target_abs);
                self.run_remote_checked(&format!("cat -- {q} 2>/dev/null || true"))?
            };
            let current_sig = compute_content_sig(&current_raw);
            if current_sig != prev_sig {
                return Err(AppError::new(
                    ErrorCode::SftpError,
                    format!("{REMOTE_HASH_MISMATCH_PREFIX}: Remote file changed externally since last read; reload before saving"),
                ));
            }
        }
        if self.use_sftp_subsystem() {
            sftp_subsystem::subsystem_put_bytes_atomic(
                &self.ssh_service,
                &self.host_id,
                &self.socket_guard.socket_path,
                self.env_map.as_ref(),
                &target_abs,
                content.as_bytes(),
            )?;
            if let Ok(mut guard) = self.last_seen_sig.lock() {
                guard.insert(target_abs, compute_content_sig(content.as_bytes()));
            }
            return Ok(());
        }
        let q = sh_single_quote(&target_abs);
        let tmp_abs = format!("{target_abs}.aiter-tmp-{}", Uuid::new_v4().simple());
        let qt = sh_single_quote(&tmp_abs);
        let cmd = format!("cat > {qt} && mv -f -- {qt} {q}");
        let output = self.run_remote_shell(&cmd, Some(content.as_bytes()))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(AppError::new(
                ErrorCode::SftpError,
                if stderr.is_empty() {
                    "Failed to save remote file".to_string()
                } else {
                    stderr
                },
            ));
        }
        if let Ok(mut guard) = self.last_seen_sig.lock() {
            guard.insert(target_abs, compute_content_sig(content.as_bytes()));
        }
        Ok(())
    }

    fn search_content(&self, req: &ContentSearchRequest) -> Result<ContentSearchResult, AppError> {
        if self.use_sftp_subsystem() {
            return Err(AppError::new(
                ErrorCode::SftpError,
                "Full-text search requires remote shell access and is unavailable on SFTP-only hosts",
            ));
        }
        let query = req.query.trim();
        if query.is_empty() {
            return Ok(ContentSearchResult {
                groups: Vec::new(),
                total_matches: 0,
                total_files: 0,
                truncated: false,
                skipped_large_files: 0,
            });
        }
        let max_matches = req.max_matches.unwrap_or(200).clamp(1, 2000);
        let mut flags = String::from("-rnI");
        if !req.is_regex {
            flags.push('F');
        }
        if !req.case_sensitive {
            flags.push('i');
        }
        if req.whole_word {
            flags.push('w');
        }
        let cmd = format!(
            "grep {flags} --exclude-dir=.git --exclude-dir=node_modules -- {} {} 2>/dev/null | head -n {max_matches}",
            sh_single_quote(query),
            sh_single_quote(&self.root),
        );
        let output = self.run_remote_shell(&cmd, None)?;
        let stdout = String::from_utf8_lossy(&output.stdout);
        Ok(parse_remote_grep_output(
            &stdout,
            &self.root,
            query,
            max_matches,
        ))
    }

    fn replace_content(
        &self,
        _req: &ContentReplaceRequest,
    ) -> Result<ContentReplaceResult, AppError> {
        Err(AppError::new(
            ErrorCode::SftpError,
            "Batch replace is not supported on remote SFTP workspaces",
        ))
    }

    fn read_image_preview(&self, rel_path: &str) -> Result<ImagePreviewResult, AppError> {
        let mime = image_mime_for_path(rel_path).ok_or_else(|| {
            AppError::new(
                ErrorCode::InvalidInput,
                "Unsupported image format for preview",
            )
        })?;
        let target_abs = resolve_remote_path(&self.root, rel_path)?;
        let (byte_size, bytes) = if self.use_sftp_subsystem() {
            let buf = sftp_subsystem::subsystem_fetch_bytes(
                &self.ssh_service,
                &self.host_id,
                &self.socket_guard.socket_path,
                self.env_map.as_ref(),
                &target_abs,
            )?;
            let sz = u64::try_from(buf.len()).unwrap_or(0);
            if sz > MAX_REMOTE_IMAGE_BYTES {
                return Err(AppError::new(
                    ErrorCode::InvalidInput,
                    "Image exceeds 10MB preview limit",
                ));
            }
            (sz, buf)
        } else {
            let sz = self.remote_stat_size(&target_abs)?;
            if sz > MAX_REMOTE_IMAGE_BYTES {
                return Err(AppError::new(
                    ErrorCode::InvalidInput,
                    "Image exceeds 10MB preview limit",
                ));
            }
            let buf =
                self.run_remote_checked(&format!("cat -- {}", sh_single_quote(&target_abs)))?;
            (sz, buf)
        };
        let data_url = format!("data:{mime};base64,{}", encode_base64(&bytes));
        Ok(ImagePreviewResult {
            rel_path: rel_path.trim_start_matches("./").to_string(),
            mime_type: mime.to_string(),
            data_url,
            byte_size,
        })
    }

    fn resolve_local_path(&self, _rel_path: &str, _must_exist: bool) -> Result<PathBuf, AppError> {
        Err(AppError::new(
            ErrorCode::SftpError,
            "Remote SFTP entries have no local filesystem path",
        ))
    }
}

#[must_use]
pub fn format_sftp_virtual_root(host_id: &str, remote_root: &str) -> String {
    let norm = normalize_remote_root(remote_root);
    format!("sftp://{}{}", host_id.trim(), norm)
}

#[must_use]
pub fn parse_sftp_virtual_root(raw: &str) -> Option<(&str, String)> {
    let rest = raw.trim().strip_prefix("sftp://")?;
    if rest.is_empty() {
        return None;
    }
    match rest.find('/') {
        Some(0) => None,
        Some(idx) => Some((&rest[..idx], normalize_remote_root(&rest[idx..]))),
        None => Some((rest, "/".to_string())),
    }
}

fn format_scp_host(host: &crate::contracts::SshHostConfig) -> String {
    if host.source == crate::contracts::SshHostSource::SshConfig {
        host.name.clone()
    } else if host.username.trim().is_empty() {
        host.host.clone()
    } else {
        format!("{}@{}", host.username.trim(), host.host)
    }
}

pub fn normalize_remote_root(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "/" {
        return "/".to_string();
    }
    let trimmed = trimmed.trim_end_matches('/');
    if trimmed.starts_with('/') {
        trimmed.to_string()
    } else {
        format!("/{trimmed}")
    }
}

pub fn resolve_remote_path(root: &str, rel_path: &str) -> Result<String, AppError> {
    if rel_path.contains('\0') {
        return Err(AppError::new(
            ErrorCode::PathOutOfBounds,
            "Invalid NUL byte in path",
        ));
    }
    let base = normalize_remote_root(root);
    let trimmed = rel_path.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == "./" {
        return Ok(base);
    }
    if trimmed.starts_with('/') {
        return Err(AppError::new(
            ErrorCode::PathOutOfBounds,
            "Absolute path not permitted inside workspace relative query",
        ));
    }
    let mut parts: Vec<&str> = Vec::new();
    for seg in trimmed.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            return Err(AppError::new(
                ErrorCode::PathOutOfBounds,
                "Path traversal outside remote root is forbidden",
            ));
        }
        parts.push(seg);
    }
    if parts.is_empty() {
        return Ok(base);
    }
    if base == "/" {
        Ok(format!("/{}", parts.join("/")))
    } else {
        Ok(format!("{}/{}", base, parts.join("/")))
    }
}

#[must_use]
pub fn parse_ls_output(stdout: &str, rel_dir: &str, show_ignored: bool) -> Vec<DirEntryNode> {
    let prefix = rel_dir.trim_matches('/');
    let mut nodes = Vec::new();
    for line in stdout.lines() {
        let trimmed = line.trim_end_matches('\r');
        if trimmed.is_empty() || trimmed == "./" || trimmed == "../" {
            continue;
        }
        let is_dir = trimmed.ends_with('/');
        let name = trimmed.trim_end_matches('/').to_string();
        if name.is_empty() || name == "." || name == ".." {
            continue;
        }
        let is_ignored = name.starts_with('.');
        if !show_ignored && is_ignored {
            continue;
        }
        let rel_path = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}/{name}")
        };
        nodes.push(DirEntryNode {
            name,
            rel_path,
            is_dir,
            is_ignored,
        });
    }
    nodes.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => Ordering::Less,
        (false, true) => Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });
    nodes
}

#[must_use]
pub fn parse_host_stats_output(raw: &str) -> SshHostStats {
    let mut stats = SshHostStats::default();
    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix("LOAD:") {
            let trimmed = rest.trim().trim_matches('{').trim_matches('}').trim();
            if let Some(first) = trimmed.split_whitespace().next() {
                if !first.is_empty() {
                    stats.load_avg = Some(first.to_string());
                }
            }
        } else if let Some(rest) = line.strip_prefix("MEM:") {
            let mut total_kb: Option<u64> = None;
            let mut avail_kb: Option<u64> = None;
            for part in rest.split(';') {
                if let Some((k, v)) = part.split_once('=') {
                    let num = v.trim().parse::<u64>().ok();
                    if k.starts_with("MemTotal") {
                        total_kb = num;
                    } else if k.starts_with("MemAvailable") {
                        avail_kb = num;
                    }
                }
            }
            if let (Some(tot), Some(avail)) = (total_kb, avail_kb) {
                let used = tot.saturating_sub(avail);
                stats.mem_total_mb = Some(tot / 1024);
                stats.mem_used_mb = Some(used / 1024);
            }
        } else if let Some(rest) = line.strip_prefix("DISK:") {
            for tok in rest.split_whitespace() {
                if let Some(pct_str) = tok.strip_suffix('%') {
                    if let Ok(pct) = pct_str.parse::<u8>() {
                        stats.disk_used_percent = Some(pct.min(100));
                    }
                }
            }
        } else if let Some(rest) = line.strip_prefix("CPU:") {
            let nums: Vec<u64> = rest
                .split_whitespace()
                .filter_map(|s| s.parse::<u64>().ok())
                .collect();
            if nums.len() >= 4 {
                let idle = nums[3] + nums.get(4).copied().unwrap_or(0);
                let total: u64 = nums.iter().sum();
                if total > 0 {
                    let active = total.saturating_sub(idle);
                    #[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation)]
                    let pct = ((active as f64) / (total as f64) * 100.0) as f32;
                    stats.cpu_percent = Some((pct * 10.0).round() / 10.0);
                }
            }
        }
    }
    stats
}

fn parse_remote_grep_output(
    stdout: &str,
    root: &str,
    query: &str,
    max_matches: u32,
) -> ContentSearchResult {
    let prefix = if root == "/" {
        "/".to_string()
    } else {
        format!("{}/", root.trim_end_matches('/'))
    };
    let mut by_file: HashMap<String, Vec<ContentSearchMatch>> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    let mut total_matches = 0_u32;

    for line in stdout.lines() {
        let mut split = line.splitn(3, ':');
        let (Some(raw_file), Some(raw_ln), Some(line_text)) =
            (split.next(), split.next(), split.next())
        else {
            continue;
        };
        let Ok(line_number) = raw_ln.parse::<u32>() else {
            continue;
        };
        let rel_path = raw_file
            .strip_prefix(&prefix)
            .unwrap_or(raw_file)
            .trim_start_matches('/')
            .to_string();
        if !by_file.contains_key(&rel_path) {
            order.push(rel_path.clone());
        }
        let col = u32::try_from(
            line_text
                .to_lowercase()
                .find(&query.to_lowercase())
                .unwrap_or(0)
                + 1,
        )
        .unwrap_or(1);
        let match_len = u32::try_from(query.len().max(1)).unwrap_or(1);
        by_file
            .entry(rel_path)
            .or_default()
            .push(ContentSearchMatch {
                line_number,
                column: col,
                match_length: match_len,
                line_text: line_text.to_string(),
            });
        total_matches = total_matches.saturating_add(1);
    }

    let groups: Vec<ContentSearchFileGroup> = order
        .into_iter()
        .filter_map(|rel_path| {
            by_file
                .remove(&rel_path)
                .map(|matches| ContentSearchFileGroup { rel_path, matches })
        })
        .collect();
    let total_files = u32::try_from(groups.len()).unwrap_or(u32::MAX);
    ContentSearchResult {
        groups,
        total_matches,
        total_files,
        truncated: total_matches >= max_matches,
        skipped_large_files: 0,
    }
}

fn compute_content_sig(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        hash ^= u64::from(*b);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{}:{hash:016x}", bytes.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_remote_paths_and_blocks_traversal() -> Result<(), AppError> {
        assert_eq!(resolve_remote_path("/srv/app", "")?, "/srv/app");
        assert_eq!(
            resolve_remote_path("/srv/app/", "./src/main.rs")?,
            "/srv/app/src/main.rs"
        );
        assert_eq!(resolve_remote_path("/", "etc/hosts")?, "/etc/hosts");
        assert!(resolve_remote_path("/srv/app", "../../etc/passwd").is_err());
        assert!(resolve_remote_path("/srv/app", "/etc/passwd").is_err());
        assert!(resolve_remote_path("/srv/app", "bad\0file").is_err());
        Ok(())
    }

    #[test]
    fn parses_ls_output_and_host_stats() {
        let ls = ".env\nsrc/\nREADME.md\ndist/\n";
        let filtered = parse_ls_output(ls, "app", false);
        assert_eq!(filtered.len(), 3);
        assert!(filtered[0].is_dir);
        assert_eq!(filtered[0].name, "dist");
        assert_eq!(filtered[2].rel_path, "app/README.md");

        let with_hidden = parse_ls_output(ls, "", true);
        assert_eq!(with_hidden.len(), 4);
        assert!(with_hidden.iter().any(|n| n.name == ".env" && n.is_ignored));

        let stats_raw = "\
LOAD:0.42 0.35 0.28 1/312 19402
MEM:MemTotal:=16384000;MemAvailable:=8192000;
DISK:/dev/vda1 41287680 18432000 20755680 47% /
CPU:cpu  100 0 50 850 0 0 0 0 0 0
";
        let stats = parse_host_stats_output(stats_raw);
        assert_eq!(stats.load_avg.as_deref(), Some("0.42"));
        assert_eq!(stats.mem_total_mb, Some(16000));
        assert_eq!(stats.mem_used_mb, Some(8000));
        assert_eq!(stats.disk_used_percent, Some(47));
        assert_eq!(stats.cpu_percent, Some(15.0));
    }
}
