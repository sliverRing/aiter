use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};

use super::shell_integration::PreparedShellLaunch;

pub const RUN_PTY_COMMAND: &str = "--run-pty-command";
const ARGV_ENV_PREFIX: &str = "AITER_PTY_ARGV_";
const RUNNER_ENV: &str = "AITER_PTY_RUNNER";
const CMD_PROMPT_SUFFIX: &str = "prompt $E]9;9;$P$E\\$P$G";
const PWSH_ENV_INIT: &str = "if ($env:AITER_EXTRA_PATH_DIR) { $env:PATH = $env:AITER_EXTRA_PATH_DIR + ';' + $env:PATH }; if ($env:AITER_OMNI_BIN_DIR) { $env:PATH = $env:AITER_OMNI_BIN_DIR + ';' + $env:PATH }; if ($env:AITER_COLORFGBG -and -not $env:COLORFGBG) { $env:COLORFGBG = $env:AITER_COLORFGBG }";
const PWSH_PROMPT_INIT: &str = "$script:__aiterPrompt = $function:prompt; function global:prompt { $ok = $?; $c = if ($ok) { 0 } elseif ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) { $LASTEXITCODE } else { 1 }; $e = [char]27; $b = [char]7; $p = (Get-Location).ProviderPath; [Console]::Write($e + ']133;D;' + $c + $b + $e + ']9;9;' + $p + $b + $e + ']133;A' + $b); $o = if ($script:__aiterPrompt) { & $script:__aiterPrompt } else { 'PS ' + $p + '> ' }; $o + $e + ']133;B' + $b }; if (Test-Path Function:\\PSConsoleHostReadLine) { $script:__aiterReadLine = $function:PSConsoleHostReadLine; function global:PSConsoleHostReadLine { $line = & $script:__aiterReadLine; if ($line -and $line.Trim().Length -gt 0) { $e = [char]27; $b = [char]7; [Console]::Write($e + ']133;C;cmdline_url=' + [Uri]::EscapeDataString($line) + $b) }; $line } }";

#[derive(Clone, Copy)]
pub enum WindowsShell {
    Cmd,
    PowerShell,
}

impl WindowsShell {
    pub(super) fn from_name(name: &str) -> Option<Self> {
        if name.eq_ignore_ascii_case("cmd") {
            Some(Self::Cmd)
        } else if name.eq_ignore_ascii_case("powershell") || name.eq_ignore_ascii_case("pwsh") {
            Some(Self::PowerShell)
        } else {
            None
        }
    }

    pub(super) fn prepare(
        self,
        program: Option<&str>,
        args: &[String],
    ) -> io::Result<PreparedShellLaunch> {
        let Some(program) = program else {
            return Ok(self.prepare_interactive());
        };
        Ok(self.prepare_cli(program, args, &runner_path()?))
    }

    #[must_use]
    pub fn prepare_interactive(self) -> PreparedShellLaunch {
        let argv = match self {
            Self::Cmd => vec!["/v:off".into(), "/k".into(), CMD_PROMPT_SUFFIX.into()],
            Self::PowerShell => vec![
                "-NoLogo".into(),
                "-NoExit".into(),
                "-Command".into(),
                format!("{PWSH_ENV_INIT}; {PWSH_PROMPT_INIT}"),
            ],
        };
        PreparedShellLaunch {
            argv,
            extra_env: HashMap::new(),
        }
    }

    pub fn prepare_cli(self, program: &str, args: &[String], runner: &Path) -> PreparedShellLaunch {
        let mut extra_env = command_payload(program, args);
        let mut keys: Vec<_> = extra_env.keys().cloned().collect();
        let count = keys.len();
        let runner = dunce::simplified(runner).to_string_lossy();
        keys.push(RUNNER_ENV.to_owned());
        // Keep user arguments out of both the shell grammar and portable-pty's
        // Windows command-line quoting. Only this fixed bootstrap is interpreted.
        let shell_args = match self {
            Self::Cmd => {
                extra_env.insert(RUNNER_ENV.into(), format!("\"{runner}\""));
                let cleanup = keys.join("=&set ");
                vec![
                    "/v:off".into(),
                    "/k".into(),
                    format!(
                        "%{RUNNER_ENV}% {RUN_PTY_COMMAND} {count}&set {cleanup}=&{CMD_PROMPT_SUFFIX}"
                    ),
                ]
            }
            Self::PowerShell => {
                extra_env.insert(RUNNER_ENV.into(), runner.into_owned());
                let cleanup = keys.join(",Env:");
                vec![
                    "-NoLogo".into(),
                    "-NoExit".into(),
                    "-Command".into(),
                    format!(
                        "{PWSH_ENV_INIT}; try {{ & $env:{RUNNER_ENV} {RUN_PTY_COMMAND} {count} }} finally {{ Remove-Item Env:{cleanup}; {PWSH_PROMPT_INIT} }}"
                    ),
                ]
            }
        };
        PreparedShellLaunch {
            argv: shell_args,
            extra_env,
        }
    }
}

