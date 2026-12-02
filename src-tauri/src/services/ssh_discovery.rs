use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::contracts::{
    SshAuthMethod, SshDiscoveredHost, SshEnvTag, SshHostConfig, SshHostRole, SshHostSource,
};
use crate::error::{AppError, ErrorCode};
use crate::services::db::connections::normalize_scope_path;
use crate::services::platform::resolve_home_dir;
use crate::services::ssh_service::{validate_ssh_host_runtime, validate_ssh_token};

const fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConfigHostPrefs {
    pub env_tag: Option<SshEnvTag>,
    pub role_override: Option<SshHostRole>,
    pub default_remote_dir: Option<String>,
    #[serde(default)]
    pub pinned_project_roots: Vec<String>,
    #[serde(default = "default_true")]
    pub workbench_visible: bool,
    #[serde(default)]
    pub last_connected_at_ms: Option<u64>,
    #[serde(default)]
    pub detected_banner: Option<String>,
}

impl Default for SshConfigHostPrefs {
    fn default() -> Self {
        Self {
            env_tag: None,
            role_override: None,
            default_remote_dir: None,
            pinned_project_roots: Vec::new(),
            workbench_visible: true,
            last_connected_at_ms: None,
            detected_banner: None,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct ParsedSshConfigMeta {
    pub non_interactive_bastion: bool,
    pub force_sftp_only: bool,
    pub proxy_jump_hops: Vec<String>,
}

#[must_use]
pub fn is_git_hosting_domain_or_alias(token: &str) -> bool {
    const GIT_DOMAINS: &[&str] = &[
        "github.com",
        "ssh.github.com",
        "gitlab.com",
        "gitee.com",
        "bitbucket.org",
        "codeup.aliyun.com",
        "coding.net",
        "codeberg.org",
        "git.sr.ht",
    ];
    let lower = token.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    if GIT_DOMAINS
        .iter()
        .any(|d| lower == *d || lower.ends_with(&format!(".{d}")))
    {
        return true;
    }
    lower.starts_with("git.")
        || lower.starts_with("gitlab.")
        || lower.starts_with("gitea.")
        || lower == "github"
        || lower == "gitlab"
        || lower == "gitee"
        || lower.starts_with("github-")
        || lower.starts_with("github_")
        || lower.starts_with("gitlab-")
        || lower.starts_with("gitlab_")
        || lower.starts_with("gitee-")
        || lower.starts_with("gitee_")
}

#[must_use]
pub fn infer_ssh_host_role(
    host: &SshHostConfig,
    cfg_meta: Option<&ParsedSshConfigMeta>,
    detected_banner: Option<&str>,
    referenced_as_jump: bool,
) -> SshHostRole {
    if let Some(explicit) = host.role_override {
        return explicit;
    }
    if is_git_hosting_domain_or_alias(&host.host)
        || is_git_hosting_domain_or_alias(&host.name)
        || (host.source == SshHostSource::SshConfig && host.username.eq_ignore_ascii_case("git"))
        || detected_banner == Some("Git SSH")
    {
        return SshHostRole::GitIdentity;
    }
    if cfg_meta.is_some_and(|m| m.force_sftp_only) || detected_banner == Some("SFTP Only") {
        return SshHostRole::SftpOnly;
    }
    if cfg_meta.is_some_and(|m| m.non_interactive_bastion)
        || (referenced_as_jump && host.default_remote_dir.is_none())
    {
        return SshHostRole::Bastion;
    }
    SshHostRole::Server
}

pub fn apply_prefs_and_roles<S1: std::hash::BuildHasher, S2: std::hash::BuildHasher>(
    mut hosts: Vec<SshHostConfig>,
    prefs_map: &HashMap<String, SshConfigHostPrefs, S1>,
    meta_map: &HashMap<String, ParsedSshConfigMeta, S2>,
) -> Vec<SshHostConfig> {
    for host in &mut hosts {
        host.pinned_project_roots = normalize_project_roots(&host.pinned_project_roots);
        if let Some(prefs) = prefs_map.get(&host.id) {
            if host.source == SshHostSource::SshConfig {
                host.env_tag = prefs.env_tag;
                host.role_override = prefs.role_override;
                host.default_remote_dir
                    .clone_from(&prefs.default_remote_dir);
                host.pinned_project_roots = normalize_project_roots(&prefs.pinned_project_roots);
                host.workbench_visible = prefs.workbench_visible;
            }
            if prefs.last_connected_at_ms.is_some() {
                host.last_connected_at_ms = prefs.last_connected_at_ms;
            }
        }
    }

    let mut jump_refs = HashSet::new();
    for host in &hosts {
        if let Some(jump_id) = &host.jump_host_id {
            jump_refs.insert(jump_id.to_ascii_lowercase());
            if let Some(stripped) = jump_id.strip_prefix("ssh-config:") {
                jump_refs.insert(stripped.to_ascii_lowercase());
            }
        }
        if let Some(meta) = meta_map.get(&host.id) {
            for hop in &meta.proxy_jump_hops {
                let clean = hop
                    .rsplit('@')
                    .next()
                    .unwrap_or(hop)
                    .split(':')
                    .next()
                    .unwrap_or(hop)
                    .to_ascii_lowercase();
                if !clean.is_empty() {
                    jump_refs.insert(clean.clone());
                    jump_refs.insert(format!("ssh-config:{clean}"));
                }
            }
        }
    }

    for host in &mut hosts {
        let is_jump = jump_refs.contains(&host.id.to_ascii_lowercase())
            || jump_refs.contains(&host.name.to_ascii_lowercase())
            || jump_refs.contains(&host.host.to_ascii_lowercase());
        let banner = prefs_map
            .get(&host.id)
            .and_then(|p| p.detected_banner.as_deref());
        host.role = infer_ssh_host_role(host, meta_map.get(&host.id), banner, is_jump);
    }
    hosts
}

#[must_use]
pub fn normalize_project_roots(roots: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in roots {
        let norm = normalize_scope_path(raw);
        if !norm.is_empty() && seen.insert(norm.clone()) {
            out.push(norm);
        }
    }
    out
}

#[must_use]
pub fn filter_hosts_by_scope(
    hosts: Vec<SshHostConfig>,
    project_root: Option<&str>,
) -> Vec<SshHostConfig> {
    let Some(raw_scope) = project_root.map(str::trim).filter(|s| !s.is_empty()) else {
        return hosts;
    };
    if raw_scope == "*" {
        return hosts.into_iter().filter(|h| h.workbench_visible).collect();
    }
    let norm_proj = normalize_scope_path(raw_scope);
    if norm_proj.is_empty() {
        return Vec::new();
    }
    hosts
        .into_iter()
        .filter(|h| {
            h.pinned_project_roots
                .iter()
                .any(|p| normalize_scope_path(p) == norm_proj)
        })
        .collect()
}

#[must_use]
pub fn wildcard_match(pattern: &str, candidate: &str) -> bool {
    let pat_chars: Vec<char> = pattern.chars().collect();
    let cand_chars: Vec<char> = candidate.chars().collect();
    let (mut p_idx, mut c_idx) = (0usize, 0usize);
    let (mut star_pat, mut star_cand) = (None::<usize>, 0usize);

    while c_idx < cand_chars.len() {
        if p_idx < pat_chars.len()
            && (pat_chars[p_idx] == '?' || pat_chars[p_idx] == cand_chars[c_idx])
        {
            p_idx += 1;
            c_idx += 1;
        } else if p_idx < pat_chars.len() && pat_chars[p_idx] == '*' {
            star_pat = Some(p_idx);
            p_idx += 1;
            star_cand = c_idx;
        } else if let Some(sp) = star_pat {
            p_idx = sp + 1;
            star_cand += 1;
            c_idx = star_cand;
        } else {
            return false;
        }
    }
    while p_idx < pat_chars.len() && pat_chars[p_idx] == '*' {
        p_idx += 1;
    }
    p_idx == pat_chars.len()
}

pub(crate) fn split_ssh_include_patterns(val: &str) -> Vec<String> {
    let (mut out, mut cur, mut quoted) = (Vec::new(), String::new(), false);
    for ch in val.chars() {
        if ch == '"' {
            quoted = !quoted;
        } else if ch.is_whitespace() && !quoted {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
        } else {
            cur.push(ch);
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn is_abs_include_pattern(pattern: &str) -> bool {
    let b = pattern.as_bytes();
    let win_drive =
        b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && matches!(b[2], b'\\' | b'/');
    Path::new(pattern).is_absolute() || win_drive || pattern.starts_with("\\\\")
}

pub fn expand_include_files(pattern: &str, ssh_dir: &Path) -> Vec<PathBuf> {
    let resolved = if is_abs_include_pattern(pattern) {
        PathBuf::from(pattern)
    } else if let Some(rest) = pattern
        .strip_prefix("~/")
        .or_else(|| pattern.strip_prefix("~\\"))
    {
        PathBuf::from(resolve_home_dir()).join(rest)
    } else {
        ssh_dir.join(pattern)
    };
    let file_name = resolved.file_name().and_then(|n| n.to_str()).unwrap_or("");
    if !file_name.contains('*') && !file_name.contains('?') {
        return resolved.is_file().then_some(resolved).into_iter().collect();
    }
    let Some(parent) = resolved.parent() else {
        return Vec::new();
    };
    let Ok(entries) = fs::read_dir(parent) else {
        return Vec::new();
    };
    let mut matched: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|path| {
            path.is_file()
                && path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|name| !name.starts_with('.') && wildcard_match(file_name, name))
        })
        .collect();
    matched.sort();
    matched
}

#[derive(Default)]
struct RichSshBlock {
    aliases: Vec<String>,
    hostname: Option<String>,
    port: Option<u16>,
    user: Option<String>,
    identity_file: Option<String>,
    proxy_jump: Option<String>,
    request_tty: Option<String>,
    remote_command: Option<String>,
    session_type: Option<String>,
}

impl RichSshBlock {
    fn into_entries(self) -> Vec<(SshHostConfig, ParsedSshConfigMeta)> {
        let mut out = Vec::new();
        let hops: Vec<String> = self
            .proxy_jump
            .as_deref()
            .filter(|v| !v.eq_ignore_ascii_case("none"))
            .map_or_default(|v| {
                v.split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .collect()
            });
        let last_hop_id = hops.last().map(|j| {
            if j.contains('@') || j.contains(':') {
                j.clone()
            } else {
                format!("ssh-config:{j}")
            }
        });
        let non_interactive_bastion = self
            .request_tty
            .as_deref()
            .is_some_and(|v| v.eq_ignore_ascii_case("no"))
            || self
                .remote_command
                .as_deref()
                .is_some_and(|v| v.eq_ignore_ascii_case("none"))
            || self
                .session_type
                .as_deref()
                .is_some_and(|v| v.eq_ignore_ascii_case("none"));
        let force_sftp_only = self.remote_command.as_deref().is_some_and(|v| {
            let lower = v.to_ascii_lowercase();
            lower.contains("internal-sftp") || lower.contains("sftp-server")
        });

        for alias in self.aliases {
            if alias.is_empty()
                || alias.contains('*')
                || alias.contains('?')
                || alias.starts_with('!')
                || validate_ssh_token("name", &alias).is_err()
            {
                continue;
            }
            let auth_method = if self.identity_file.is_some() {
                SshAuthMethod::PrivateKey
            } else {
                SshAuthMethod::Agent
            };
            let cfg = SshHostConfig {
                id: format!("ssh-config:{alias}"),
                name: alias.clone(),
                group: Some("~/.ssh/config".to_string()),
                host: self.hostname.clone().unwrap_or(alias),
                port: self.port.unwrap_or(22),
                username: self.user.clone().unwrap_or_default(),
                auth_method,
                private_key_path: self.identity_file.clone(),
                secret_ref_id: None,
                jump_host_id: last_hop_id.clone(),
                default_remote_dir: None,
                env_tag: None,
                env: None,
                source: SshHostSource::SshConfig,
                role: SshHostRole::Server,
                role_override: None,
                pinned_project_roots: Vec::new(),
                workbench_visible: true,
                last_connected_at_ms: None,
            };
            if validate_ssh_host_runtime(&cfg).is_ok() {
                out.push((
                    cfg,
                    ParsedSshConfigMeta {
                        non_interactive_bastion,
                        force_sftp_only,
                        proxy_jump_hops: hops.clone(),
                    },
                ));
            }
        }
        out
    }
}

pub fn split_ssh_config_kv(line: &str) -> Option<(&str, &str)> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some((k, v)) = trimmed.split_once('=') {
        let key = k.trim();
        let val = v.trim().trim_matches('"');
        return (!key.is_empty() && !val.is_empty()).then_some((key, val));
    }
    let idx = trimmed.find(char::is_whitespace)?;
    let key = trimmed[..idx].trim();
    let val = trimmed[idx..].trim().trim_matches('"');
    (!key.is_empty() && !val.is_empty()).then_some((key, val))
}

#[must_use]
pub fn parse_ssh_config_rich(
    raw: &str,
) -> (Vec<SshHostConfig>, HashMap<String, ParsedSshConfigMeta>) {
    let mut hosts = Vec::new();
    let mut meta_map = HashMap::new();
    let mut current: Option<RichSshBlock> = None;
    let mut in_match = false;

    for raw_line in raw.lines() {
        let no_comment = raw_line.split('#').next().unwrap_or("").trim();
        let Some((key, val)) = split_ssh_config_kv(no_comment) else {
            continue;
        };
        if key.eq_ignore_ascii_case("Match") {
            if let Some(block) = current.take() {
                for (cfg, meta) in block.into_entries() {
                    meta_map.insert(cfg.id.clone(), meta);
                    hosts.push(cfg);
                }
            }
            in_match = true;
            continue;
        }
        if key.eq_ignore_ascii_case("Host") {
            in_match = false;
            if let Some(block) = current.take() {
                for (cfg, meta) in block.into_entries() {
                    meta_map.insert(cfg.id.clone(), meta);
                    hosts.push(cfg);
                }
            }
            current = Some(RichSshBlock {
                aliases: val.split_whitespace().map(str::to_string).collect(),
                ..RichSshBlock::default()
            });
            continue;
        }
        if in_match {
            continue;
        }
        let Some(block) = current.as_mut() else {
            continue;
        };
        match key.to_ascii_lowercase().as_str() {
            "hostname" => {
                block.hostname.get_or_insert_with(|| val.to_string());
            }
            "user" => {
                block.user.get_or_insert_with(|| val.to_string());
            }
            "port" => {
                if block.port.is_none() {
                    if let Ok(port) = val.parse::<u16>() {
                        if port > 0 {
                            block.port = Some(port);
                        }
                    }
                }
            }
            "identityfile" => {
                block.identity_file.get_or_insert_with(|| val.to_string());
            }
            "proxyjump" => {
                block.proxy_jump.get_or_insert_with(|| val.to_string());
            }
            "requesttty" => {
                block.request_tty.get_or_insert_with(|| val.to_string());
            }
            "remotecommand" | "forcecommand" => {
                block.remote_command.get_or_insert_with(|| val.to_string());
            }
            "sessiontype" => {
                block.session_type.get_or_insert_with(|| val.to_string());
            }
            _ => {}
        }
    }
    if let Some(block) = current {
        for (cfg, meta) in block.into_entries() {
            meta_map.insert(cfg.id.clone(), meta);
            hosts.push(cfg);
        }
    }
    let hydrated = apply_prefs_and_roles(hosts, &HashMap::new(), &meta_map);
    (hydrated, meta_map)
}

pub fn discover_project_ssh_hosts(
    project_root: &str,
    known_hosts: &[SshHostConfig],
) -> Result<Vec<SshDiscoveredHost>, AppError> {
    let trimmed = project_root.trim();
    if trimmed.is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Project root cannot be empty",
        ));
    }
    let root_path = Path::new(trimmed);
    if !root_path.is_dir() {
        return Ok(Vec::new());
    }
    let norm_proj = normalize_scope_path(trimmed);
    let mut results = Vec::new();
    let mut seen_keys = HashSet::new();

