use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::contracts::{
    SshAuthMethod, SshConfigHostPatchRequest, SshDiscoveredHost, SshHostConfig, SshHostSaveRequest,
    SshHostSource, SshHostTestResult,
};
use crate::error::{AppError, ErrorCode};
use crate::services::config_io::{read_json_or_default, write_json_atomic};
use crate::services::env_probe::find_executable_in_path;
use crate::services::platform::background_command;
use crate::services::platform::resolve_home_dir;
use crate::services::platform::secret_store::SecretStore;
use crate::services::ssh_askpass::{ensure_askpass_helper, AskpassVault};
use crate::services::ssh_discovery::{
    apply_prefs_and_roles, discover_project_ssh_hosts, expand_include_files, filter_hosts_by_scope,
    normalize_project_roots, parse_ssh_config_rich, split_ssh_config_kv, ParsedSshConfigMeta,
    SshConfigHostPrefs,
};

const SSH_HOSTS_FILE: &str = "ssh_hosts.json";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SshHostsFile {
    #[serde(default)]
    hosts: Vec<SshHostConfig>,
    #[serde(default)]
    config_prefs: HashMap<String, SshConfigHostPrefs>,
}

#[derive(Debug, Clone)]
pub struct SshResolvedInvocation {
    pub binary_path: String,
    pub args: Vec<String>,
    pub extra_env: HashMap<String, String>,
    pub host: SshHostConfig,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SshInvocationMode {
    InteractivePty,
    NonInteractiveCmd,
    ControlMasterProbe,
}

pub struct SshHostService {
    data_dir: PathBuf,
    secret_store: Arc<dyn SecretStore>,
    file_lock: Mutex<()>,
    askpass_vault: AskpassVault,
}

impl SshHostService {
    #[must_use]
    pub fn new(data_dir: PathBuf, secret_store: Arc<dyn SecretStore>) -> Self {
        Self {
            data_dir,
            secret_store,
            file_lock: Mutex::new(()),
            askpass_vault: AskpassVault::new(),
        }
    }

    fn hosts_file_path(&self) -> PathBuf {
        self.data_dir.join(SSH_HOSTS_FILE)
    }

    fn read_hosts_file(&self) -> Result<SshHostsFile, AppError> {
        read_json_or_default(&self.hosts_file_path())
    }

    fn write_hosts_file(&self, payload: &SshHostsFile) -> Result<(), AppError> {
        let path = self.hosts_file_path();
        write_json_atomic(&path, payload)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }

    pub fn list_hosts(&self) -> Result<Vec<SshHostConfig>, AppError> {
        let payload = self.read_hosts_file()?;
        let (ssh_config_hosts, meta_map) = read_user_ssh_config_rich();
        let merged = merge_hosts(payload.hosts, ssh_config_hosts);
        Ok(apply_prefs_and_roles(
            merged,
            &payload.config_prefs,
            &meta_map,
        ))
    }

    pub fn list_hosts_scoped(
        &self,
        project_root: Option<&str>,
    ) -> Result<Vec<SshHostConfig>, AppError> {
        Ok(filter_hosts_by_scope(self.list_hosts()?, project_root))
    }

    pub fn discover_project_hosts(
        &self,
        project_root: &str,
    ) -> Result<Vec<SshDiscoveredHost>, AppError> {
        let all = self.list_hosts()?;
        discover_project_ssh_hosts(project_root, &all)
    }

    pub fn find_host(&self, id_or_name: &str) -> Result<SshHostConfig, AppError> {
        let needle = id_or_name.trim();
        let hosts = self.list_hosts()?;
        hosts
            .iter()
            .find(|h| h.id == needle || h.name == needle)
            .cloned()
            .ok_or_else(|| {
                AppError::with_param(ErrorCode::SshError, "SSH host not found", "hostId", needle)
            })
    }

    pub fn save_host(&self, req: SshHostSaveRequest) -> Result<SshHostConfig, AppError> {
        let guard = self
            .file_lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::SshError, "SSH host lock poisoned"))?;
        let mut entry = normalize_host_input(req.host)?;
        let mut payload = self.read_hosts_file()?;
        let existing_idx = payload.hosts.iter().position(|item| item.id == entry.id);
        let existing_ref = existing_idx.and_then(|idx| payload.hosts[idx].secret_ref_id.clone());

        if req.clear_secret {
            if let Some(ref_id) = existing_ref.or_else(|| entry.secret_ref_id.clone()) {
                let _ = self.secret_store.delete_secret(&ref_id);
            }
            entry.secret_ref_id = None;
        } else if let Some(secret) = req.secret_value.as_deref().filter(|s| !s.is_empty()) {
            let ref_id = existing_ref
                .or_else(|| entry.secret_ref_id.clone())
                .unwrap_or_else(|| format!("ssh-{}", Uuid::new_v4()));
            self.secret_store.set_secret(&ref_id, secret)?;
            entry.secret_ref_id = Some(ref_id);
        } else if entry.secret_ref_id.is_none() {
            entry.secret_ref_id = existing_ref;
        }

