#![allow(clippy::implicit_hasher)]

use std::cmp::Ordering;
use std::collections::HashMap;
use std::fmt::Write as _;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use uuid::Uuid;

use crate::contracts::{DirEntryNode, FsEntryKind, SftpTransferResult, SshHostSource};
use crate::error::{AppError, ErrorCode};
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

pub fn sftp_batch_quote(raw: &str) -> Result<String, AppError> {
    if raw.chars().any(char::is_control) {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "SFTP path cannot contain control characters",
        ));
    }
    let escaped = raw.replace('\\', "\\\\").replace('"', "\\\"");
    Ok(format!("\"{escaped}\""))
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
    let has_secret = inv.extra_env.contains_key("AITER_ASKPASS_VALUE");
    let sftp_bin = resolve_ssh_binary("sftp", path_env);
    let mut cmd = Command::new(sftp_bin);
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
        "-o",
        &format!("ControlPath={}", control_socket.to_string_lossy()),
        "-o",
        "ControlMaster=auto",
        "-o",
        "ControlPersist=120",
    ]);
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
    let q = sftp_batch_quote(target_abs)?;
    let script = format!("ls -1ap {q}\n");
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

pub fn subsystem_fetch_bytes(
    ssh_service: &SshHostService,
    host_id: &str,
    control_socket: &Path,
    env_map: Option<&HashMap<String, String>>,
    target_abs: &str,
) -> Result<Vec<u8>, AppError> {
    let tmp = TempFileGuard::create_empty("aiter-sftp-get")?;
    let q_remote = sftp_batch_quote(target_abs)?;
    let q_local = sftp_batch_quote(&tmp.path().to_string_lossy())?;
    let script = format!("get {q_remote} {q_local}\n");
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
    let tmp = TempFileGuard::create_with_bytes("aiter-sftp-put", bytes)?;
    let remote_tmp = format!("{target_abs}.aiter-tmp-{}", Uuid::new_v4().simple());
    let q_local = sftp_batch_quote(&tmp.path().to_string_lossy())?;
    let q_remote_tmp = sftp_batch_quote(&remote_tmp)?;
    let q_target = sftp_batch_quote(target_abs)?;
    let script = format!("put {q_local} {q_remote_tmp}\nrename {q_remote_tmp} {q_target}\n");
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
            "put {q_local} {q_remote_tmp}\n-rm {q_target}\nrename {q_remote_tmp} {q_target}\n"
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
            let _ = writeln!(mkdir_lines, "-mkdir {}", sftp_batch_quote(&accum)?);
        }
    }
    match kind {
        FsEntryKind::Dir => {
            let script = format!("{mkdir_lines}mkdir {}\n", sftp_batch_quote(target_abs)?);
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
            let q_local = sftp_batch_quote(&tmp.path().to_string_lossy())?;
            let q_target = sftp_batch_quote(target_abs)?;
            let script = format!("{mkdir_lines}put {q_local} {q_target}\n");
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
        "rename {} {}\n",
        sftp_batch_quote(old_abs)?,
        sftp_batch_quote(new_abs)?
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
    let q = sftp_batch_quote(target_abs)?;
    if run_sftp_batch(
        ssh_service,
        host_id,
        control_socket,
        env_map,
        &format!("rm {q}\n"),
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
            let qc = sftp_batch_quote(&child_abs)?;
            let _ = run_sftp_batch(
                ssh_service,
                host_id,
                control_socket,
                env_map,
                &format!("rm {qc}\n"),
                Duration::from_secs(25),
            )?;
        }
    }
    let _ = run_sftp_batch(
        ssh_service,
        host_id,
        control_socket,
        env_map,
        &format!("rmdir {q}\n"),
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
        "put {} {}\n",
        sftp_batch_quote(local_path)?,
        sftp_batch_quote(target_remote)?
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
        "get {} {}\n",
        sftp_batch_quote(remote_abs)?,
        sftp_batch_quote(local_dest_path)?
    );
    let _ = run_sftp_batch(
        ssh_service,
        host_id,
        control_socket,
        env_map,
        &script,
        Duration::from_secs(120),
    )?;
    let bytes_transferred = fs::metadata(local_dest_path).map(|m| m.len()).unwrap_or(0);
    Ok(SftpTransferResult {
        local_path: local_dest_path.to_string(),
        remote_path: remote_abs.to_string(),
        bytes_transferred,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_openssh_sftp_ls_output_with_full_and_relative_entries() {
        let sample = "sftp> ls -1ap \"/srv/app\"\n/srv/app/.\n/srv/app/..\n/srv/app/.env\n/srv/app/conf/\n/srv/app/nginx.conf\n";
        let hidden_off = parse_sftp_ls_output(sample, "/srv/app", "", false);
        assert_eq!(hidden_off.len(), 2);
        assert_eq!(hidden_off[0].name, "conf");
        assert!(hidden_off[0].is_dir);
        assert_eq!(hidden_off[1].name, "nginx.conf");
        assert!(!hidden_off[1].is_dir);

        let hidden_on = parse_sftp_ls_output(sample, "/srv/app", "sub", true);
        assert_eq!(hidden_on.len(), 3);
        assert_eq!(hidden_on[1].rel_path, "sub/.env");
    }

    #[test]
    fn quotes_sftp_batch_paths_and_rejects_control_chars() {
        assert_eq!(
            sftp_batch_quote("/srv/my \"dir\"/a\\b").ok().as_deref(),
            Some("\"/srv/my \\\"dir\\\"/a\\\\b\"")
        );
        assert!(sftp_batch_quote("/srv/bad\npath").is_err());
    }
}