    if let Some(git_cfg_raw) = read_repo_git_config(root_path) {
        for (remote_name, url) in parse_git_remote_urls(&git_cfg_raw) {
            if let Some((user, host, port)) = parse_git_ssh_remote_target(&url) {
                let matched = known_hosts.iter().find(|h| {
                    h.name.eq_ignore_ascii_case(&host)
                        || h.id.eq_ignore_ascii_case(&format!("ssh-config:{host}"))
                        || (h.host.eq_ignore_ascii_case(&host)
                            && (user.is_empty() || h.username == user))
                });
                let resolved_id = matched.map_or_else(
                    || format!("discovered:git:{remote_name}:{host}"),
                    |m| m.id.clone(),
                );
                if !seen_keys.insert(resolved_id.clone()) {
                    continue;
                }
                let effective_user = if user.is_empty() {
                    matched.map_or_else(|| "git".to_string(), |m| m.username.clone())
                } else {
                    user
                };
                let effective_host = matched.map_or(host.clone(), |m| m.host.clone());
                let effective_port = matched.map_or(port, |m| m.port);
                let role = if let Some(m) = matched {
                    m.role
                } else if effective_user.eq_ignore_ascii_case("git")
                    || is_git_hosting_domain_or_alias(&effective_host)
                    || is_git_hosting_domain_or_alias(&host)
                {
                    SshHostRole::GitIdentity
                } else {
                    SshHostRole::Server
                };
                if validate_ssh_token("host", &effective_host).is_ok()
                    && (effective_user.is_empty()
                        || validate_ssh_token("username", &effective_user).is_ok())
                {
                    results.push(SshDiscoveredHost {
                        id: resolved_id,
                        label: matched
                            .map_or_else(|| format!("{remote_name} ({host})"), |m| m.name.clone()),
                        host: effective_host,
                        port: effective_port,
                        username: effective_user,
                        role,
                        source_file: ".git/config".to_string(),
                    });
                }
            }
        }
    }