        if let Some(idx) = existing_idx {
            payload.hosts[idx] = entry.clone();
        } else {
            payload.hosts.push(entry.clone());
        }
        self.write_hosts_file(&payload)?;
        drop(guard);
        self.find_host(&entry.id).or(Ok(entry))
    }

    pub fn patch_host_prefs(
        &self,
        req: &SshConfigHostPatchRequest,
    ) -> Result<SshHostConfig, AppError> {
        let host_id = req.host_id.trim().to_string();
        if host_id.is_empty() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "SSH hostId cannot be empty",
            ));
        }
        let clean_dir = req
            .default_remote_dir
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        if let Some(ref dir) = clean_dir {
            validate_ssh_path("defaultRemoteDir", dir)?;
        }
        let clean_roots = normalize_project_roots(&req.pinned_project_roots);

        let guard = self
            .file_lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::SshError, "SSH host lock poisoned"))?;
        let mut payload = self.read_hosts_file()?;
        if let Some(saved) = payload.hosts.iter_mut().find(|h| h.id == host_id) {
            saved.env_tag = req.env_tag;
            saved.role_override = req.role_override;
            saved.default_remote_dir = clean_dir;
            saved.pinned_project_roots = clean_roots;
            saved.workbench_visible = req.workbench_visible;
        } else {
            let existing = payload.config_prefs.remove(&host_id).unwrap_or_default();
            payload.config_prefs.insert(
                host_id.clone(),
                SshConfigHostPrefs {
                    env_tag: req.env_tag,
                    role_override: req.role_override,
                    default_remote_dir: clean_dir,
                    pinned_project_roots: clean_roots,
                    workbench_visible: req.workbench_visible,
                    last_connected_at_ms: existing.last_connected_at_ms,
                    detected_banner: existing.detected_banner,
                },
            );
        }
        self.write_hosts_file(&payload)?;
        drop(guard);
        self.find_host(&host_id)
    }

    pub fn touch_host_connected(&self, host_id: &str) {
        let now_ms = u64::try_from(chrono::Utc::now().timestamp_millis()).unwrap_or(0);
        if now_ms == 0 {
            return;
        }
        let Ok(_guard) = self.file_lock.lock() else {
            return;
        };
        let Ok(mut payload) = self.read_hosts_file() else {
            return;
        };
        if let Some(saved) = payload.hosts.iter_mut().find(|h| h.id == host_id) {
            saved.last_connected_at_ms = Some(now_ms);
        } else {
            payload
                .config_prefs
                .entry(host_id.to_string())
                .or_default()
                .last_connected_at_ms = Some(now_ms);
        }
        let _ = self.write_hosts_file(&payload);
    }

    pub fn delete_host(&self, host_id: &str) -> Result<(), AppError> {
        if host_id.starts_with("ssh-config:") {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Entries from ~/.ssh/config are read-only",
            ));
        }
        let _guard = self
            .file_lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::SshError, "SSH host lock poisoned"))?;
        let mut payload = self.read_hosts_file()?;
        let Some(pos) = payload.hosts.iter().position(|item| item.id == host_id) else {
            return Err(AppError::with_param(
                ErrorCode::SshError,
                "SSH host not found",
                "hostId",
                host_id,
            ));
        };
        let removed = payload.hosts.remove(pos);
        payload.config_prefs.remove(host_id);
        if let Some(ref_id) = removed.secret_ref_id {
            let _ = self.secret_store.delete_secret(&ref_id);
        }
        self.write_hosts_file(&payload)
    }

    pub fn build_invocation(
        &self,
        host_id: &str,
        mode: SshInvocationMode,
        control_path: Option<&Path>,
        ssh_bin_override: Option<&str>,
        path_env: Option<&str>,
    ) -> Result<SshResolvedInvocation, AppError> {
        let all_hosts = self.list_hosts()?;
        let host = all_hosts
            .iter()
            .find(|h| h.id == host_id || h.name == host_id)
            .cloned()
            .ok_or_else(|| {
                AppError::with_param(ErrorCode::SshError, "SSH host not found", "hostId", host_id)
            })?;

        validate_ssh_host_runtime(&host)?;
        let binary_path =
            ssh_bin_override.map_or_else(|| resolve_ssh_binary("ssh", path_env), str::to_string);

        let mut extra_env = HashMap::new();
        let secret_val = match (&host.secret_ref_id, host.auth_method) {
            (Some(ref_id), SshAuthMethod::Password | SshAuthMethod::PrivateKey) => {
                self.secret_store.get_secret(ref_id)?
            }
            (Some(ref_id), SshAuthMethod::Agent) => self.secret_store.get_secret(ref_id)?,
            _ => None,
        };
        let has_secret = secret_val.as_ref().is_some_and(|s| !s.is_empty());
        if let Some(secret) = secret_val.filter(|s| !s.is_empty()) {
            let (askpass, askpass_bin) = ensure_askpass_helper()?;
            let (endpoint, token) = self.askpass_vault.issue_token(secret)?;
            extra_env.insert(
                "SSH_ASKPASS".to_string(),
                askpass.to_string_lossy().to_string(),
            );
            extra_env.insert("SSH_ASKPASS_REQUIRE".to_string(), "force".to_string());
            extra_env.insert("DISPLAY".to_string(), "aiter:0".to_string());
            extra_env.insert("AITER_ASKPASS_ENDPOINT".to_string(), endpoint);
            extra_env.insert("AITER_ASKPASS_TOKEN".to_string(), token);
            if let Some(bin) = askpass_bin {
                extra_env.insert("AITER_ASKPASS_BIN".to_string(), bin);
            }
        }
        if let Some(host_env) = &host.env {
            for (k, v) in host_env {
                if !is_blocked_ssh_env_key(k) {
                    extra_env.insert(k.clone(), v.clone());
                }
            }
        }

        let jump_spec = if host.source == SshHostSource::SshConfig {
            None
        } else if let Some(jump_id) = &host.jump_host_id {
            let spec = resolve_jump_spec(&all_hosts, jump_id)?;
            validate_ssh_token("jumpSpec", &spec)?;
            Some(spec)
        } else {
            None
        };

        let args = build_ssh_args(&host, mode, control_path, jump_spec.as_deref(), has_secret);

        Ok(SshResolvedInvocation {
            binary_path,
            args,
            extra_env,
            host,
        })
    }

    pub fn build_terminal_command_args(
        &self,
        host_id: &str,
        remote_dir_override: Option<&str>,
        path_env: Option<&str>,
    ) -> Result<SshResolvedInvocation, AppError> {
        let mut inv = self.build_invocation(
            host_id,
            SshInvocationMode::InteractivePty,
            None,
            None,
            path_env,
        )?;
        let target_dir = remote_dir_override
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                inv.host
                    .default_remote_dir
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            });
        if let Some(dir) = target_dir {
            let insert_at = inv
                .args
                .iter()
                .rposition(|a| a == "--")
                .unwrap_or(inv.args.len());
            inv.args.insert(insert_at, "-t".to_string());
            let quoted = sh_single_quote(dir);
            inv.args.push(format!(
                "cd {quoted} 2>/dev/null || true; exec ${{SHELL:-/bin/sh}} -l"
            ));
        }
        Ok(inv)
    }

    pub fn test_host(
        &self,
        host_id: &str,
        path_env: Option<&str>,
    ) -> Result<SshHostTestResult, AppError> {
        let env_map = path_env.map(|p| HashMap::from([("PATH".to_string(), p.to_string())]));
        self.test_host_with_env(host_id, env_map.as_ref())
    }

    pub fn test_host_with_env<S: std::hash::BuildHasher>(
        &self,
        host_id: &str,
        env_map: Option<&HashMap<String, String, S>>,
    ) -> Result<SshHostTestResult, AppError> {
        let path_env = env_map.and_then(|m| m.get("PATH").map(String::as_str));
        let inv = self.build_invocation(
            host_id,
            SshInvocationMode::NonInteractiveCmd,
            None,
            None,
            path_env,
        )?;
        let start = Instant::now();
        let mut cmd = background_command(&inv.binary_path);
        cmd.args(&inv.args)
            .arg("printf '__AITER_SSH_OK__:%s' \"$(uname -srm 2>/dev/null || echo remote)\"")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        crate::services::env_probe::apply_env_map(&mut cmd, env_map);
        for (k, v) in &inv.extra_env {
            cmd.env(k, v);
        }
        let child = cmd.spawn().map_err(|err| {
            AppError::new(
                ErrorCode::SshError,
                format!("Failed to start ssh process: {err}"),
            )
        })?;
        let timed = crate::services::env_probe::wait_child_with_timeout(
            child,
            Duration::from_secs(12),
            256 * 1024,
        )
        .map_err(|err| AppError::new(ErrorCode::SshError, err.to_string()))?;
        let latency_ms = u64::try_from(start.elapsed().as_millis()).unwrap_or(12_000);
        if timed.timed_out {
            return Ok(SshHostTestResult {
                ok: false,
                latency_ms,
                message: "SSH connection timed out after 12s".to_string(),
                server_banner: None,
            });
        }
        let stdout = String::from_utf8_lossy(&timed.stdout).trim().to_string();
        let stderr = String::from_utf8_lossy(&timed.stderr).trim().to_string();
        let exit_ok = timed.status.is_some_and(|s| s.success());
        let exit_code = timed.status.and_then(|s| s.code());
        let (ok, message, server_banner) =
            classify_ssh_probe_output(exit_ok, exit_code, &stdout, &stderr);
        if matches!(server_banner.as_deref(), Some("Git SSH" | "SFTP Only")) {
            if let Ok(_guard) = self.file_lock.lock() {
                if let Ok(mut payload) = self.read_hosts_file() {
                    payload
                        .config_prefs
                        .entry(inv.host.id.clone())
                        .or_default()
                        .detected_banner
                        .clone_from(&server_banner);
                    let _ = self.write_hosts_file(&payload);
                }
            }
        }
        Ok(SshHostTestResult {
            ok,
            latency_ms,
            message,
            server_banner,
        })
    }
}

