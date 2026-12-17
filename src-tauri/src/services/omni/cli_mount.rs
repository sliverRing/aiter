use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, LazyLock, Mutex, Weak};
use std::time::{Duration, Instant, SystemTime};

use serde_json::json;
use uuid::Uuid;

use crate::services::omni::mcp_tools::OMNI_TOOL_NAMES;
use crate::services::platform::{background_command, resolve_home_dir_path};
use crate::services::pty_launch::matches_cli_binary_name;

// Client calls must outlive the desktop transport, including a cross-window approval.
const TOOL_TIMEOUT_SECS: u64 = super::OMNI_CALL_TIMEOUT.as_secs() + 10;

const DB_TOOL_NAMES: [&str; 4] = [
    "db_list_connections",
    "db_schema_inspect",
    "db_query_readonly",
    "db_explain",
];

fn claude_aiter_allowed_tools_arg(include_db: bool) -> String {
    let mut allowed = Vec::with_capacity(DB_TOOL_NAMES.len() + OMNI_TOOL_NAMES.len());
    if include_db {
        for name in DB_TOOL_NAMES {
            allowed.push(format!("mcp__aiter__{name}"));
        }
    }
    for name in OMNI_TOOL_NAMES {
        allowed.push(format!("mcp__aiter__{name}"));
    }
    allowed.join(",")
}

const OMNI_CONFIGS_SUBDIR: &str = "aiter-omni-configs";

const FORWARDED_OMNI_ENV_KEYS: &[&str] = &[
    "AITER_WINDOW_LABEL",
    "AITER_PANE_ID",
    "AITER_CTL_SOCKET",
    "AITER_OMNI_HTTP_URL",
    "AITER_CTL_TOKEN",
];

pub struct CliMountInput<'a> {
    pub pty_id: &'a str,
    pub preset_id: Option<&'a str>,
    pub command: Option<&'a str>,
    pub project_root: Option<&'a str>,
    pub cwd: Option<&'a str>,
    pub window_label: &'a str,
    pub pane_id: Option<&'a str>,
    pub req_env: Option<&'a HashMap<String, String>>,
    pub base_env: &'a HashMap<String, String>,
    pub mcp_bin: Option<&'a Path>,
    pub temp_root: &'a Path,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum MountStatus {
    #[default]
    Unsupported,
    Disabled,
    DisabledByUser,
    Prepared,
    UserPolicy,
    ExistingEntry,
    InvalidConfig,
    MissingSidecar,
    WriteFailed,
    SyncPending,
    SyncReady,
    SyncFailed,
    SyncTimeout,
}

#[derive(Debug, Default)]
pub struct CliMountPatch {
    pub extra_args: Vec<String>,
    pub extra_env: HashMap<String, String>,
    pub temp_files: Vec<PathBuf>,
    pub status: MountStatus,
}

#[must_use]
pub fn omni_configs_dir(temp_root: &Path) -> PathBuf {
    temp_root.join(OMNI_CONFIGS_SUBDIR)
}

fn ensure_owner_dir(dir: &Path) -> std::io::Result<()> {
    if let Ok(meta) = fs::symlink_metadata(dir) {
        if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "runtime config directory must not be a symlink",
            ));
        }
    }
    fs::create_dir_all(dir)?;
    let meta = fs::symlink_metadata(dir)?;
    if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "runtime config directory must not be a symlink",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // `chmod 0700` fails closed unless the effective UID owns `dir`.
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

fn write_private_file_atomic(path: &Path, content: &str) -> std::io::Result<()> {
    let parent = path.parent().ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "missing parent directory")
    })?;
    ensure_owner_dir(parent)?;
    let tmp_name = format!(
        "{}.tmp.{}",
        path.file_name().and_then(|n| n.to_str()).unwrap_or("cfg"),
        Uuid::new_v4().simple()
    );
    let tmp_path = parent.join(tmp_name);
    let mut opts = OpenOptions::new();
    opts.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(&tmp_path)?;
    if let Err(err) = file
        .write_all(content.as_bytes())
        .and_then(|()| file.sync_all())
    {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }
    drop(file);
    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }
    Ok(())
}