fn runner_path() -> io::Result<PathBuf> {
    let app = std::env::current_exe()?;
    // The development executable has a console subsystem. Packaged builds ship
    // a console sidecar so the shell waits for the foreground CLI.
    Ok(
        if cfg!(debug_assertions)
            && app
                .file_stem()
                .is_some_and(|s| s.eq_ignore_ascii_case("aiter"))
        {
            app
        } else {
            app.with_file_name("aiter-ctl.exe")
        },
    )
}

fn command_payload(program: &str, args: &[String]) -> HashMap<String, String> {
    let payload = serde_json::json!([program, args]).to_string();
    let mut rest = payload.as_str();
    let mut extra_env = HashMap::new();

    // CMD drops inherited variables longer than 8191 UTF-16 units. Each
    // UTF-8 byte chunk fits that limit, even after accounting for the name.
    while !rest.is_empty() {
        let (part, tail) = rest.split_at(rest.floor_char_boundary(8000));
        let key = format!("{ARGV_ENV_PREFIX}{}", extra_env.len());
        extra_env.insert(key, part.to_owned());
        rest = tail;
    }
    extra_env
}

#[cfg(windows)]
pub(super) fn prepare_bash_cli(
    program: &str,
    args: &[String],
    bash_init: &Path,
) -> io::Result<PreparedShellLaunch> {
    Ok(prepare_bash_cli_with_runner(
        program,
        args,
        bash_init,
        &runner_path()?,
    ))
}

pub fn prepare_bash_cli_with_runner(
    program: &str,
    args: &[String],
    bash_init: &Path,
    runner: &Path,
) -> PreparedShellLaunch {
    let mut extra_env = command_payload(program, args);
    let keys: Vec<_> = extra_env.keys().cloned().collect();
    let count = keys.len();
    let runner_str = dunce::simplified(runner).to_string_lossy().into_owned();
    let bash_init_posix = dunce::simplified(bash_init)
        .to_string_lossy()
        .replace('\\', "/");
    extra_env.insert(RUNNER_ENV.into(), runner_str);
    extra_env.insert("CHERE_INVOKING".into(), "1".into());
    extra_env.insert("MSYS2_PATH_TYPE".into(), "inherit".into());

    let mut unset_vars = keys.join(" ");
    if !unset_vars.is_empty() {
        unset_vars.push(' ');
    }
    let script = format!(
        "if [ -n \"${{AITER_WIN_TEMP:-}}\" ]; then export TEMP=\"$AITER_WIN_TEMP\"; fi; \
         if [ -n \"${{AITER_WIN_TMP:-}}\" ]; then export TMP=\"$AITER_WIN_TMP\"; fi; \
         if [ -n \"${{AITER_EXTRA_PATH_DIR:-}}\" ]; then \
           __aiter_extra=\"$AITER_EXTRA_PATH_DIR\"; \
           if command -v cygpath >/dev/null 2>&1; then __aiter_extra=$(cygpath -u \"$__aiter_extra\"); fi; \
           export PATH=\"$__aiter_extra:$PATH\"; \
           unset __aiter_extra; \
         fi; \
         if [ -n \"${{AITER_OMNI_BIN_DIR:-}}\" ]; then \
           __aiter_omni=\"$AITER_OMNI_BIN_DIR\"; \
           if command -v cygpath >/dev/null 2>&1; then __aiter_omni=$(cygpath -u \"$__aiter_omni\"); fi; \
           export PATH=\"$__aiter_omni:$PATH\"; \
           unset __aiter_omni; \
         fi; \
         if [ -n \"${{AITER_COLORFGBG:-}}\" ]; then export COLORFGBG=\"$AITER_COLORFGBG\"; fi; \
         MSYS_NO_PATHCONV=1 \"$AITER_PTY_RUNNER\" {RUN_PTY_COMMAND} {count}; \
         unset {unset_vars}{RUNNER_ENV} AITER_SHELL_INTEGRATION_LOADED; \
         exec \"$0\" --rcfile {} -i",
        super::shell_integration::shell_quote(&bash_init_posix)
    );
    PreparedShellLaunch {
        argv: vec!["--norc".into(), "-c".into(), script],
        extra_env,
    }
}