fn classify_ssh_probe_output(
    exit_ok: bool,
    exit_code: Option<i32>,
    stdout: &str,
    stderr: &str,
) -> (bool, String, Option<String>) {
    if let Some(raw_banner) = stdout.split("__AITER_SSH_OK__:").nth(1) {
        let banner = Some(raw_banner.trim())
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        return (
            true,
            banner.clone().unwrap_or_else(|| "Connected".to_string()),
            banner,
        );
    }
    if exit_ok {
        return (true, "Connected".to_string(), None);
    }

    let combined_lower = format!("{stdout}\n{stderr}").to_ascii_lowercase();
    let is_auth_rejected = combined_lower.contains("permission denied")
        || combined_lower.contains("authentication failed")
        || combined_lower.contains("publickey,password");
    if !is_auth_rejected
        && (combined_lower.contains("allows sftp connections only")
            || combined_lower.contains("service allows sftp only"))
    {
        return (true, "SFTP Only".to_string(), Some("SFTP Only".to_string()));
    }
    let is_git_shell_authenticated = !is_auth_rejected
        && (combined_lower.contains("successfully authenticated")
            || combined_lower.contains("welcome to gitlab")
            || combined_lower.contains("welcome to gitee")
            || combined_lower.contains("you appear to be using ssh to clone")
            || combined_lower.contains("interactive git shell is not enabled")
            || combined_lower.contains("does not provide shell access")
            || combined_lower.contains("git-shell")
            || combined_lower.contains("disallowed command"));
    if is_git_shell_authenticated {
        return (true, "Git SSH".to_string(), Some("Git SSH".to_string()));
    }

    (
        false,
        sanitize_ssh_error_message(stderr, stdout, exit_code),
        None,
    )
}