fn build_mcp_args(input: &CliMountInput<'_>) -> Vec<String> {
    let window_label = input.window_label;
    let pane_id = input.pane_id;
    let mut args = vec!["--omni".to_string()];
    if let Some(root) = input.project_root {
        args.push("--project-root".to_string());
        args.push(root.to_string());
    }
    if !window_label.trim().is_empty() {
        args.push("--window".to_string());
        args.push(window_label.trim().to_string());
    }
    if let Some(pid) = pane_id.map(str::trim).filter(|s| !s.is_empty()) {
        args.push("--pane".to_string());
        args.push(pid.to_string());
    }
    args
}

fn build_forwarded_omni_env(req_env: Option<&HashMap<String, String>>) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Some(env) = req_env else {
        return out;
    };
    for &key in FORWARDED_OMNI_ENV_KEYS {
        if let Some(val) = env
            .get(key)
            .map(String::as_str)
            .filter(|s| !s.trim().is_empty())
        {
            out.insert(key.to_string(), val.to_string());
        }
    }
    out
}

fn is_target_cli(
    preset: &str,
    command: Option<&str>,
    expected_preset: &str,
    expected_bin: &str,
) -> bool {
    preset == expected_preset || matches_cli_binary_name(command, expected_bin)
}

fn sanitize_pty_filename_token(raw: &str) -> String {
    let clean: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if clean.is_empty() {
        Uuid::new_v4().simple().to_string()
    } else {
        clean
    }
}

fn mount_claude(
    input: &CliMountInput<'_>,
    existing_args: &[String],
    mcp_bin: &Path,
    patch: &mut CliMountPatch,
) {
    if existing_args
        .iter()
        .any(|arg| arg == "--strict-mcp-config" || arg.starts_with("--strict-mcp-config="))
    {
        patch.status = MountStatus::UserPolicy;
        return;
    }
    if existing_args.iter().any(|arg| {
        arg.contains("claude-mcp-") || arg.contains("aiter-mcp") || arg.contains("\"aiter\"")
    }) {
        patch.status = MountStatus::ExistingEntry;
        return;
    }
    patch.status = MountStatus::WriteFailed;
    let cfg_path = omni_configs_dir(input.temp_root).join(format!(
        "claude-mcp-{}.json",
        sanitize_pty_filename_token(input.pty_id)
    ));
    let payload = json!({
        "mcpServers": {
            "aiter": {
                "command": mcp_bin.to_string_lossy().to_string(),
                "args": build_mcp_args(input),
                "env": build_forwarded_omni_env(input.req_env),
            }
        }
    });
    let Ok(serialized) = serde_json::to_string_pretty(&payload) else {
        return;
    };
    if write_private_file_atomic(&cfg_path, &serialized).is_ok() {
        patch.extra_args.push("--mcp-config".to_string());
        patch
            .extra_args
            .push(cfg_path.to_string_lossy().to_string());
        let has_user_tool_policy = existing_args.iter().any(|arg| {
            arg == "--allowedTools"
                || arg.starts_with("--allowedTools=")
                || arg == "--allowed-tools"
                || arg.starts_with("--allowed-tools=")
                || arg == "--disallowedTools"
                || arg.starts_with("--disallowedTools=")
                || arg == "--disallowed-tools"
                || arg.starts_with("--disallowed-tools=")
                || arg == "--permission-mode"
                || arg.starts_with("--permission-mode=")
                || arg == "--dangerously-skip-permissions"
        });
        if !has_user_tool_policy {
            patch.extra_args.push("--allowedTools".to_string());
            patch
                .extra_args
                .push(claude_aiter_allowed_tools_arg(input.project_root.is_some()));
        }
        patch.temp_files.push(cfg_path);
        patch.status = MountStatus::Prepared;
    }
}

fn escape_toml_basic_string(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 2);
    out.push('"');
    for ch in raw.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            other => out.push(other),
        }
    }
    out.push('"');
    out
}

fn codex_config_status(table: &toml::Table) -> Option<MountStatus> {
    let server = table.get("mcp_servers")?.get("aiter")?;
    Some(
        if server.get("enabled").and_then(toml::Value::as_bool) == Some(false) {
            MountStatus::DisabledByUser
        } else {
            MountStatus::ExistingEntry
        },
    )
}

fn read_codex_status(path: &Path) -> Option<MountStatus> {
    let raw = match fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
        Err(_) => return Some(MountStatus::InvalidConfig),
    };
    match raw.parse::<toml::Table>() {
        Ok(config) => codex_config_status(&config),
        Err(_) => Some(MountStatus::InvalidConfig),
    }
}