pub(crate) fn resolve_npm_cmd_node_entrypoint(
    cmd_path: &Path,
    path_env: &str,
) -> Option<(PathBuf, PathBuf)> {
    let ext = cmd_path.extension()?.to_str()?;
    if !ext.eq_ignore_ascii_case("cmd") && !ext.eq_ignore_ascii_case("bat") {
        return None;
    }
    let meta = std::fs::metadata(cmd_path).ok()?;
    if meta.len() > 8192 {
        return None;
    }
    let raw = std::fs::read_to_string(cmd_path).ok()?;
    let cmd_dir = cmd_path.parent()?;

    let mut script_target: Option<PathBuf> = None;
    for line in raw.lines() {
        let mut cursor = line;
        while let Some(pos) = cursor.find('%') {
            let tail = &cursor[pos..];
            let rest = if tail
                .get(..5)
                .is_some_and(|s| s.eq_ignore_ascii_case("%dp0%") || s.eq_ignore_ascii_case("%~dp0"))
            {
                &tail[5..]
            } else {
                cursor = &tail[1..];
                continue;
            };
            let token = rest
                .split(['"', '\r', '\n'])
                .next()
                .unwrap_or("")
                .trim()
                .trim_start_matches(['\\', '/']);
            let is_js_entry = Path::new(token)
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| {
                    e.eq_ignore_ascii_case("js")
                        || e.eq_ignore_ascii_case("mjs")
                        || e.eq_ignore_ascii_case("cjs")
                });
            if is_js_entry {
                let normalized_rel = if cfg!(windows) {
                    token.to_string()
                } else {
                    token.replace('\\', "/")
                };
                let candidate = cmd_dir.join(normalized_rel);
                if candidate.is_file() {
                    script_target = Some(candidate);
                    break;
                }
            }
            cursor = rest;
        }
        if script_target.is_some() {
            break;
        }
    }
    let script_path = script_target?;
    let node_bin = [cmd_dir.join("node.exe"), cmd_dir.join("node")]
        .into_iter()
        .find(|p| super::env_probe::executable_at(p).is_some())
        .or_else(|| super::env_probe::find_executable_in_path("node", path_env))?;
    Some((node_bin, script_path))
}

#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub(crate) fn merge_env_case_insensitive<'a>(
    layers: impl IntoIterator<Item = (&'a str, &'a str)>,
) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    let mut idx_by_lower: HashMap<String, usize> = HashMap::new();
    for (k, v) in layers {
        let lower = k.to_ascii_lowercase();
        if let Some(&idx) = idx_by_lower.get(&lower) {
            if let Some(slot) = out.get_mut(idx) {
                slot.1 = v.to_string();
            }
        } else {
            idx_by_lower.insert(lower, out.len());
            out.push((k.to_string(), v.to_string()));
        }
    }
    out
}

#[cfg(windows)]
pub(super) fn installer_launch(
    program: &Path,
    installer_args: &[String],
) -> io::Result<(PathBuf, PreparedShellLaunch)> {
    let extra_env = command_payload(&program.to_string_lossy(), installer_args);
    let argv = vec![RUN_PTY_COMMAND.to_owned(), extra_env.len().to_string()];
    Ok((runner_path()?, PreparedShellLaunch { argv, extra_env }))
}

#[cfg(windows)]
pub fn run_pty_command() -> i32 {
    use std::io::Write;

    let code = match run_foreground() {
        Ok(status) => status.code().unwrap_or(1),
        Err(err) => {
            eprintln!("Aiter: {err}");
            1
        }
    };
    // Keep the wrapping ConPTY shell alive; announce the wrapped CLI exit so
    // auto-resume can degrade without waiting for a full PTY exit (CLI-UX-01).
    print!("\x1b]1337;AiterCliExit={code}\x07");
    let _ = std::io::stdout().flush();
    code
}

#[cfg(windows)]
fn apply_clean_windows_temp(
    command: &mut std::process::Command,
    var_name: &str,
    fallback_var: &str,
) {
    let current = std::env::var(var_name).ok();
    let needs_restore = current
        .as_deref()
        .map(str::trim)
        .is_none_or(|v| v.is_empty() || v.starts_with('/'));
    if !needs_restore {
        return;
    }
    let restored = std::env::var(fallback_var)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty() && !v.starts_with('/'))
        .unwrap_or_else(|| {
            dunce::simplified(&std::env::temp_dir())
                .to_string_lossy()
                .into_owned()
        });
    command.env(var_name, restored);
}