    for rel_env in [".env.deploy", ".env.production"] {
        let env_path = root_path.join(rel_env);
        let Ok(raw) = fs::read_to_string(&env_path) else {
            continue;
        };
        if let Some(cand) = extract_deploy_env_candidate(&raw, rel_env, known_hosts, &norm_proj) {
            if seen_keys.insert(cand.id.clone()) {
                results.push(cand);
            }
        }
    }

    let ansible_path = root_path.join("ansible/hosts");
    if let Ok(raw) = fs::read_to_string(&ansible_path) {
        for cand in extract_ansible_candidates(&raw, known_hosts, &norm_proj) {
            if seen_keys.insert(cand.id.clone()) {
                results.push(cand);
            }
        }
    }

    Ok(results)
}

fn read_repo_git_config(root_path: &Path) -> Option<String> {
    let dot_git = root_path.join(".git");
    if dot_git.is_dir() {
        return fs::read_to_string(dot_git.join("config")).ok();
    }
    if dot_git.is_file() {
        let ptr = fs::read_to_string(&dot_git).ok()?;
        let gitdir_raw = ptr.trim().strip_prefix("gitdir:")?.trim();
        let gitdir = if Path::new(gitdir_raw).is_absolute() {
            PathBuf::from(gitdir_raw)
        } else {
            root_path.join(gitdir_raw)
        };
        if let Ok(cfg) = fs::read_to_string(gitdir.join("config")) {
            return Some(cfg);
        }
        if let Some(common) = gitdir.parent().and_then(Path::parent) {
            return fs::read_to_string(common.join("config")).ok();
        }
    }
    None
}