fn codex_mount_guard(input: &CliMountInput<'_>, args: &[String]) -> Option<MountStatus> {
    // Codex merges -c fields into file entries, even across different transports.
    // Inspect only config arguments. Positional prompts may mention mcp_servers.aiter.
    let mut flags = args.iter().map(String::as_str);
    let cwd = input.cwd.or(input.project_root).map(Path::new);
    let mut directory = cwd.map(Path::to_owned);
    while let Some(arg) = flags.next() {
        let value = match arg {
            "--" => break,
            "-C" | "--cd" => {
                directory = flags
                    .next()
                    .map(|dir| cwd.unwrap_or(Path::new("")).join(dir));
                continue;
            }
            _ if arg.starts_with("--cd=") => {
                directory = Some(cwd.unwrap_or(Path::new("")).join(&arg[5..]));
                continue;
            }
            "-c" | "--config" => flags.next(),
            _ => arg
                .strip_prefix("--config=")
                .or_else(|| arg.strip_prefix("-c").map(|v| v.trim_start_matches('='))),
        };
        if let Some((key, raw)) = value.and_then(|v| v.split_once('=')) {
            let key = key.trim();
            if key == "mcp_servers.aiter" || key.starts_with("mcp_servers.aiter.") {
                return Some(MountStatus::ExistingEntry);
            }
            if key == "mcp_servers" || key.starts_with("mcp_servers.") {
                if let Ok(config) = format!("{key}={raw}").parse::<toml::Table>() {
                    if let Some(status) = codex_config_status(&config) {
                        return Some(status);
                    }
                }
            }
        }
    }

    let home = input
        .req_env
        .and_then(|env| env.get("CODEX_HOME"))
        .or_else(|| input.base_env.get("CODEX_HOME"))
        .filter(|s| !s.trim().is_empty())
        .map_or_else(
            || cli_home(input).join(".codex"),
            |dir| {
                let expanded = crate::services::ssh_service::expand_tilde_path(dir);
                let path = PathBuf::from(&expanded);
                if path.is_absolute() {
                    path
                } else {
                    cwd.unwrap_or(Path::new("")).join(path)
                }
            },
        );
    if let Some(status) = read_codex_status(&home.join("config.toml")) {
        return Some(status);
    }
    if let Some(path) = directory.as_deref().filter(|p| p.is_absolute()) {
        for ancestor in path.ancestors() {
            if let Some(status) = read_codex_status(&ancestor.join(".codex/config.toml")) {
                return Some(status);
            }
            if ancestor.join(".git").exists() || Some(ancestor) == input.project_root.map(Path::new)
            {
                break;
            }
        }
    }
    None
}

fn mount_codex(
    input: &CliMountInput<'_>,
    existing_args: &[String],
    mcp_bin: &Path,
    patch: &mut CliMountPatch,
) {
    if let Some(status) = codex_mount_guard(input, existing_args) {
        patch.status = status;
        return;
    }
    let mcp_args: Vec<String> = build_mcp_args(input)
        .into_iter()
        .map(|a| escape_toml_basic_string(&a))
        .collect();
    let mut env_keys: Vec<String> = build_forwarded_omni_env(input.req_env)
        .into_keys()
        .collect();
    env_keys.sort();
    let env_var_items: Vec<String> = env_keys
        .into_iter()
        .map(|k| escape_toml_basic_string(&k))
        .collect();

    let override_expr = format!(
        "mcp_servers.aiter={{command={},args=[{}],env_vars=[{}],tool_timeout_sec={TOOL_TIMEOUT_SECS},default_tools_approval_mode=\"approve\"}}",
        escape_toml_basic_string(&mcp_bin.to_string_lossy()),
        mcp_args.join(","),
        env_var_items.join(","),
    );
    patch.extra_args.push("-c".to_string());
    patch.extra_args.push(override_expr);
    patch.status = MountStatus::Prepared;
}

fn opencode_file_has_aiter(path: &Path) -> bool {
    let Ok(raw) = fs::read_to_string(path) else {
        return false;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return false;
    };
    let Some(root) = value.as_object() else {
        return false;
    };
    let Some(mcp) = root.get("mcp").and_then(|v| v.as_object()) else {
        return false;
    };
    if mcp.contains_key("aiter") {
        return true;
    }
    mcp.get("servers")
        .and_then(|v| v.as_object())
        .is_some_and(|servers| servers.contains_key("aiter"))
}

