#![allow(clippy::implicit_hasher)]
use std::cmp::Ordering;
use std::collections::HashMap;
use std::fmt::Write as _;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use uuid::Uuid;

use crate::contracts::{DirEntryNode, FsEntryKind, SftpTransferResult, SshHostSource};
use crate::error::{AppError, ErrorCode};
use crate::services::platform::{background_command, strip_windows_verbatim_prefix};
use crate::services::ssh_service::{
    expand_tilde_path, resolve_ssh_binary, SshHostService, SshInvocationMode,
};

struct TempFileGuard(PathBuf);

impl TempFileGuard {
    fn create_empty(prefix: &str) -> Result<Self, AppError> {
        Self::create_with_bytes(prefix, b"")
    }

    fn create_with_bytes(prefix: &str, bytes: &[u8]) -> Result<Self, AppError> {
        let path = std::env::temp_dir().join(format!("{prefix}-{}.tmp", Uuid::new_v4().simple()));
        let mut opts = OpenOptions::new();
        opts.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts
            .open(&path)
            .map_err(|err| AppError::new(ErrorCode::SftpError, err.to_string()))?;
        if !bytes.is_empty() {
            file.write_all(bytes)
                .and_then(|()| file.sync_all())
                .map_err(|err| AppError::new(ErrorCode::SftpError, err.to_string()))?;
        }
        Ok(Self(path))
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

pub fn sftp_batch_quote_literal(raw: &str) -> Result<String, AppError> {
    if raw.chars().any(char::is_control) {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "SFTP path cannot contain control characters",
        ));
    }
    let escaped = raw.replace('\\', "\\\\").replace('"', "\\\"");
    Ok(format!("\"{escaped}\""))
}

pub fn sftp_batch_quote_glob_safe(raw: &str) -> Result<String, AppError> {
    if raw.chars().any(char::is_control) {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "SFTP path cannot contain control characters",
        ));
    }
    let mut escaped = String::with_capacity(raw.len() + 8);
    for ch in raw.chars() {
        if matches!(ch, '\\' | '"' | '*' | '?' | '[' | ']') {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    Ok(format!("\"{escaped}\""))
}

pub fn sftp_batch_quote(raw: &str) -> Result<String, AppError> {
    sftp_batch_quote_glob_safe(raw)
}

pub(crate) fn normalize_sftp_local_path(raw: &str, is_windows: bool) -> String {
    let clean = strip_windows_verbatim_prefix(raw);
    let b = clean.as_bytes();
    let has_drive = b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':';
    if is_windows || has_drive || clean.starts_with("\\\\") {
        clean.replace('\\', "/")
    } else {
        clean
    }
}

pub fn sftp_batch_quote_local_path(raw: &str) -> Result<String, AppError> {
    let normalized = normalize_sftp_local_path(raw, cfg!(windows));
    sftp_batch_quote_glob_safe(&normalized)
}

fn extract_jump_arg(ssh_args: &[String]) -> Option<String> {
    ssh_args
        .windows(2)
        .find(|pair| pair[0] == "-J")
        .map(|pair| pair[1].clone())
}

pub fn run_sftp_batch(
    ssh_service: &SshHostService,
    host_id: &str,
    control_socket: &Path,
    env_map: Option<&HashMap<String, String>>,
    batch_script: &str,
    timeout: Duration,
) -> Result<Vec<u8>, AppError> {
    let path_env = env_map.and_then(|m| m.get("PATH").map(String::as_str));
    let inv = ssh_service.build_invocation(
        host_id,
        SshInvocationMode::NonInteractiveCmd,
        Some(control_socket),
        None,
        path_env,
    )?;
    let has_secret = inv.extra_env.contains_key("SSH_ASKPASS");
    let sftp_bin = resolve_ssh_binary("sftp", path_env);
    let mut cmd = background_command(sftp_bin);
    cmd.args([
        "-q",
        "-o",
        if has_secret {
            "BatchMode=no"
        } else {
            "BatchMode=yes"
        },
        "-o",
        "ServerAliveInterval=30",
        "-o",
        "ServerAliveCountMax=3",
        "-o",
        "ConnectTimeout=10",
    ]);
    #[cfg(unix)]
    cmd.args([
        "-o",
        &format!("ControlPath={}", control_socket.to_string_lossy()),
        "-o",
        "ControlMaster=auto",
        "-o",
        "ControlPersist=120",
    ]);
    #[cfg(not(unix))]
    let _ = control_socket;
    if inv.host.port != 22 {
        cmd.args(["-P", &inv.host.port.to_string()]);
    }
    if let Some(key) = &inv.host.private_key_path {
        cmd.args(["-i", &expand_tilde_path(key)]);
    }
    if let Some(jump) = extract_jump_arg(&inv.args) {
        cmd.args(["-J", &jump]);
    }
    let target = if inv.host.source == SshHostSource::SshConfig {
        inv.host.name.clone()
    } else if inv.host.username.trim().is_empty() {
        inv.host.host.clone()
    } else {
        format!("{}@{}", inv.host.username.trim(), inv.host.host)
    };
    cmd.args(["-b", "-", "--", &target])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    crate::services::env_probe::apply_env_map(&mut cmd, env_map);
    for (k, v) in &inv.extra_env {
        cmd.env(k, v);
    }

    let mut child = cmd.spawn().map_err(|err| {
        AppError::new(
            ErrorCode::SftpError,
            format!("Failed to start sftp subsystem client: {err}"),
        )
    })?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(batch_script.as_bytes());
    }
    let timed =
        crate::services::env_probe::wait_child_with_timeout(child, timeout, 2 * 1024 * 1024)
            .map_err(|err| AppError::new(ErrorCode::SftpError, err.to_string()))?;
    if timed.timed_out {
        return Err(AppError::new(
            ErrorCode::Timeout,
            "SFTP subsystem operation timed out",
        ));
    }
    if !timed.status.is_some_and(|s| s.success()) {
        let stderr = String::from_utf8_lossy(&timed.stderr).trim().to_string();
        return Err(AppError::new(
            ErrorCode::SftpError,
            if stderr.is_empty() {
                "SFTP subsystem operation failed".to_string()
            } else {
                stderr
            },
        ));
    }
    Ok(timed.stdout)
}