fn parse_git_remote_urls(raw: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut current_remote: Option<String> = None;
    for line in raw.lines() {
        let trimmed = line.split('#').next().unwrap_or("").trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            let inner = &trimmed[1..trimmed.len() - 1];
            current_remote = inner
                .strip_prefix("remote ")
                .map(|r| r.trim().trim_matches('"').to_string())
                .filter(|r| !r.is_empty());
            continue;
        }
        if let (Some(remote), Some((k, v))) = (&current_remote, trimmed.split_once('=')) {
            if k.trim().eq_ignore_ascii_case("url") {
                let url = v.trim().trim_matches('"').to_string();
                if !url.is_empty() {
                    out.push((remote.clone(), url));
                }
            }
        }
    }
    out
}

fn parse_git_ssh_remote_target(url: &str) -> Option<(String, String, u16)> {
    let trimmed = url.trim();
    if trimmed.starts_with("http://")
        || trimmed.starts_with("https://")
        || trimmed.starts_with("file://")
        || trimmed.starts_with('/')
        || trimmed.starts_with("./")
        || trimmed.starts_with("../")
    {
        return None;
    }
    if let Some(after) = trimmed.strip_prefix("ssh://") {
        let authority = after.split('/').next()?;
        let (user, host_port) = authority
            .rsplit_once('@')
            .map_or(("", authority), |(u, hp)| (u, hp));
        let (host, port) = host_port
            .rsplit_once(':')
            .and_then(|(h, p)| p.parse::<u16>().ok().map(|port| (h, port)))
            .unwrap_or((host_port, 22));
        return (!host.is_empty()).then(|| (user.to_string(), host.to_string(), port));
    }
    // SCP-like syntax: [user@]host:path/to/repo.git
    let colon_pos = trimmed.find(':')?;
    let before_colon = &trimmed[..colon_pos];
    if before_colon.contains('/') || before_colon.contains('\\') {
        return None;
    }
    let (user, host) = before_colon
        .rsplit_once('@')
        .map_or(("", before_colon), |(u, h)| (u, h));
    (!host.is_empty()).then(|| (user.to_string(), host.to_string(), 22))
}