fn sanitize_ssh_error_message(stderr: &str, stdout: &str, exit_code: Option<i32>) -> String {
    let source = if stderr.trim().is_empty() {
        stdout
    } else {
        stderr
    };
    let meaningful_line = source
        .lines()
        .map(str::trim)
        .filter(|line| {
            !line.is_empty()
                && !line.starts_with("Warning: Permanently added")
                && !line.starts_with("** WARNING:")
        })
        .find(|line| !line.contains("__AITER_SSH_OK__"))
        .or_else(|| {
            source
                .lines()
                .map(str::trim)
                .find(|line| !line.is_empty() && !line.starts_with("Warning: Permanently added"))
        });

    let Some(raw_line) = meaningful_line else {
        return format!("SSH exited with code {}", exit_code.unwrap_or(-1));
    };

    let cleaned = if raw_line.contains("__AITER_SSH_OK__") {
        "Remote host rejected shell probe command".to_string()
    } else {
        raw_line.split_whitespace().collect::<Vec<_>>().join(" ")
    };

    if cleaned.chars().count() > 140 {
        let truncated: String = cleaned.chars().take(139).collect();
        format!("{truncated}…")
    } else {
        cleaned
    }
}

pub fn resolve_ssh_binary(bin: &str, path_env: Option<&str>) -> String {
    if let Some(p) = path_env.and_then(|env| find_executable_in_path(bin, env)) {
        return p.to_string_lossy().to_string();
    }
    let fallback = format!("/usr/bin/{bin}");
    if Path::new(&fallback).is_file() {
        fallback
    } else {
        bin.to_string()
    }
}

pub fn sh_single_quote(raw: &str) -> String {
    format!("'{}'", raw.replace('\'', "'\\''"))
}

pub fn expand_tilde_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("~/") {
        let home = resolve_home_dir();
        return Path::new(&home).join(rest).to_string_lossy().to_string();
    }
    trimmed.to_string()
}

pub(crate) fn validate_ssh_token(field: &str, value: &str) -> Result<(), AppError> {
    if value.starts_with('-') || value.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(AppError::with_param(
            ErrorCode::InvalidInput,
            format!("Invalid SSH {field}: disallowed leading '-' or control/whitespace characters"),
            field,
            value,
        ));
    }
    Ok(())
}

fn validate_ssh_path(field: &str, value: &str) -> Result<(), AppError> {
    if value.starts_with('-') || value.chars().any(char::is_control) {
        return Err(AppError::with_param(
            ErrorCode::InvalidInput,
            format!("Invalid SSH {field}: disallowed leading '-' or control characters"),
            field,
            value,
        ));
    }
    Ok(())
}

fn is_blocked_ssh_env_key(key: &str) -> bool {
    let upper = key.trim().to_ascii_uppercase();
    upper.starts_with("SSH_ASKPASS")
        || upper.starts_with("AITER_")
        || upper.starts_with("LD_")
        || upper.starts_with("DYLD_")
        || matches!(
            upper.as_str(),
            "PATH" | "IFS" | "DISPLAY" | "SSH_AUTH_SOCK" | "BASH_ENV" | "ENV" | "ZDOTDIR" | "SHELL"
        )
}