#[cfg(windows)]
fn run_foreground() -> io::Result<std::process::ExitStatus> {
    use std::process::Command;

    let count: usize = std::env::args()
        .nth(2)
        .unwrap_or_default()
        .parse()
        .map_err(io::Error::other)?;
    let mut payload = String::new();
    let keys = (0..count).map(|index| format!("{ARGV_ENV_PREFIX}{index}"));
    for key in keys.clone() {
        payload.push_str(&std::env::var(&key).map_err(io::Error::other)?);
    }
    let (program, args): (String, Vec<String>) = serde_json::from_str(&payload)?;
    let path = std::env::var("PATH").unwrap_or_default();
    let bin = super::env_probe::find_executable_in_path(&program, &path).ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::NotFound,
            format!("Command not found: {program}"),
        )
    })?;
    // The CLI receives console interrupts too. Keep waiting if it handles one
    // without exiting, so the shell cannot steal its input.
    let _ctrl_c = tokio::signal::windows::ctrl_c()?;
    let _ctrl_break = tokio::signal::windows::ctrl_break()?;
    let mut command =
        if let Some((node_bin, script_path)) = resolve_npm_cmd_node_entrypoint(&bin, &path) {
            let mut cmd = Command::new(dunce::simplified(&node_bin));
            cmd.arg(dunce::simplified(&script_path));
            cmd
        } else {
            Command::new(dunce::simplified(&bin))
        };
    for key in keys {
        command.env_remove(key);
    }
    apply_clean_windows_temp(&mut command, "TEMP", "AITER_WIN_TEMP");
    apply_clean_windows_temp(&mut command, "TMP", "AITER_WIN_TMP");
    command
        .args(args)
        .env_remove(RUNNER_ENV)
        .env_remove("MSYS_NO_PATHCONV")
        .status()
}

#[cfg(test)]
mod tests {
    use super::resolve_npm_cmd_node_entrypoint;
    use std::fs;

    #[test]
    fn resolves_npm_cmd_node_entrypoint_and_skips_plain_batch() -> std::io::Result<()> {
        let tmp = tempfile::tempdir()?;
        let npm_dir = tmp.path();
        let node_bin = npm_dir.join(if cfg!(windows) { "node.exe" } else { "node" });
        fs::write(&node_bin, "#!/bin/sh\n")?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&node_bin, fs::Permissions::from_mode(0o755))?;
        }
        let target_js = npm_dir
            .join("node_modules")
            .join("@anthropic-ai")
            .join("claude-code")
            .join("cli.js");
        fs::create_dir_all(
            target_js
                .parent()
                .ok_or_else(|| std::io::Error::other("no parent"))?,
        )?;
        fs::write(&target_js, "console.log('ok');\n")?;

        let cmd_shim = npm_dir.join("claude.cmd");
        fs::write(
            &cmd_shim,
            "@ECHO off\r\n\"%_prog%\"  \"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js\" %*\r\n",
        )?;
        let resolved = resolve_npm_cmd_node_entrypoint(&cmd_shim, "");
        assert_eq!(resolved, Some((node_bin, target_js)));

        let plain_bat = npm_dir.join("custom.cmd");
        fs::write(&plain_bat, "@ECHO off\r\necho hello\r\n")?;
        assert_eq!(resolve_npm_cmd_node_entrypoint(&plain_bat, ""), None);
        Ok(())
    }

    #[test]
    fn windows_interactive_and_cli_shells_inject_osc_and_env_without_quotes() {
        use super::WindowsShell;
        use std::path::Path;

        for kind in [WindowsShell::Cmd, WindowsShell::PowerShell] {
            let interactive = kind.prepare_interactive();
            let cli = kind.prepare_cli(
                "claude",
                &["--resume".into()],
                Path::new(r"C:\Aiter\aiter-ctl.exe"),
            );
            for launch in [interactive, cli] {
                let script = launch.argv.last().cloned().unwrap_or_default();
                match kind {
                    WindowsShell::Cmd => assert!(!script.contains("%PATH%")),
                    WindowsShell::PowerShell => {
                        assert!(script.contains("AITER_EXTRA_PATH_DIR"));
                        assert!(script.contains("AITER_COLORFGBG"));
                        assert!(script.contains("133;C;cmdline_url="));
                        assert!(script.contains("PSConsoleHostReadLine"));
                    }
                }
                assert!(script.contains("9;9;"));
                assert!(!script.contains('"'));
            }
        }
    }

    #[test]
    fn merges_windows_env_keys_case_insensitively_without_duplicates() {
        let merged = super::merge_env_case_insensitive([
            ("Path", r"C:\Windows\System32"),
            ("Temp", r"C:\Temp"),
            ("PATH", r"C:\Users\alice\bin;C:\Windows\System32"),
            ("TEMP", r"D:\Tmp"),
            ("FOO", "bar"),
        ]);
        assert_eq!(
            merged,
            vec![
                (
                    "Path".to_string(),
                    r"C:\Users\alice\bin;C:\Windows\System32".to_string()
                ),
                ("Temp".to_string(), r"D:\Tmp".to_string()),
                ("FOO".to_string(), "bar".to_string()),
            ]
        );
    }
}
