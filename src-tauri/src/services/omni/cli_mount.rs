use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime};

use serde_json::json;
use uuid::Uuid;

use crate::services::platform::background_command;
use crate::services::pty_launch::matches_cli_binary_name;

static AGY_MCP_SYNC_STARTED: AtomicBool = AtomicBool::new(false);

const OMNI_CONFIGS_SUBDIR: &str = "aiter-omni-configs";
const AIDER_BRIEF_FILENAME: &str = "aiter-omni-brief.md";

const AIDER_BRIEF_CONTENT: &str = r"# Aiter Terminal Control (`aiter ctl`)
`aiter` is available on PATH. Prefer `--json` when parsing output:
- Self & state: `aiter ctl whoami` | `aiter ctl snapshot [--window <lbl>]`
- Editor & Git: `aiter ctl context [--no-git]`
- Read/send panes: `aiter ctl pane read <paneId> --tail 120` | `aiter ctl pane send <paneId> <cmd>`
- Wait & spawn: `aiter ctl pane wait <paneId> --until idle|pattern --pattern <re>` | `aiter ctl pane spawn --preset <id> --worktree <branch>`
- Tabs & Glass: `aiter ctl tab <create|switch|rename|close>` | `aiter ctl glass <open|diff|preview|mode>`
";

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
    pub window_label: &'a str,
    pub pane_id: Option<&'a str>,
    pub req_env: Option<&'a HashMap<String, String>>,
    pub base_env: &'a HashMap<String, String>,
    pub mcp_bin: Option<&'a Path>,
    pub temp_root: &'a Path,
}

#[derive(Debug, Default)]
pub struct CliMountPatch {
    pub extra_args: Vec<String>,
    pub extra_env: HashMap<String, String>,
    pub temp_files: Vec<PathBuf>,
    pub trigger_agy_sync: bool,
}

#[must_use]
pub fn omni_configs_dir(temp_root: &Path) -> PathBuf {
    temp_root.join(OMNI_CONFIGS_SUBDIR)
}