pub(crate) fn validate_ssh_host_runtime(host: &SshHostConfig) -> Result<(), AppError> {
    if host.source == SshHostSource::SshConfig {
        validate_ssh_token("name", &host.name)?;
    } else {
        validate_ssh_path("name", &host.name)?;
    }
    validate_ssh_token("host", &host.host)?;
    if host.host.contains('@') {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "SSH host address cannot contain '@'",
        ));
    }
    if !host.username.is_empty() {
        validate_ssh_token("username", &host.username)?;
        if host.username.contains('@') {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "SSH username cannot contain '@'",
            ));
        }
    }
    if let Some(key) = &host.private_key_path {
        validate_ssh_path("privateKeyPath", key)?;
    }
    Ok(())
}

fn normalize_host_input(mut host: SshHostConfig) -> Result<SshHostConfig, AppError> {
    host.name = host.name.trim().to_string();
    host.host = host.host.trim().to_string();
    host.username = host.username.trim().to_string();
    if host.name.is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "SSH host name cannot be empty",
        ));
    }
    if host.host.is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "SSH host address cannot be empty",
        ));
    }
    if host.port == 0 {
        host.port = 22;
    }
    if host.id.trim().is_empty() || host.id.starts_with("ssh-config:") {
        host.id = Uuid::new_v4().to_string();
    }
    host.source = SshHostSource::Aiter;
    host.pinned_project_roots = normalize_project_roots(&host.pinned_project_roots);
    host.group = host
        .group
        .map(|g| g.trim().to_string())
        .filter(|g| !g.is_empty());
    host.private_key_path = host
        .private_key_path
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty());
    host.default_remote_dir = host
        .default_remote_dir
        .map(|d| d.trim().to_string())
        .filter(|d| !d.is_empty());
    host.jump_host_id = host
        .jump_host_id
        .filter(|j| !j.trim().is_empty() && j != &host.id);
    validate_ssh_host_runtime(&host)?;
    Ok(host)
}

fn format_ssh_destination(host: &SshHostConfig) -> String {
    if host.username.trim().is_empty() {
        host.host.clone()
    } else {
        format!("{}@{}", host.username.trim(), host.host)
    }
}

fn resolve_jump_spec(all_hosts: &[SshHostConfig], jump_id: &str) -> Result<String, AppError> {
    let mut visited = HashSet::new();
    let mut chain = Vec::new();
    let mut current_id = Some(jump_id.to_string());
    while let Some(id) = current_id.take() {
        if !visited.insert(id.clone()) {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "SSH jump host configuration contains a cycle",
            ));
        }
        let Some(node) = all_hosts.iter().find(|h| h.id == id || h.name == id) else {
            if !id.starts_with("ssh-config:") && (id.contains('@') || id.contains(':')) {
                validate_ssh_token("jumpSpec", &id)?;
                chain.push(id);
                break;
            }
            return Err(AppError::with_param(
                ErrorCode::SshError,
                "Jump host not found",
                "jumpHostId",
                &id,
            ));
        };
        let target = if node.source == SshHostSource::SshConfig {
            node.name.clone()
        } else {
            let dest = format_ssh_destination(node);
            if node.port == 22 {
                dest
            } else {
                format!("{dest}:{}", node.port)
            }
        };
        chain.push(target);
        current_id.clone_from(&node.jump_host_id);
    }
    chain.reverse();
    Ok(chain.join(","))
}

pub fn build_ssh_args(
    host: &SshHostConfig,
    mode: SshInvocationMode,
    control_path: Option<&Path>,
    jump_spec: Option<&str>,
    has_secret: bool,
) -> Vec<String> {
    let mut args = vec![
        "-o".to_string(),
        "ServerAliveInterval=30".to_string(),
        "-o".to_string(),
        "ServerAliveCountMax=3".to_string(),
        "-o".to_string(),
        "ConnectTimeout=10".to_string(),
    ];
    if mode != SshInvocationMode::InteractivePty {
        args.push("-o".to_string());
        args.push(if has_secret {
            "BatchMode=no".to_string()
        } else {
            "BatchMode=yes".to_string()
        });
    }
    #[cfg(unix)]
    if let Some(sock) = control_path {
        args.push("-o".to_string());
        args.push("ControlMaster=auto".to_string());
        args.push("-o".to_string());
        args.push("ControlPersist=120".to_string());
        args.push("-o".to_string());
        args.push(format!("ControlPath={}", sock.to_string_lossy()));
    }
    #[cfg(not(unix))]
    let _ = control_path;
    if host.port != 22 {
        args.push("-p".to_string());
        args.push(host.port.to_string());
    }
    if let Some(key) = &host.private_key_path {
        args.push("-i".to_string());
        args.push(expand_tilde_path(key));
    }
    if let Some(jump) = jump_spec {
        args.push("-J".to_string());
        args.push(jump.to_string());
    }
    if mode == SshInvocationMode::ControlMasterProbe {
        args.push("-N".to_string());
    }
    if host.source == SshHostSource::SshConfig {
        args.push("--".to_string());
        args.push(host.name.clone());
    } else {
        args.push("--".to_string());
        args.push(format_ssh_destination(host));
    }
    args
}