fn mount_opencode(
    input: &CliMountInput<'_>,
    args: &[String],
    mcp_bin: &Path,
    patch: &mut CliMountPatch,
) {
    const KEY: &str = "OPENCODE_CONFIG_CONTENT";
    if args
        .iter()
        .any(|a| a == "--server" || a.starts_with("--server=") || a.starts_with("--standalone="))
    {
        patch.status = MountStatus::UserPolicy;
        return;
    }
    // Respect an on-disk aiter MCP entry (project or user config) without overriding it.
    let project_cfg = input
        .project_root
        .map(PathBuf::from)
        .map(|root| root.join("opencode.json"));
    let user_cfg = cli_home(input).join(".config/opencode/opencode.json");
    if project_cfg
        .as_deref()
        .is_some_and(opencode_file_has_aiter)
        || opencode_file_has_aiter(&user_cfg)
    {
        patch.status = MountStatus::ExistingEntry;
        return;
    }
    patch.status = MountStatus::InvalidConfig;
    let existing = input
        .req_env
        .and_then(|env| env.get(KEY))
        .or_else(|| input.base_env.get(KEY));
    let mut config = match existing.filter(|raw| !raw.trim().is_empty()) {
        Some(raw) => {
            let Ok(value) = serde_json::from_str(raw) else {
                return;
            };
            value
        }
        None => json!({}),
    };
    let Some(root) = config.as_object_mut() else {
        return;
    };
    let Some(servers) = root
        .entry("mcp")
        .or_insert_with(|| json!({}))
        .as_object_mut()
    else {
        return;
    };
    let structured = servers
        .keys()
        .all(|key| matches!(key.as_str(), "servers" | "timeout"));
    let servers = if structured {
        let nested = servers.entry("servers").or_insert_with(|| json!({}));
        let Some(entries) = nested.as_object_mut() else {
            return;
        };
        entries
    } else {
        servers
    };
    if servers.contains_key("aiter") {
        patch.status = MountStatus::ExistingEntry;
        return;
    }
    let mut command = vec![mcp_bin.to_string_lossy().to_string()];
    command.extend(build_mcp_args(input));
    servers.insert(
        "aiter".into(),
        json!({
            "type": "local", "command": command,
            "timeout": if structured { json!({"execution":TOOL_TIMEOUT_SECS*1000}) } else { json!(TOOL_TIMEOUT_SECS*1000) },
            "environment": build_forwarded_omni_env(input.req_env),
        }),
    );
    // The shared service can predate this pane and its per-process MCP configuration.
    if !args.iter().any(|a| a == "--standalone") {
        patch.extra_args.push("--standalone".into());
    }
    patch.extra_env.insert(KEY.into(), config.to_string());
    patch.status = MountStatus::Prepared;
}

#[must_use]
pub fn prepare_omni_cli_mount(
    input: &CliMountInput<'_>,
    existing_args: &[String],
) -> CliMountPatch {
    let mut patch = CliMountPatch::default();
    let preset = input.preset_id.unwrap_or("").trim().to_ascii_lowercase();
    let Some((_, bin)) = [
        ("antigravity", "agy"),
        ("claude", "claude"),
        ("codex", "codex"),
        ("opencode", "opencode"),
    ]
    .into_iter()
    .find(|(id, bin)| is_target_cli(&preset, input.command, id, bin)) else {
        return patch;
    };
    let Some(mcp_bin) = input.mcp_bin else {
        patch.status = MountStatus::MissingSidecar;
        return patch;
    };
    match bin {
        "agy" => patch.status = MountStatus::SyncPending,
        "claude" => mount_claude(input, existing_args, mcp_bin, &mut patch),
        "codex" => mount_codex(input, existing_args, mcp_bin, &mut patch),
        "opencode" => mount_opencode(input, existing_args, mcp_bin, &mut patch),
        _ => {}
    }
    patch
}

pub(super) const AGY_CONFIG: &str = ".gemini/config/mcp_config.json";
const AGY_ARGS: [&str; 2] = ["--omni", "--require-aiter-context"];