#[must_use]
pub fn parse_sftp_ls_output(
    stdout: &str,
    target_abs: &str,
    rel_dir: &str,
    show_ignored: bool,
) -> Vec<DirEntryNode> {
    let base_rel = rel_dir.trim_matches('/');
    let abs_prefix = if target_abs == "/" {
        "/".to_string()
    } else {
        format!("{}/", target_abs.trim_end_matches('/'))
    };
    let mut nodes = Vec::new();
    for raw in stdout.lines() {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.starts_with("sftp>") {
            continue;
        }
        let is_dir = trimmed.ends_with('/');
        let without_trailing = trimmed.trim_end_matches('/');
        let stripped = without_trailing
            .strip_prefix(&abs_prefix)
            .unwrap_or(without_trailing);
        let name = stripped.rsplit('/').next().unwrap_or(stripped);
        if name.is_empty() || name == "." || name == ".." || name == ".git" {
            continue;
        }
        let is_hidden = name.starts_with('.');
        if is_hidden && !show_ignored {
            continue;
        }
        let rel_path = if base_rel.is_empty() {
            name.to_string()
        } else {
            format!("{base_rel}/{name}")
        };
        nodes.push(DirEntryNode {
            name: name.to_string(),
            rel_path,
            is_dir,
            is_ignored: is_hidden,
        });
    }
    nodes.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => Ordering::Less,
        (false, true) => Ordering::Greater,
        _ => a
            .name
            .to_ascii_lowercase()
            .cmp(&b.name.to_ascii_lowercase()),
    });
    nodes
}