pub fn merge_hosts(
    saved: Vec<SshHostConfig>,
    ssh_config_hosts: Vec<SshHostConfig>,
) -> Vec<SshHostConfig> {
    let mut existing_ids: HashSet<String> = saved.iter().map(|h| h.id.clone()).collect();
    let existing_names: HashSet<String> =
        saved.iter().map(|h| h.name.to_ascii_lowercase()).collect();
    let mut merged = saved;
    for host in ssh_config_hosts {
        if !existing_ids.contains(&host.id)
            && !existing_names.contains(&host.name.to_ascii_lowercase())
        {
            existing_ids.insert(host.id.clone());
            merged.push(host);
        }
    }
    merged
}

pub fn read_user_ssh_config() -> Vec<SshHostConfig> {
    read_user_ssh_config_rich().0
}

pub fn read_user_ssh_config_rich() -> (Vec<SshHostConfig>, HashMap<String, ParsedSshConfigMeta>) {
    let home = resolve_home_dir();
    let ssh_dir = Path::new(&home).join(".ssh");
    let config_path = ssh_dir.join("config");
    let Ok(raw) = fs::read_to_string(&config_path) else {
        return (Vec::new(), HashMap::new());
    };
    parse_ssh_config_with_includes(&raw, &ssh_dir, 0)
}

fn parse_ssh_config_with_includes(
    raw: &str,
    ssh_dir: &Path,
    depth: u8,
) -> (Vec<SshHostConfig>, HashMap<String, ParsedSshConfigMeta>) {
    if depth >= 2 {
        return parse_ssh_config_rich(raw);
    }
    let mut merged_hosts: Vec<SshHostConfig> = Vec::new();
    let mut merged_meta: HashMap<String, ParsedSshConfigMeta> = HashMap::new();
    let mut seen_ids: HashSet<String> = HashSet::new();
    let mut chunk = String::new();

    let flush_chunk = |buf: &mut String,
                       out_hosts: &mut Vec<SshHostConfig>,
                       out_meta: &mut HashMap<String, ParsedSshConfigMeta>,
                       seen: &mut HashSet<String>| {
        if buf.trim().is_empty() {
            buf.clear();
            return;
        }
        let (h_list, m_map) = parse_ssh_config_rich(buf);
        buf.clear();
        for h in h_list {
            if seen.insert(h.id.clone()) {
                if let Some(m) = m_map.get(&h.id) {
                    out_meta.insert(h.id.clone(), m.clone());
                }
                out_hosts.push(h);
            }
        }
    };

    for line in raw.lines() {
        let trimmed = line.split('#').next().unwrap_or("").trim();
        if let Some((key, val)) = split_ssh_config_kv(trimmed) {
            if key.eq_ignore_ascii_case("Include") {
                flush_chunk(
                    &mut chunk,
                    &mut merged_hosts,
                    &mut merged_meta,
                    &mut seen_ids,
                );
                for pattern in val.split_whitespace() {
                    for inc_path in expand_include_files(pattern, ssh_dir) {
                        if let Ok(inc_raw) = fs::read_to_string(&inc_path) {
                            let (inc_hosts, inc_meta) =
                                parse_ssh_config_with_includes(&inc_raw, ssh_dir, depth + 1);
                            for h in inc_hosts {
                                if seen_ids.insert(h.id.clone()) {
                                    if let Some(m) = inc_meta.get(&h.id) {
                                        merged_meta.insert(h.id.clone(), m.clone());
                                    }
                                    merged_hosts.push(h);
                                }
                            }
                        }
                    }
                }
                continue;
            }
        }
        chunk.push_str(line);
        chunk.push('\n');
    }
    flush_chunk(
        &mut chunk,
        &mut merged_hosts,
        &mut merged_meta,
        &mut seen_ids,
    );
    (merged_hosts, merged_meta)
}