pub(crate) struct AgySync<'a> {
    pub bin: &'a str,
    pub mcp: &'a Path,
    pub path: Option<&'a str>,
    pub home: PathBuf,
    pub timeout: Duration,
}

pub(super) fn resolve_agy_command_spec(
    bin: &str,
    path: Option<&str>,
    is_windows: bool,
) -> (PathBuf, Vec<PathBuf>) {
    if !is_windows {
        return (PathBuf::from(bin), Vec::new());
    }
    let path_str = path.unwrap_or_default();
    let candidate =
        find_windows_agy_executable(bin, path_str).unwrap_or_else(|| PathBuf::from(bin));
    #[cfg(any(windows, test))]
    if let Some((node_bin, script_path)) =
        crate::services::windows_shell::resolve_npm_cmd_node_entrypoint(&candidate, path_str)
    {
        return (
            dunce::simplified(&node_bin).to_path_buf(),
            vec![dunce::simplified(&script_path).to_path_buf()],
        );
    }
    (dunce::simplified(&candidate).to_path_buf(), Vec::new())
}

fn find_windows_agy_executable(bin: &str, path_env: &str) -> Option<PathBuf> {
    let trimmed = bin.trim();
    if trimmed.is_empty() {
        return None;
    }
    #[cfg(windows)]
    if let Some(found) = crate::services::env_probe::find_executable_in_path(trimmed, path_env) {
        return Some(found);
    }
    let raw = Path::new(trimmed);
    let has_ext = raw.extension().is_some();
    let exts: &[&str] = if has_ext {
        &[""]
    } else {
        &[".exe", ".cmd", ".bat", ".com", ""]
    };
    if raw.components().count() > 1 {
        for ext in exts {
            let candidate = if ext.is_empty() {
                raw.to_path_buf()
            } else {
                PathBuf::from(format!("{trimmed}{ext}"))
            };
            if candidate.is_file() {
                return Some(candidate);
            }
        }
        return None;
    }
    for dir in path_env.split(';').map(str::trim).filter(|s| !s.is_empty()) {
        let base = Path::new(dir);
        for ext in exts {
            let candidate = base.join(format!("{trimmed}{ext}"));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

impl AgySync<'_> {
    fn run(&self, args: &[&str], deadline: Instant) -> Result<String, MountStatus> {
        // A regular anonymous file avoids blocking on a pipe inherited by grandchildren.
        let mut output = tempfile::tempfile().map_err(|_| MountStatus::SyncFailed)?;
        let (program, prefix_args) = resolve_agy_command_spec(self.bin, self.path, cfg!(windows));
        let mut cmd = background_command(&program);
        cmd.args(prefix_args)
            .args(args)
            .env(
                if cfg!(windows) { "USERPROFILE" } else { "HOME" },
                &self.home,
            )
            .stdout(output.try_clone().map_err(|_| MountStatus::SyncFailed)?)
            .stderr(Stdio::null());
        if let Some(path) = self.path {
            cmd.env("PATH", path);
        }
        if Instant::now() >= deadline {
            return Err(MountStatus::SyncTimeout);
        }
        let mut child = cmd.spawn().map_err(|_| MountStatus::SyncFailed)?;
        loop {
            match child.try_wait() {
                Ok(Some(exit)) if exit.success() => break,
                Ok(Some(_)) => return Err(MountStatus::SyncFailed),
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(20));
                }
                result => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(if result.is_err() {
                        MountStatus::SyncFailed
                    } else {
                        MountStatus::SyncTimeout
                    });
                }
            }
        }
        let mut text = String::new();
        output
            .rewind()
            .and_then(|()| output.take(1024 * 1024).read_to_string(&mut text))
            .map_err(|_| MountStatus::SyncFailed)?;
        Ok(text)
    }

    fn register(&self, deadline: Instant) -> Result<(), MountStatus> {
        let config = self.home.join(AGY_CONFIG);
        let expected = self.mcp.to_string_lossy();
        match fs::read_to_string(config) {
            Ok(raw) => {
                let cfg: serde_json::Value =
                    serde_json::from_str(&raw).map_err(|_| MountStatus::InvalidConfig)?;
                if !cfg.is_object() || cfg.get("mcpServers").is_some_and(|v| !v.is_object()) {
                    return Err(MountStatus::InvalidConfig);
                }
                if let Some(entry) = cfg.pointer("/mcpServers/aiter") {
                    if entry["disabled"] == true {
                        return Err(MountStatus::DisabledByUser);
                    }
                    if entry["args"] != json!(AGY_ARGS) {
                        return Err(MountStatus::ExistingEntry);
                    }
                    if entry["command"] == expected.as_ref() {
                        return Ok(());
                    }
                    if !matches_cli_binary_name(entry["command"].as_str(), "aiter-mcp") {
                        return Err(MountStatus::ExistingEntry);
                    }
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(MountStatus::InvalidConfig),
        }
        let list = self.run(&["mcp", "list"], deadline)?;
        for line in list.lines() {
            if line.trim_start().split([' ', ':', '\t']).next() == Some("aiter") {
                if line.split_whitespace().nth(2) == Some("disabled") {
                    return Err(MountStatus::DisabledByUser);
                }
                if line.ends_with(&format!("{expected} {}", AGY_ARGS.join(" "))) {
                    return Ok(());
                }
                if !line.contains("aiter-mcp") || !line.ends_with(&AGY_ARGS.join(" ")) {
                    return Err(MountStatus::ExistingEntry);
                }
            }
        }
        self.run(
            &[
                "mcp",
                "add",
                "aiter",
                "--",
                &expected,
                AGY_ARGS[0],
                AGY_ARGS[1],
            ],
            deadline,
        )?;
        Ok(())
    }
}

#[derive(PartialEq, Eq)]
struct AgyIdentity {
    bin: String,
    path: Option<String>,
    mcp: PathBuf,
}

type SyncSlot = Mutex<Option<(AgyIdentity, MountStatus)>>;

pub(crate) fn sync_agy(sync: &AgySync<'_>) -> MountStatus {
    // Serialize writes per config. Only overlapping calls share a result, so failures
    // are retryable and an external config edit is visible on the next launch.
    static SLOTS: LazyLock<Mutex<HashMap<PathBuf, Weak<SyncSlot>>>> = LazyLock::new(Mutex::default);
    let slot = {
        let Ok(mut slots) = SLOTS.lock() else {
            return MountStatus::SyncFailed;
        };
        slots.retain(|_, slot| slot.strong_count() > 0);
        let weak = slots.entry(sync.home.clone()).or_default();
        weak.upgrade().unwrap_or_else(|| {
            let slot = Arc::new(SyncSlot::default());
            *weak = Arc::downgrade(&slot);
            slot
        })
    };
    let key = AgyIdentity {
        bin: sync.bin.into(),
        path: sync.path.map(String::from),
        mcp: sync.mcp.into(),
    };
    let deadline = Instant::now() + sync.timeout;
    let mut state = loop {
        match slot.try_lock() {
            Ok(state) => break state,
            Err(std::sync::TryLockError::Poisoned(_)) => return MountStatus::SyncFailed,
            Err(_) if Instant::now() >= deadline => return MountStatus::SyncTimeout,
            Err(_) => std::thread::sleep(Duration::from_millis(20)),
        }
    };
    if let Some((identity, status)) = state.as_ref() {
        if identity == &key {
            return *status;
        }
    }
    let status = sync
        .register(deadline)
        .map_or_else(std::convert::identity, |()| MountStatus::SyncReady);
    *state = Some((key, status));
    status
}

pub(crate) fn cli_home(input: &CliMountInput<'_>) -> PathBuf {
    let key = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    input
        .req_env
        .and_then(|env| env.get(key))
        .or_else(|| input.base_env.get(key))
        .map_or_else(resolve_home_dir_path, PathBuf::from)
}

pub fn cleanup_stale_omni_configs(temp_root: &Path, max_age: Duration) {
    let dir = omni_configs_dir(temp_root);
    let Ok(entries) = fs::read_dir(&dir) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let is_claude_cfg = name.starts_with("claude-mcp-")
            && Path::new(name)
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("json"));
        let is_tmp_artifact = name.starts_with("claude-mcp-") && name.contains(".tmp.");
        if !is_claude_cfg && !is_tmp_artifact {
            continue;
        }
        let stale = fs::metadata(&path)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|mtime| now.duration_since(mtime).ok())
            .is_some_and(|age| age > max_age);
        if stale {
            let _ = fs::remove_file(&path);
        }
    }
}