pub fn subsystem_read_dir(
    ssh_service: &SshHostService,
    host_id: &str,
    control_socket: &Path,
    env_map: Option<&HashMap<String, String>>,
    target_abs: &str,
    rel_dir: &str,
    show_ignored: bool,
) -> Result<Vec<DirEntryNode>, AppError> {
    let q = sftp_batch_quote_glob_safe(target_abs)?;
    let script = format!("ls -1ap -- {q}\n");
    let raw = run_sftp_batch(
        ssh_service,
        host_id,
        control_socket,
        env_map,
        &script,
        Duration::from_secs(25),
    )?;
    let stdout = String::from_utf8_lossy(&raw);
    Ok(parse_sftp_ls_output(
        &stdout,
        target_abs,
        rel_dir,
        show_ignored,
    ))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RemoteSftpStat {
    pub size: u64,
    pub mode: Option<u32>,
    pub is_dir: bool,
    pub is_symlink: bool,
}

#[must_use]
pub fn parse_sftp_ls_long_stat(stdout: &str) -> Option<RemoteSftpStat> {
    for raw in stdout.lines() {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.starts_with("sftp>") {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let perms = parts.next()?;
        let first_ch = perms.chars().next()?;
        if !matches!(first_ch, '-' | 'd' | 'l' | 'c' | 'b' | 'p' | 's') {
            continue;
        }
        let _links = parts.next()?;
        let _uid = parts.next()?;
        let _gid = parts.next()?;
        let size = parts.next()?.parse::<u64>().ok()?;
        let mode = parse_rwx_mode(perms);
        return Some(RemoteSftpStat {
            size,
            mode,
            is_dir: first_ch == 'd',
            is_symlink: first_ch == 'l',
        });
    }
    None
}

fn parse_rwx_mode(perms: &str) -> Option<u32> {
    let chars: Vec<char> = perms.chars().collect();
    if chars.len() < 10 {
        return None;
    }
    let mut mode = 0_u32;
    if chars[1] == 'r' {
        mode |= 0o400;
    }
    if chars[2] == 'w' {
        mode |= 0o200;
    }
    match chars[3] {
        'x' => mode |= 0o100,
        's' => mode |= 0o4100,
        'S' => mode |= 0o4000,
        _ => {}
    }
    if chars[4] == 'r' {
        mode |= 0o040;
    }
    if chars[5] == 'w' {
        mode |= 0o020;
    }
    match chars[6] {
        'x' => mode |= 0o010,
        's' => mode |= 0o2010,
        'S' => mode |= 0o2000,
        _ => {}
    }
    if chars[7] == 'r' {
        mode |= 0o004;
    }
    if chars[8] == 'w' {
        mode |= 0o002;
    }
    match chars[9] {
        'x' => mode |= 0o001,
        't' => mode |= 0o1001,
        'T' => mode |= 0o1000,
        _ => {}
    }
    Some(mode)
}

pub fn subsystem_stat_entry(
    ssh_service: &SshHostService,
    host_id: &str,
    control_socket: &Path,
    env_map: Option<&HashMap<String, String>>,
    target_abs: &str,
) -> Result<RemoteSftpStat, AppError> {
    let q = sftp_batch_quote_glob_safe(target_abs)?;
    let raw = run_sftp_batch(
        ssh_service,
        host_id,
        control_socket,
        env_map,
        &format!("ls -ln -- {q}\n"),
        Duration::from_secs(20),
    )?;
    parse_sftp_ls_long_stat(&String::from_utf8_lossy(&raw))
        .ok_or_else(|| AppError::new(ErrorCode::SftpError, "Unable to stat remote SFTP entry"))
}

pub fn subsystem_fetch_bytes_bounded(
    ssh_service: &SshHostService,
    host_id: &str,
    control_socket: &Path,
    env_map: Option<&HashMap<String, String>>,
    target_abs: &str,
    max_bytes: u64,
) -> Result<(u64, Vec<u8>), AppError> {
    let st = subsystem_stat_entry(ssh_service, host_id, control_socket, env_map, target_abs)?;
    if st.is_dir {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Cannot read a remote directory as a file",
        ));
    }
    if st.size > max_bytes {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            format!(
                "Remote file ({} bytes) exceeds SFTP subsystem limit ({max_bytes} bytes)",
                st.size
            ),
        ));
    }
    let bytes = subsystem_fetch_bytes(ssh_service, host_id, control_socket, env_map, target_abs)?;
    Ok((st.size, bytes))
}

pub fn subsystem_fetch_bytes(
    ssh_service: &SshHostService,
    host_id: &str,
    control_socket: &Path,
    env_map: Option<&HashMap<String, String>>,
    target_abs: &str,
) -> Result<Vec<u8>, AppError> {
    let tmp = TempFileGuard::create_empty("aiter-sftp-get")?;
    let q_remote = sftp_batch_quote_glob_safe(target_abs)?;
    let q_local = sftp_batch_quote_local_path(&tmp.path().to_string_lossy())?;
    let script = format!("get -- {q_remote} {q_local}\n");
    let _ = run_sftp_batch(
        ssh_service,
        host_id,
        control_socket,
        env_map,
        &script,
        Duration::from_secs(60),
    )?;
    fs::read(tmp.path()).map_err(|err| AppError::new(ErrorCode::SftpError, err.to_string()))
}