fn parse_literal_ssh_endpoint(raw_val: &str) -> Option<(String, String, u16)> {
    let val = raw_val.trim().trim_matches('"').trim_matches('\'').trim();
    if val.is_empty()
        || val.starts_with('-')
        || val.contains('$')
        || val.contains('{')
        || val.contains('}')
        || val.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return None;
    }
    let (user, host_port) = val
        .rsplit_once('@')
        .map_or(("root", val), |(u, hp)| (u, hp));
    let (host, port) = host_port
        .rsplit_once(':')
        .and_then(|(h, p)| p.parse::<u16>().ok().map(|port| (h, port)))
        .unwrap_or((host_port, 22));
    if host.is_empty()
        || matches!(host, "localhost" | "127.0.0.1" | "0.0.0.0" | "::1")
        || host.contains('@')
        || user.contains('@')
        || validate_ssh_token("host", host).is_err()
        || (!user.is_empty() && validate_ssh_token("username", user).is_err())
    {
        return None;
    }
    Some((user.to_string(), host.to_string(), port))
}

fn extract_deploy_env_candidate(
    raw: &str,
    source_file: &str,
    known_hosts: &[SshHostConfig],
    norm_proj: &str,
) -> Option<SshDiscoveredHost> {
    let mut host_val: Option<String> = None;
    let mut user_override: Option<String> = None;
    let mut port_override: Option<u16> = None;

    for line in raw.lines() {
        let clean = line.split('#').next().unwrap_or("").trim();
        let clean = clean.strip_prefix("export ").unwrap_or(clean).trim();
        let Some((k, v)) = clean.split_once('=') else {
            continue;
        };
        let key_upper = k.trim().to_ascii_uppercase();
        let val = v.trim().trim_matches('"').trim_matches('\'').trim();
        match key_upper.as_str() {
            "DEPLOY_HOST" | "SSH_HOST" | "REMOTE_HOST" | "SERVER_HOST" => {
                if !val.is_empty() {
                    host_val = Some(val.to_string());
                }
            }
            "DEPLOY_USER" | "SSH_USER" => {
                if !val.is_empty() && validate_ssh_token("username", val).is_ok() {
                    user_override = Some(val.to_string());
                }
            }
            "DEPLOY_PORT" | "SSH_PORT" => {
                if let Ok(p) = val.parse::<u16>() {
                    if p > 0 {
                        port_override = Some(p);
                    }
                }
            }
            _ => {}
        }
    }
    let (parsed_user, host, parsed_port) = parse_literal_ssh_endpoint(&host_val?)?;
    let username = user_override.unwrap_or(parsed_user);
    let port = port_override.unwrap_or(parsed_port);
    if known_hosts.iter().any(|h| {
        h.host.eq_ignore_ascii_case(&host)
            && h.pinned_project_roots
                .iter()
                .any(|p| normalize_scope_path(p) == norm_proj)
    }) {
        return None;
    }
    Some(SshDiscoveredHost {
        id: format!("discovered:{source_file}:{host}:{port}"),
        label: host.clone(),
        host,
        port,
        username,
        role: SshHostRole::Server,
        source_file: source_file.to_string(),
    })
}

