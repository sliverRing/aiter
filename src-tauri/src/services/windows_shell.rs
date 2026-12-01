use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};

use super::shell_integration::PreparedShellLaunch;

pub const RUN_PTY_COMMAND: &str = "--run-pty-command";
const ARGV_ENV_PREFIX: &str = "AITER_PTY_ARGV_";
const RUNNER_ENV: &str = "AITER_PTY_RUNNER";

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
            return Ok(PreparedShellLaunch {
                argv: Vec::new(),
                extra_env: HashMap::new(),
            });
        };
        Ok(self.prepare_cli(program, args, &runner_path()?))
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
                let bootstrap =
                    format!("/v:off /k %{RUNNER_ENV}% {RUN_PTY_COMMAND} {count}&set {cleanup}=");
                bootstrap
                    .split_ascii_whitespace()
                    .map(str::to_owned)
                    .collect()
            }
            Self::PowerShell => {
                extra_env.insert(RUNNER_ENV.into(), runner.into_owned());
                let cleanup = keys.join(",Env:");
                vec!["-NoExit".into(), "-Command".into(), format!(
                    "try {{ & $env:{RUNNER_ENV} {RUN_PTY_COMMAND} {count} }} finally {{ Remove-Item Env:{cleanup} }}"
                )]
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
        "if [ -n \"${{AITER_EXTRA_PATH_DIR:-}}\" ]; then \
           __aiter_extra=\"$AITER_EXTRA_PATH_DIR\"; \
           if command -v cygpath >/dev/null 2>&1; then __aiter_extra=$(cygpath -u \"$__aiter_extra\"); fi; \
           export PATH=\"$__aiter_extra:$PATH\"; \
           unset __aiter_extra; \
         fi; \
         if [ -n \"${{AITER_COLORFGBG:-}}\" ]; then export COLORFGBG=\"$AITER_COLORFGBG\"; fi; \
         MSYS_NO_PATHCONV=1 \"$AITER_PTY_RUNNER\" {RUN_PTY_COMMAND} {count}; \
         unset {unset_vars}{RUNNER_ENV} AITER_SHELL_INTEGRATION_LOADED; \
         exec \"$0\" --rcfile {} -i",
        super::shell_integration::shell_quote(&bash_init_posix)
    );
    PreparedShellLaunch {
        argv: vec!["-i".into(), "-c".into(), script],
        extra_env,
    }
}

#[cfg(windows)]
pub(super) fn installer_launch(
    program: &Path,
    args: &[String],
) -> io::Result<(PathBuf, PreparedShellLaunch)> {
    let extra_env = command_payload(&program.to_string_lossy(), args);
    let argv = vec![RUN_PTY_COMMAND.to_owned(), extra_env.len().to_string()];
    Ok((runner_path()?, PreparedShellLaunch { argv, extra_env }))
}

#[cfg(windows)]
pub fn run_pty_command() -> i32 {
    match run_foreground() {
        Ok(status) => status.code().unwrap_or(1),
        Err(err) => {
            eprintln!("Aiter: {err}");
            1
        }
    }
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
    let mut command = Command::new(dunce::simplified(&bin));
    for key in keys {
        command.env_remove(key);
    }
    command.args(args).env_remove(RUNNER_ENV).status()
}