pub fn subsystem_put_bytes_atomic(
    ssh_service: &SshHostService,
    host_id: &str,
    control_socket: &Path,
    env_map: Option<&HashMap<String, String>>,
    target_abs: &str,
    bytes: &[u8],
) -> Result<(), AppError> {
    let existing =
        subsystem_stat_entry(ssh_service, host_id, control_socket, env_map, target_abs).ok();
    let tmp = TempFileGuard::create_with_bytes("aiter-sftp-put", bytes)?;
    let q_local_glob = sftp_batch_quote_local_path(&tmp.path().to_string_lossy())?;
    let q_target_glob = sftp_batch_quote_glob_safe(target_abs)?;
    if existing.is_some_and(|st| st.is_symlink) {
        let inplace = format!("put -- {q_local_glob} {q_target_glob}\n");
        let _ = run_sftp_batch(
            ssh_service,
            host_id,
            control_socket,
            env_map,
            &inplace,
            Duration::from_secs(120),
        )?;
        return Ok(());
    }
    let remote_tmp = format!("{target_abs}.aiter-tmp-{}", Uuid::new_v4().simple());
    let q_remote_tmp_glob = sftp_batch_quote_glob_safe(&remote_tmp)?;
    let q_remote_tmp_lit = sftp_batch_quote_literal(&remote_tmp)?;
    let q_target_lit = sftp_batch_quote_literal(target_abs)?;
    let chmod_line = existing
        .and_then(|st| st.mode)
        .map_or_else(String::new, |m| {
            format!("chmod {m:o} -- {q_remote_tmp_glob}\n")
        });
    let script = format!(
        "put -- {q_local_glob} {q_remote_tmp_glob}\n{chmod_line}rename -- {q_remote_tmp_lit} {q_target_lit}\n"
    );
    if run_sftp_batch(
        ssh_service,
        host_id,
        control_socket,
        env_map,
        &script,
        Duration::from_secs(120),
    )
    .is_err()
    {
        // Fallback for strict SFTP v3 servers without posix-rename overwrite extension
        let fallback = format!(
            "put -- {q_local_glob} {q_remote_tmp_glob}\n{chmod_line}-rm -- {q_target_glob}\nrename -- {q_remote_tmp_lit} {q_target_lit}\n"
        );
        let _ = run_sftp_batch(
            ssh_service,
            host_id,
            control_socket,
            env_map,
            &fallback,
            Duration::from_secs(120),
        )?;
    }
    Ok(())
}

pub fn subsystem_create_entry(
    ssh_service: &SshHostService,
    host_id: &str,
    control_socket: &Path,
    env_map: Option<&HashMap<String, String>>,
    target_abs: &str,
    kind: FsEntryKind,
) -> Result<(), AppError> {
    let mut mkdir_lines = String::new();
    let mut accum = String::new();
    for seg in target_abs.split('/').filter(|s| !s.is_empty()) {
        accum.push('/');
        accum.push_str(seg);
        if accum != target_abs {
            let _ = writeln!(
                mkdir_lines,
                "-mkdir -- {}",
                sftp_batch_quote_literal(&accum)?
            );
        }
    }
    match kind {
        FsEntryKind::Dir => {
            let script = format!(
                "{mkdir_lines}mkdir -- {}\n",
                sftp_batch_quote_literal(target_abs)?
            );
            let _ = run_sftp_batch(
                ssh_service,
                host_id,
                control_socket,
                env_map,
                &script,
                Duration::from_secs(25),
            )?;
        }
        FsEntryKind::File => {
            let tmp = TempFileGuard::create_empty("aiter-sftp-touch")?;
            let q_local = sftp_batch_quote_local_path(&tmp.path().to_string_lossy())?;
            let q_target = sftp_batch_quote_glob_safe(target_abs)?;
            let script = format!("{mkdir_lines}put -- {q_local} {q_target}\n");
            let _ = run_sftp_batch(
                ssh_service,
                host_id,
                control_socket,
                env_map,
                &script,
                Duration::from_secs(25),
            )?;
        }
    }
    Ok(())
}

pub fn subsystem_rename_entry(
    ssh_service: &SshHostService,
    host_id: &str,
    control_socket: &Path,
    env_map: Option<&HashMap<String, String>>,
    old_abs: &str,
    new_abs: &str,
) -> Result<(), AppError> {
    let script = format!(
        "rename -- {} {}\n",
        sftp_batch_quote_literal(old_abs)?,
        sftp_batch_quote_literal(new_abs)?
    );
    let _ = run_sftp_batch(
        ssh_service,
        host_id,
        control_socket,
        env_map,
        &script,
        Duration::from_secs(25),
    )?;
    Ok(())
}