fn ensure_owner_dir(dir: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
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

fn build_mcp_args(window_label: &str, pane_id: Option<&str>) -> Vec<String> {
    let mut args = Vec::new();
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
    let has_strict_or_self = existing_args.iter().any(|arg| {
        arg == "--strict-mcp-config"
            || arg.starts_with("--strict-mcp-config=")
            || arg.contains("claude-mcp-")
            || arg.contains("aiter-mcp")
    });
    if has_strict_or_self {
        return;
    }
    let cfg_path = omni_configs_dir(input.temp_root).join(format!(
        "claude-mcp-{}.json",
        sanitize_pty_filename_token(input.pty_id)
    ));
    let payload = json!({
        "mcpServers": {
            "aiter": {
                "command": mcp_bin.to_string_lossy().to_string(),
                "args": build_mcp_args(input.window_label, input.pane_id),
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
        patch.temp_files.push(cfg_path);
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

fn mount_codex(
    input: &CliMountInput<'_>,
    existing_args: &[String],
    mcp_bin: &Path,
    patch: &mut CliMountPatch,
) {
    if existing_args
        .iter()
        .any(|a| a.contains("mcp_servers.aiter"))
    {
        return;
    }
    let mcp_args: Vec<String> = build_mcp_args(input.window_label, input.pane_id)
        .into_iter()
        .map(|a| escape_toml_basic_string(&a))
        .collect();
    let mut env_entries: Vec<(String, String)> = build_forwarded_omni_env(input.req_env)
        .into_iter()
        .collect();
    env_entries.sort_by(|a, b| a.0.cmp(&b.0));
    let env_kvs: Vec<String> = env_entries
        .into_iter()
        .map(|(k, v)| format!("{k}={}", escape_toml_basic_string(&v)))
        .collect();

    let override_expr = format!(
        "mcp_servers.aiter={{command={},args=[{}],env={{{}}}}}",
        escape_toml_basic_string(&mcp_bin.to_string_lossy()),
        mcp_args.join(","),
        env_kvs.join(","),
    );
    patch.extra_args.push("-c".to_string());
    patch.extra_args.push(override_expr);
}

fn has_non_empty_env(
    req_env: Option<&HashMap<String, String>>,
    base_env: &HashMap<String, String>,
    key: &str,
) -> bool {
    let in_req = req_env
        .and_then(|m| m.get(key))
        .is_some_and(|v| !v.trim().is_empty());
    let in_base = base_env.get(key).is_some_and(|v| !v.trim().is_empty());
    in_req || in_base
}

fn mount_opencode(input: &CliMountInput<'_>, mcp_bin: &Path, patch: &mut CliMountPatch) {
    if has_non_empty_env(input.req_env, input.base_env, "OPENCODE_CONFIG_CONTENT") {
        return;
    }
    let mut command = vec![mcp_bin.to_string_lossy().to_string()];
    command.extend(build_mcp_args(input.window_label, input.pane_id));
    let payload = json!({
        "mcp": {
            "aiter": {
                "type": "local",
                "command": command,
                "environment": build_forwarded_omni_env(input.req_env),
            }
        }
    });
    if let Ok(serialized) = serde_json::to_string(&payload) {
        patch
            .extra_env
            .insert("OPENCODE_CONFIG_CONTENT".to_string(), serialized);
    }
}

fn mount_aider(input: &CliMountInput<'_>, existing_args: &[String], patch: &mut CliMountPatch) {
    if existing_args
        .iter()
        .any(|arg| arg.contains(AIDER_BRIEF_FILENAME))
    {
        return;
    }
    let brief_path = omni_configs_dir(input.temp_root).join(AIDER_BRIEF_FILENAME);
    let already_matches = fs::symlink_metadata(&brief_path).is_ok_and(|m| m.file_type().is_file())
        && fs::read_to_string(&brief_path).ok().as_deref() == Some(AIDER_BRIEF_CONTENT);
    let ready = if already_matches {
        true
    } else {
        if fs::symlink_metadata(&brief_path).is_ok_and(|m| m.file_type().is_symlink()) {
            let _ = fs::remove_file(&brief_path);
        }
        write_private_file_atomic(&brief_path, AIDER_BRIEF_CONTENT).is_ok()
    };
    if ready {
        patch.extra_args.push("--read".to_string());
        patch
            .extra_args
            .push(brief_path.to_string_lossy().to_string());
    }
}

#[must_use]
pub fn prepare_omni_cli_mount(
    input: &CliMountInput<'_>,
    existing_args: &[String],
) -> CliMountPatch {
    let mut patch = CliMountPatch::default();
    let preset = input.preset_id.unwrap_or("").trim().to_ascii_lowercase();

    if is_target_cli(&preset, input.command, "aider", "aider") {
        mount_aider(input, existing_args, &mut patch);
        return patch;
    }

    if is_target_cli(&preset, input.command, "antigravity", "agy") {
        if input.mcp_bin.is_some() {
            patch.trigger_agy_sync = true;
        }
        return patch;
    }

    let Some(mcp_bin) = input.mcp_bin else {
        return patch;
    };

    if is_target_cli(&preset, input.command, "claude", "claude") {
        mount_claude(input, existing_args, mcp_bin, &mut patch);
    } else if is_target_cli(&preset, input.command, "codex", "codex") {
        mount_codex(input, existing_args, mcp_bin, &mut patch);
    } else if is_target_cli(&preset, input.command, "opencode", "opencode") {
        mount_opencode(input, mcp_bin, &mut patch);
    }

    patch
}

fn agy_output_mentions_aiter(raw: &str) -> bool {
    raw.lines().any(|line| {
        line.split(|ch: char| !ch.is_ascii_alphanumeric() && ch != '-' && ch != '_')
            .any(|tok| tok.eq_ignore_ascii_case("aiter"))
    })
}

pub(crate) fn sync_agy_mcp_blocking(agy_bin: &str, mcp_bin: &Path, path_env: Option<&str>) {
    let mut list_cmd = background_command(agy_bin);
    list_cmd.args(["mcp", "list"]).stderr(Stdio::null());
    if let Some(path) = path_env {
        list_cmd.env("PATH", path);
    }
    if let Ok(out) = list_cmd.output() {
        if out.status.success() {
            let text = String::from_utf8_lossy(&out.stdout);
            if agy_output_mentions_aiter(&text) {
                return;
            }
        }
    }

    let mut add_cmd = background_command(agy_bin);
    add_cmd
        .args(["mcp", "add", "aiter", &mcp_bin.to_string_lossy()])
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(path) = path_env {
        add_cmd.env("PATH", path);
    }
    let _ = add_cmd.status();
}

pub fn spawn_agy_mcp_sync_once(agy_bin: String, mcp_bin: PathBuf, path_env: Option<String>) {
    if AGY_MCP_SYNC_STARTED.swap(true, Ordering::AcqRel) {
        return;
    }
    std::thread::spawn(move || {
        sync_agy_mcp_blocking(&agy_bin, &mcp_bin, path_env.as_deref());
    });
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
        if !(name.starts_with("claude-mcp-")
            && Path::new(name)
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("json")))
        {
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