#[must_use]
pub fn parse_ssh_config_str(raw: &str) -> Vec<SshHostConfig> {
    parse_ssh_config_rich(raw).0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contracts::SshHostRole;
    use crate::services::platform::secret_store::InMemorySecretStore;

    #[test]
    fn parses_ssh_config_skips_wildcards_and_reads_fields() {
        let sample = r#"
# global comment
Host *
  ServerAliveInterval 30

Host prod-api prod-alias
  HostName 10.20.30.40
  User deploy
  Port=2222
  IdentityFile "~/.ssh/id_ed25519"
  ProxyJump bastion

Host bastion
  HostName jump.internal
  User ops
"#;
        let parsed = parse_ssh_config_str(sample);
        assert_eq!(parsed.len(), 3);
        assert_eq!(parsed[0].id, "ssh-config:prod-api");
        assert_eq!(parsed[0].host, "10.20.30.40");
        assert_eq!(parsed[0].username, "deploy");
        assert_eq!(parsed[0].port, 2222);
        assert_eq!(
            parsed[0].private_key_path.as_deref(),
            Some("~/.ssh/id_ed25519")
        );
        assert_eq!(
            parsed[0].jump_host_id.as_deref(),
            Some("ssh-config:bastion")
        );
        assert_eq!(parsed[0].auth_method, SshAuthMethod::PrivateKey);
        assert_eq!(parsed[2].auth_method, SshAuthMethod::Agent);
    }

    #[test]
    fn crud_stores_zero_plaintext_secrets_and_cleans_up_secret_store() -> Result<(), AppError> {
        let dir = std::env::temp_dir().join(format!("aiter_ssh_svc_{}", Uuid::new_v4()));
        let secrets = Arc::new(InMemorySecretStore::default());
        let svc = SshHostService::new(dir.clone(), secrets.clone());

        let saved = svc.save_host(SshHostSaveRequest {
            host: SshHostConfig {
                id: String::new(),
                name: "Staging Box".to_string(),
                group: Some("Backend".to_string()),
                host: "staging.example.com".to_string(),
                port: 2222,
                username: "ubuntu".to_string(),
                auth_method: SshAuthMethod::Password,
                private_key_path: None,
                secret_ref_id: None,
                jump_host_id: None,
                default_remote_dir: Some("/srv/app".to_string()),
                env_tag: Some(crate::contracts::SshEnvTag::Staging),
                env: None,
                source: SshHostSource::Aiter,
                role: SshHostRole::Server,
                role_override: None,
                pinned_project_roots: Vec::new(),
                workbench_visible: true,
                last_connected_at_ms: None,
            },
            secret_value: Some("top-secret-password".to_string()),
            clear_secret: false,
        })?;

        let ref_id = saved.secret_ref_id.clone().unwrap_or_default();
        assert_ne!(ref_id, "");
        assert_eq!(
            secrets.get_secret(&ref_id)?.as_deref(),
            Some("top-secret-password")
        );

        let disk_raw = fs::read_to_string(dir.join(SSH_HOSTS_FILE))
            .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
        assert!(!disk_raw.contains("top-secret-password"));
        assert!(disk_raw.contains(&ref_id));

        let inv = svc.build_terminal_command_args(&saved.id, None, None)?;
        assert!(!inv.extra_env.contains_key("AITER_ASKPASS_VALUE"));
        let ep = inv
            .extra_env
            .get("AITER_ASKPASS_ENDPOINT")
            .cloned()
            .unwrap_or_default();
        let tok = inv
            .extra_env
            .get("AITER_ASKPASS_TOKEN")
            .cloned()
            .unwrap_or_default();
        assert!(!tok.is_empty() && !tok.contains("top-secret-password"));
        assert_eq!(
            crate::services::ssh_askpass::redeem_askpass_endpoint(&ep, &tok).as_deref(),
            Some("top-secret-password")
        );
        assert_eq!(
            crate::services::ssh_askpass::redeem_askpass_endpoint(&ep, &tok),
            None
        );
        assert!(inv.args.contains(&"2222".to_string()));
        assert!(inv.args.contains(&"ubuntu@staging.example.com".to_string()));

        svc.delete_host(&saved.id)?;
        assert_eq!(secrets.get_secret(&ref_id)?, None);
        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }

    #[test]
    fn detects_jump_host_cycles() -> Result<(), AppError> {
        let dir = std::env::temp_dir().join(format!("aiter_ssh_cycle_{}", Uuid::new_v4()));
        let secrets = Arc::new(InMemorySecretStore::default());
        let svc = SshHostService::new(dir.clone(), secrets);
        let a = svc.save_host(SshHostSaveRequest {
            host: SshHostConfig {
                id: "host-a".to_string(),
                name: "A".to_string(),
                group: None,
                host: "a.local".to_string(),
                port: 22,
                username: "root".to_string(),
                auth_method: SshAuthMethod::Agent,
                private_key_path: None,
                secret_ref_id: None,
                jump_host_id: Some("host-b".to_string()),
                default_remote_dir: None,
                env_tag: None,
                env: None,
                source: SshHostSource::Aiter,
                role: SshHostRole::Server,
                role_override: None,
                pinned_project_roots: Vec::new(),
                workbench_visible: true,
                last_connected_at_ms: None,
            },
            secret_value: None,
            clear_secret: false,
        })?;
        svc.save_host(SshHostSaveRequest {
            host: SshHostConfig {
                id: "host-b".to_string(),
                name: "B".to_string(),
                group: None,
                host: "b.local".to_string(),
                port: 22,
                username: "root".to_string(),
                auth_method: SshAuthMethod::Agent,
                private_key_path: None,
                secret_ref_id: None,
                jump_host_id: Some(a.id.clone()),
                default_remote_dir: None,
                env_tag: None,
                env: None,
                source: SshHostSource::Aiter,
                role: SshHostRole::Server,
                role_override: None,
                pinned_project_roots: Vec::new(),
                workbench_visible: true,
                last_connected_at_ms: None,
            },
            secret_value: None,
            clear_secret: false,
        })?;

        assert!(svc
            .build_invocation(&a.id, SshInvocationMode::InteractivePty, None, None, None)
            .is_err());
        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }

    #[test]
    fn classifies_git_hosting_ssh_banners_and_strips_internal_probe_tokens() {
        let gitee_err = "Invaild command: 'printf '__AITER_SSH_OK__:%s' \"$(uname -srm 2>/dev/null || echo remote)\"' You appear to be using ssh to clone a git:// URL.";
        let (ok_gitee, msg_gitee, banner_gitee) =
            classify_ssh_probe_output(false, Some(128), "", gitee_err);
        assert!(ok_gitee);
        assert_eq!(msg_gitee, "Git SSH");
        assert_eq!(banner_gitee.as_deref(), Some("Git SSH"));

        let gh_err =
            "Hi dev! You've successfully authenticated, but GitHub does not provide shell access.";
        let (ok_gh, _, banner_gh) = classify_ssh_probe_output(false, Some(1), "", gh_err);
        assert!(ok_gh);
        assert_eq!(banner_gh.as_deref(), Some("Git SSH"));

        let denied = "Warning: Permanently added '10.0.0.8' (ED25519) to the list of known hosts.\nPermission denied (publickey).";
        let (ok_denied, msg_denied, _) = classify_ssh_probe_output(false, Some(255), "", denied);
        assert!(!ok_denied);
        assert_eq!(msg_denied, "Permission denied (publickey).");

        let leaked = "custom-shell: unknown cmd printf '__AITER_SSH_OK__:%s'";
        let (ok_leak, msg_leak, _) = classify_ssh_probe_output(false, Some(1), "", leaked);
        assert!(!ok_leak);
        assert!(!msg_leak.contains("__AITER_SSH_OK__"));

        let sftp_err = "This service allows sftp connections only.";
        let (ok_sftp, _, banner_sftp) = classify_ssh_probe_output(false, Some(1), "", sftp_err);
        assert!(ok_sftp);
        assert_eq!(banner_sftp.as_deref(), Some("SFTP Only"));
    }

    #[test]
    fn infers_four_ssh_roles_and_scopes_hosts_by_project() -> Result<(), AppError> {
        let sample = r"
Host github-work
  HostName github.com
  User git

Host corp-gitlab
  HostName 10.168.80.106
  User git

Host jump-box
  HostName 10.0.0.1
  User ops
  RequestTTY no

Host sftp-vault
  HostName files.example.com
  User transfer
  RemoteCommand internal-sftp

Host app-prod
  HostName 10.0.1.9
  User ubuntu
  ProxyJump jump-box
";
        let parsed = parse_ssh_config_str(sample);
        assert_eq!(parsed.len(), 5);
        assert_eq!(parsed[0].role, SshHostRole::GitIdentity);
        assert_eq!(parsed[1].role, SshHostRole::GitIdentity);
        assert_eq!(parsed[2].role, SshHostRole::Bastion);
        assert_eq!(parsed[3].role, SshHostRole::SftpOnly);
        assert_eq!(parsed[4].role, SshHostRole::Server);

        let proj_dir = std::env::temp_dir().join(format!("aiter_ssh_proj_{}", Uuid::new_v4()));
        fs::create_dir_all(proj_dir.join(".git"))
            .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        fs::write(
            proj_dir.join(".git/config"),
            "[remote \"origin\"]\n\turl = git@github-work:org/repo.git\n",
        )
        .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        fs::write(
            proj_dir.join(".env.deploy"),
            "DEPLOY_HOST=deploy@10.0.2.55:2222\nSSH_HOST=-oProxyCommand=evil\n",
        )
        .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;

        let proj_str = proj_dir.to_string_lossy().to_string();
        let discovered = discover_project_ssh_hosts(&proj_str, &parsed)?;
        assert_eq!(discovered.len(), 1);
        assert_eq!(discovered[0].id, "ssh-config:github-work");
        assert_eq!(discovered[0].role, SshHostRole::GitIdentity);

        fs::write(
            proj_dir.join(".env.deploy"),
            "DEPLOY_HOST=deploy@10.0.2.55:2222\n",
        )
        .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        let discovered2 = discover_project_ssh_hosts(&proj_str, &parsed)?;
        assert_eq!(discovered2.len(), 2);
        assert_eq!(discovered2[1].host, "10.0.2.55");
        assert_eq!(discovered2[1].port, 2222);
        assert_eq!(discovered2[1].username, "deploy");
        assert_eq!(discovered2[1].role, SshHostRole::Server);

        let _ = fs::remove_dir_all(&proj_dir);
        Ok(())
    }
}