pub fn subsystem_remove_entry(
    ssh_service: &SshHostService,
    host_id: &str,
    control_socket: &Path,
    env_map: Option<&HashMap<String, String>>,
    target_abs: &str,
    depth: u8,
) -> Result<(), AppError> {
    if depth > 8 {
        return Err(AppError::new(
            ErrorCode::SftpError,
            "Remote SFTP directory nesting too deep for recursive removal",
        ));
    }
    let q = sftp_batch_quote_glob_safe(target_abs)?;
    if run_sftp_batch(
        ssh_service,
        host_id,
        control_socket,
        env_map,
        &format!("rm -- {q}\n"),
        Duration::from_secs(25),
    )
    .is_ok()
    {
        return Ok(());
    }
    let children = subsystem_read_dir(
        ssh_service,
        host_id,
        control_socket,
        env_map,
        target_abs,
        "",
        true,
    )?;
    for child in children {
        let child_abs = format!("{}/{}", target_abs.trim_end_matches('/'), child.name);
        if child.is_dir {
            subsystem_remove_entry(
                ssh_service,
                host_id,
                control_socket,
                env_map,
                &child_abs,
                depth + 1,
            )?;
        } else {
            let qc = sftp_batch_quote_glob_safe(&child_abs)?;
            let _ = run_sftp_batch(
                ssh_service,
                host_id,
                control_socket,
                env_map,
                &format!("rm -- {qc}\n"),
                Duration::from_secs(25),
            )?;
        }
    }
    let _ = run_sftp_batch(
        ssh_service,
        host_id,
        control_socket,
        env_map,
        &format!("rmdir -- {q}\n"),
        Duration::from_secs(25),
    )?;
    Ok(())
}

pub fn subsystem_upload_file(
    ssh_service: &SshHostService,
    host_id: &str,
    control_socket: &Path,
    env_map: Option<&HashMap<String, String>>,
    local_path: &str,
    target_remote: &str,
    bytes_transferred: u64,
) -> Result<SftpTransferResult, AppError> {
    let script = format!(
        "put -- {} {}\n",
        sftp_batch_quote_local_path(local_path)?,
        sftp_batch_quote_glob_safe(target_remote)?
    );
    let _ = run_sftp_batch(
        ssh_service,
        host_id,
        control_socket,
        env_map,
        &script,
        Duration::from_secs(120),
    )?;
    Ok(SftpTransferResult {
        local_path: local_path.to_string(),
        remote_path: target_remote.to_string(),
        bytes_transferred,
    })
}

pub fn subsystem_download_file(
    ssh_service: &SshHostService,
    host_id: &str,
    control_socket: &Path,
    env_map: Option<&HashMap<String, String>>,
    remote_abs: &str,
    local_dest_path: &str,
) -> Result<SftpTransferResult, AppError> {
    let script = format!(
        "get -- {} {}\n",
        sftp_batch_quote_glob_safe(remote_abs)?,
        sftp_batch_quote_local_path(local_dest_path)?
    );
    let _ = run_sftp_batch(
        ssh_service,
        host_id,
        control_socket,
        env_map,
        &script,
        Duration::from_secs(120),
    )?;
    let bytes_transferred = fs::metadata(local_dest_path).map_or(0, |m| m.len());
    Ok(SftpTransferResult {
        local_path: local_dest_path.to_string(),
        remote_path: remote_abs.to_string(),
        bytes_transferred,
    })
}

const MAX_PASTE_UPLOAD_IMAGE_BYTES: u64 = 25 * 1024 * 1024;

pub fn build_remote_temp_image_path(local_path: &Path) -> Result<String, AppError> {
    let raw_name = local_path
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| AppError::new(ErrorCode::InvalidInput, "Invalid image file name"))?;
    let sanitized: String = raw_name
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-') {
                ch
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = sanitized.trim_start_matches('.');
    let final_name = if trimmed.is_empty() {
        "paste.png"
    } else {
        trimmed
    };
    Ok(format!("/tmp/aiter-paste-{final_name}"))
}

pub fn subsystem_upload_temp_image(
    ssh_service: &SshHostService,
    host_id: &str,
    control_socket: &Path,
    env_map: Option<&HashMap<String, String>>,
    local_path: &str,
) -> Result<String, AppError> {
    let local = crate::services::fs_service::validate_safe_export_path(local_path)?;
    let meta = fs::metadata(&local).map_err(|_| {
        AppError::new(
            ErrorCode::InvalidInput,
            "Selected image path does not exist",
        )
    })?;
    if !meta.is_file() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Selected image path is not a file",
        ));
    }
    if meta.len() > MAX_PASTE_UPLOAD_IMAGE_BYTES {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Pasted image exceeds 25 MiB remote upload limit",
        ));
    }
    let remote_path = build_remote_temp_image_path(&local)?;
    let clean_local = local.to_string_lossy().to_string();
    let _ = subsystem_upload_file(
        ssh_service,
        host_id,
        control_socket,
        env_map,
        &clean_local,
        &remote_path,
        meta.len(),
    )?;
    Ok(remote_path)
}

#[cfg(test)]
#[path = "sftp_subsystem_tests.rs"]
mod tests;