fn extract_ansible_candidates(
    raw: &str,
    known_hosts: &[SshHostConfig],
    norm_proj: &str,
) -> Vec<SshDiscoveredHost> {
    let mut out = Vec::new();
    for line in raw.lines().take(200) {
        let clean = line.split(['#', ';']).next().unwrap_or("").trim();
        let tokens: Vec<&str> = clean.split_whitespace().collect();
        let Some(&first) = (!clean.starts_with('[')).then(|| tokens.first()).flatten() else {
            continue;
        };
        let mut target_host = first;
        let mut user = "root";
        let mut port = 22u16;
        for tok in tokens.iter().skip(1) {
            if let Some((k, v)) = tok.split_once('=') {
                match k {
                    "ansible_host" => target_host = v,
                    "ansible_user" => user = v,
                    "ansible_port" => {
                        port = v.parse::<u16>().ok().filter(|&p| p > 0).unwrap_or(port);
                    }
                    _ => {}
                }
            }
        }
        let Some((parsed_user, host, parsed_port)) = parse_literal_ssh_endpoint(target_host) else {
            continue;
        };
        let final_user = if user == "root" && parsed_user != "root" {
            parsed_user
        } else if validate_ssh_token("username", user).is_ok() {
            user.to_string()
        } else {
            continue;
        };
        let final_port = if port == 22 { parsed_port } else { port };
        if known_hosts.iter().any(|h| {
            h.host.eq_ignore_ascii_case(&host)
                && h.pinned_project_roots
                    .iter()
                    .any(|p| normalize_scope_path(p) == norm_proj)
        }) {
            continue;
        }
        let label = if first == host {
            host.clone()
        } else {
            format!("{first} ({host})")
        };
        out.push(SshDiscoveredHost {
            id: format!("discovered:ansible:{host}:{final_port}"),
            label,
            host,
            port: final_port,
            username: final_user,
            role: SshHostRole::Server,
            source_file: "ansible/hosts".to_string(),
        });
        if out.len() >= 8 {
            break;
        }
    }
    out
}

#[cfg(test)]
#[path = "ssh_discovery_tests.rs"]
mod tests;
