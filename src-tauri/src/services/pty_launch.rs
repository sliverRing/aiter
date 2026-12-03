use std::collections::HashMap;
use std::path::{Path, PathBuf};

use portable_pty::CommandBuilder;
use uuid::Uuid;

use crate::contracts::PtySpawnRequest;
use crate::services::omni::cli_mount::{
    ensure_agy_mcp_synced_once, prepare_omni_cli_mount, CliMountInput,
};
use crate::services::omni::runtime_shims::{prepend_dir_to_path_pairs, resolve_sidecar_binary};
use crate::services::pty_runner::build_shell_argv;
use crate::services::shell_integration::{
    prepare_shell_integration_with_command, PreparedShellLaunch,
};

pub(crate) struct PreparedCliHooks {
    pub args: Vec<String>,
    pub extra_env: HashMap<String, String>,
    pub assigned_session_id: Option<String>,
    pub temp_files: Vec<PathBuf>,
}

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

fn apply_omni_mount_hooks(
    req: &PtySpawnRequest,
    pty_id: &str,
    base_env: &HashMap<String, String>,
    temp_root: &Path,
    args: &mut Vec<String>,
    extra_env: &mut HashMap<String, String>,
    temp_files: &mut Vec<PathBuf>,
) {
    let auto_mount = req
        .env
        .as_ref()
        .and_then(|env| env.get("AITER_OMNI_AUTO_MOUNT"))
        .is_some_and(|val| val == "1");
    if !auto_mount {
        return;
    }
    let mcp_bin = resolve_sidecar_binary("aiter-mcp");
    let patch = prepare_omni_cli_mount(
        &CliMountInput {
            pty_id,
            preset_id: req.preset_id.as_deref(),
            command: req.command.as_deref(),
            window_label: &req.window_label,
            pane_id: req.pane_id.as_deref(),
            req_env: req.env.as_ref(),
            base_env,
            mcp_bin: mcp_bin.as_deref(),
            temp_root,
        },
        args,
    );
    let mut mount_args = patch.extra_args;
    if !mount_args.is_empty() {
        mount_args.extend(std::mem::take(args));
        *args = mount_args;
    }
    extra_env.extend(patch.extra_env);
    temp_files.extend(patch.temp_files);
    if patch.trigger_agy_sync {
        if let Some(mcp_path) = mcp_bin {
            let agy_bin = req
                .command
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("agy")
                .to_string();
            let path_env = req
                .env
                .as_ref()
                .and_then(|e| e.get("PATH"))
                .or_else(|| base_env.get("PATH"))
                .cloned();
            ensure_agy_mcp_synced_once(&agy_bin, &mcp_path, path_env.as_deref());
        }
    }
}

pub(crate) fn prepare_cli_session_hooks(
    req: &PtySpawnRequest,
    pty_id: &str,
    base_env: &HashMap<String, String>,
    temp_root: &Path,
) -> PreparedCliHooks {
    let mut args = req.args.clone().unwrap_or_default();
    let mut extra_env = HashMap::new();
    let mut assigned_session_id = None;
    let mut temp_files = Vec::new();
    if req.ssh_host_id.is_some() || req.install_recipe_id.is_some() {
        return PreparedCliHooks {
            args,
            extra_env,
            assigned_session_id,
            temp_files,
        };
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
            if let Some(log_path) = agy_log_path_for_pty(temp_root, pty_id) {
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
                temp_files.push(log_path);
            }
        }
    } else if preset == "claude" || matches_cli_binary_name(req.command.as_deref(), "claude") {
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
            assigned_session_id = Some(assigned);
        }
    }

    apply_omni_mount_hooks(
        req,
        pty_id,
        base_env,
        temp_root,
        &mut args,
        &mut extra_env,
        &mut temp_files,
    );

    PreparedCliHooks {
        args,
        extra_env,
        assigned_session_id,
        temp_files,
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

fn apply_omni_env_pairs(
    env_pairs: &mut Vec<(String, String)>,
    req: &PtySpawnRequest,
    extra_hook_env: &HashMap<String, String>,
) {
    for (k, v) in extra_hook_env {
        env_pairs.push((k.clone(), v.clone()));
    }
    if req.ssh_host_id.is_none() && req.install_recipe_id.is_none() {
        if let Some(bin_dir) = req
            .env
            .as_ref()
            .and_then(|env| env.get("AITER_OMNI_BIN_DIR"))
            .filter(|dir| !dir.trim().is_empty())
        {
            prepend_dir_to_path_pairs(env_pairs, Path::new(bin_dir));
        }
    } else {
        env_pairs.retain(|(k, _)| {
            !matches!(
                k.as_str(),
                "AITER_CTL_SOCKET"
                    | "AITER_CTL_TOKEN"
                    | "AITER_OMNI_HTTP_URL"
                    | "AITER_OMNI_BIN_DIR"
                    | "AITER_IDE_BRIDGE_URL"
                    | "AITER_IDE_BRIDGE_TOKEN"
            )
        });
    }
    env_pairs.retain(|(k, _)| k != "AITER_OMNI_AUTO_MOUNT");
}

#[cfg(test)]
pub(crate) fn build_spawn_command(
    integration_dir: &Path,
    shell: &str,
    env_map: &HashMap<String, String>,
    req: &PtySpawnRequest,
    resolved_cwd: &Path,
    effective_args: &[String],
) -> std::io::Result<CommandBuilder> {
    let empty_hooks = HashMap::new();
    build_spawn_command_with_hooks(
        integration_dir,
        shell,
        env_map,
        req,
        resolved_cwd,
        effective_args,
        &empty_hooks,
    )
}

pub(crate) fn build_spawn_command_with_hooks(
    integration_dir: &Path,
    shell: &str,
    env_map: &HashMap<String, String>,
    req: &PtySpawnRequest,
    resolved_cwd: &Path,
    effective_args: &[String],
    extra_hook_env: &HashMap<String, String>,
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
    apply_omni_env_pairs(&mut env_pairs, req, extra_hook_env);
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

pub fn agy_log_dir(temp_root: &Path) -> PathBuf {
    temp_root.join("aiter-agy-logs")
}

pub fn agy_log_path_for_pty(temp_root: &Path, pty_id: &str) -> Option<PathBuf> {
    let clean = pty_id.trim();
    if clean.is_empty()
        || !clean
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return None;
    }
    Some(agy_log_dir(temp_root).join(format!("{clean}.log")))
}

pub fn cleanup_stale_agy_logs(temp_root: &Path, max_age: std::time::Duration) {
    let dir = agy_log_dir(temp_root);
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return;
    };
    let now = std::time::SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("log") {
            continue;
        }
        let stale = std::fs::metadata(&path)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|mtime| now.duration_since(mtime).ok())
            .is_some_and(|age| age > max_age);
        if stale {
            let _ = std::fs::remove_file(&path);
        }
    }
}
