use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

static SI_TMP_SEQ: AtomicU64 = AtomicU64::new(0);
static SI_WRITE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreparedShellLaunch {
    pub argv: Vec<String>,
    pub extra_env: HashMap<String, String>,
}

// Upstream v0.7.1 (e52ee8ca55bcc56a17c828767a3f98f22a68d4eb), including its MIT notice.
const ZSH_AUTOSUGGESTIONS: &str = include_str!("../../vendor/zsh-autosuggestions.zsh");

const ZSH_STARTUP_SCRIPT: &str = r#"# Aiter shell integration bootstrap (@startup@)
__aiter_si_zdotdir="$ZDOTDIR"
if [[ -n "${AITER_ORIG_ZDOTDIR+x}" ]]; then
  export ZDOTDIR="$AITER_ORIG_ZDOTDIR"
else
  unset ZDOTDIR
fi
__aiter_user_rc="${ZDOTDIR:-$HOME}/@startup@"
if [[ "$__aiter_user_rc" != "$__aiter_si_zdotdir/@startup@" && -r "$__aiter_user_rc" ]]; then
  source "$__aiter_user_rc"
fi
if [[ -n "${ZDOTDIR:-}" ]]; then
  export AITER_ORIG_ZDOTDIR="$ZDOTDIR"
else
  unset AITER_ORIG_ZDOTDIR
fi
export ZDOTDIR="$__aiter_si_zdotdir"
unset __aiter_si_zdotdir __aiter_user_rc
"#;

const ZSH_RC_SCRIPT: &str = r#"# Aiter shell integration (.zshrc)
__aiter_integration_dir="$ZDOTDIR"
if [[ -n "${AITER_ORIG_ZDOTDIR+x}" ]]; then
  export ZDOTDIR="$AITER_ORIG_ZDOTDIR"
  unset AITER_ORIG_ZDOTDIR
else
  unset ZDOTDIR
fi
__aiter_user_zdotdir="${ZDOTDIR:-$HOME}"
# macOS /etc/zshrc selected its default history file before ZDOTDIR was restored.
if [[ "${HISTFILE-}" == "$__aiter_integration_dir/.zsh_history" ]]; then
  HISTFILE="$__aiter_user_zdotdir/.zsh_history"
fi
if [[ -r "$__aiter_user_zdotdir/.zshrc" ]]; then
  source "$__aiter_user_zdotdir/.zshrc"
fi
unset __aiter_user_zdotdir

if [[ -o zle && -z ${ZSH_EXECUTION_STRING+x} ]] && (( ! ${+functions[_zsh_autosuggest_start]} )); then
  source "$__aiter_integration_dir/zsh-autosuggestions.zsh"
fi
unset __aiter_integration_dir

if [[ -n "${AITER_EXTRA_PATH_DIR:-}" ]]; then
  case ":$PATH:" in
    *":$AITER_EXTRA_PATH_DIR:"*) ;;
    *) export PATH="$AITER_EXTRA_PATH_DIR:$PATH" ;;
  esac
fi
if [[ -n "${AITER_OMNI_BIN_DIR:-}" ]]; then
  case ":$PATH:" in
    *":$AITER_OMNI_BIN_DIR:"*) ;;
    *) export PATH="$AITER_OMNI_BIN_DIR:$PATH" ;;
  esac
fi
if [[ -n "${AITER_COLORFGBG:-}" ]]; then
  export COLORFGBG="$AITER_COLORFGBG"
fi

if [[ -z "${AITER_SHELL_INTEGRATION_LOADED:-}" && -o interactive ]]; then
  export AITER_SHELL_INTEGRATION_LOADED=1
  typeset -g __aiter_in_cmd=0

  __aiter_urlencode() {
    emulate -L zsh
    local str="$1"
    local LC_ALL=C
    local out="" byte="" hex=""
    local -i i=1 len=${#str}
    while (( i <= len )); do
      byte="${str[i]}"
      case "$byte" in
        [a-zA-Z0-9._~/-]) out+="$byte" ;;
        *)
          printf -v hex '%02X' "'$byte" 2>/dev/null || hex="3F"
          out+="%${hex}"
          ;;
      esac
      (( i++ ))
    done
    REPLY="$out"
  }

  __aiter_precmd() {
    local exit_code=$?
    if (( __aiter_in_cmd )); then
      __aiter_in_cmd=0
      printf '\e]133;D;%d\a' "$exit_code"
    fi
    __aiter_urlencode "$PWD"
    printf '\e]7;file://%s%s\a' "${HOST:-localhost}" "$REPLY"
    printf '\e]133;A\a'
    if [[ "${PROMPT:-}" != *'133;B'* ]]; then
      PROMPT="${PROMPT:-}"$'%{\e]133;B\a%}'
    fi
  }

  __aiter_preexec() {
    __aiter_in_cmd=1
    local raw="${1[1,512]}"
    __aiter_urlencode "$raw"
    printf '\e]133;C;cmdline_url=%s\a' "$REPLY"
  }

  autoload -Uz add-zsh-hook
  add-zsh-hook precmd __aiter_precmd
  add-zsh-hook preexec __aiter_preexec
fi
"#;

const ZSH_LOGIN_SCRIPT: &str = r#"# Aiter shell integration bootstrap (.zlogin)
__aiter_user_zdotdir="${AITER_ORIG_ZDOTDIR:-${ZDOTDIR:-$HOME}}"
if [[ -r "$__aiter_user_zdotdir/.zlogin" ]]; then
  source "$__aiter_user_zdotdir/.zlogin"
fi
unset __aiter_user_zdotdir
"#;

const BASH_INIT_SCRIPT: &str = r#"# Aiter shell integration (bash)
[ -r /etc/profile ] && source /etc/profile
if [ -r "$HOME/.bash_profile" ]; then
  source "$HOME/.bash_profile"
elif [ -r "$HOME/.bash_login" ]; then
  source "$HOME/.bash_login"
elif [ -r "$HOME/.profile" ]; then
  source "$HOME/.profile"
elif [ -r "$HOME/.bashrc" ]; then
  source "$HOME/.bashrc"
fi

if [ -n "${AITER_WIN_TEMP:-}" ]; then export TEMP="$AITER_WIN_TEMP"; fi
if [ -n "${AITER_WIN_TMP:-}" ]; then export TMP="$AITER_WIN_TMP"; fi

if [ -n "${AITER_EXTRA_PATH_DIR:-}" ]; then
  __aiter_extra_dir="$AITER_EXTRA_PATH_DIR"
  if command -v cygpath >/dev/null 2>&1; then
    __aiter_extra_dir=$(cygpath -u "$__aiter_extra_dir")
  fi
  case ":$PATH:" in
    *":$__aiter_extra_dir:"*) ;;
    *) export PATH="$__aiter_extra_dir:$PATH" ;;
  esac
  unset __aiter_extra_dir
fi
if [ -n "${AITER_OMNI_BIN_DIR:-}" ]; then
  __aiter_omni_dir="$AITER_OMNI_BIN_DIR"
  if command -v cygpath >/dev/null 2>&1; then __aiter_omni_dir=$(cygpath -u "$__aiter_omni_dir"); fi
  case ":$PATH:" in *":$__aiter_omni_dir:"*) ;; *) export PATH="$__aiter_omni_dir:$PATH" ;; esac
  unset __aiter_omni_dir
fi
if [ -n "${AITER_COLORFGBG:-}" ]; then
  export COLORFGBG="$AITER_COLORFGBG"
fi

if [ -z "${AITER_SHELL_INTEGRATION_LOADED:-}" ]; then
  export AITER_SHELL_INTEGRATION_LOADED=1
  __aiter_in_cmd=0
  __aiter_in_prompt=0

  __aiter_urlencode() {
    local old_lc="${LC_ALL-}"
    LC_ALL=C
    local str="$1"
    local out=""
    local i=0
    local len=${#str}
    local ch ord hex
    while [ "$i" -lt "$len" ]; do
      ch="${str:$i:1}"
      case "$ch" in
        [a-zA-Z0-9._~/-]) out="${out}${ch}" ;;
        *)
          printf -v ord '%d' "'$ch" 2>/dev/null || ord=63
          printf -v hex '%02X' "$((ord & 255))"
          out="${out}%${hex}"
          ;;
      esac
      i=$((i + 1))
    done
    if [ -n "$old_lc" ]; then LC_ALL="$old_lc"; else unset LC_ALL; fi
    __AITER_ENC="$out"
  }

  __aiter_precmd_start() {
    local __aiter_rc=$?
    __aiter_in_prompt=1
    if [ "${__aiter_in_cmd:-0}" -eq 1 ]; then
      __aiter_in_cmd=0
      printf '\e]133;D;%s\a' "$__aiter_rc"
    fi
    return "$__aiter_rc"
  }

  __aiter_precmd_end() {
    local __aiter_rc=$?
    local __aiter_cwd="$PWD"
    if [ -n "${MSYSTEM:-}" ] || [ "${OS:-}" = "Windows_NT" ]; then
      case "$__aiter_cwd" in
        /[a-zA-Z]) __aiter_cwd="/${__aiter_cwd:1:1}:/" ;;
        /[a-zA-Z]/*) __aiter_cwd="/${__aiter_cwd:1:1}:${__aiter_cwd:2}" ;;
      esac
    fi
    __aiter_urlencode "$__aiter_cwd"
    printf '\e]7;file://%s%s\a' "${HOSTNAME:-localhost}" "$__AITER_ENC"
    printf '\e]133;A\a'
    case "${PS1:-}" in
      *'133;B'*) ;;
      *) PS1="${PS1:-}\[\e]133;B\a\]" ;;
    esac
    __aiter_in_prompt=0
    return "$__aiter_rc"
  }

  __aiter_preexec() {
    local __aiter_rc=$?
    if [ "${__aiter_in_prompt:-0}" -eq 1 ] || [ -n "${COMP_LINE:-}" ] || [ "${__aiter_in_cmd:-0}" -eq 1 ]; then
      return "$__aiter_rc"
    fi
    case "${BASH_COMMAND:-}" in
      __aiter_precmd_start*|__aiter_precmd_end*) return "$__aiter_rc" ;;
    esac
    __aiter_in_cmd=1
    local src="${1:-${BASH_COMMAND:-}}"
    local raw="${src:0:512}"
    __aiter_urlencode "$raw"
    printf '\e]133;C;cmdline_url=%s\a' "$__AITER_ENC"
    return "$__aiter_rc"
  }

  if declare -p PROMPT_COMMAND 2>/dev/null | grep -q 'declare -a'; then
    PROMPT_COMMAND=(__aiter_precmd_start "${PROMPT_COMMAND[@]}" __aiter_precmd_end)
  elif [ -n "${PROMPT_COMMAND:-}" ]; then
    PROMPT_COMMAND=$'__aiter_precmd_start\n'"${PROMPT_COMMAND}"$'\n__aiter_precmd_end'
  else
    PROMPT_COMMAND=$'__aiter_precmd_start\n__aiter_precmd_end'
  fi
  if declare -F __bp_preexec_invoke_exec >/dev/null 2>&1; then
    preexec_functions+=(__aiter_preexec)
  elif [ -z "$(trap -p DEBUG)" ]; then
    trap '__aiter_preexec' DEBUG
  fi
fi
"#;

const FISH_INIT_SCRIPT: &str = r#"# Aiter shell integration (fish)
if set -q AITER_EXTRA_PATH_DIR; and test -n "$AITER_EXTRA_PATH_DIR"; and not contains -- "$AITER_EXTRA_PATH_DIR" $PATH
  set -gx PATH "$AITER_EXTRA_PATH_DIR" $PATH
end
if set -q AITER_OMNI_BIN_DIR; and test -n "$AITER_OMNI_BIN_DIR"; and not contains -- "$AITER_OMNI_BIN_DIR" $PATH
  set -gx PATH "$AITER_OMNI_BIN_DIR" $PATH
end
if set -q AITER_COLORFGBG; and test -n "$AITER_COLORFGBG"
  set -gx COLORFGBG "$AITER_COLORFGBG"
end

if not set -q AITER_SHELL_INTEGRATION_LOADED
  set -gx AITER_SHELL_INTEGRATION_LOADED 1
  set -g __aiter_in_cmd 0

  function __aiter_preexec --on-event fish_preexec
    set -g __aiter_in_cmd 1
    set -l raw (string sub -l 512 -- "$argv[1]")
    set -l enc (string escape --style=url -- "$raw")
    printf '\e]133;C;cmdline_url=%s\a' "$enc"
  end

  function __aiter_postexec --on-event fish_postexec
    set -l exit_code $status
    if test "$__aiter_in_cmd" = 1
      set -g __aiter_in_cmd 0
      printf '\e]133;D;%s\a' "$exit_code"
    end
  end

  function __aiter_prompt --on-event fish_prompt
    set -l enc_pwd (string replace -ai '%2f' '/' -- (string escape --style=url -- "$PWD"))
    printf '\e]7;file://%s%s\a' (hostname) "$enc_pwd"
    printf '\e]133;A\a'
  end
end
"#;

pub fn shell_quote(raw: &str) -> String {
    if raw.is_empty() {
        return "''".to_string();
    }
    if raw
        .bytes()
        .all(|b| matches!(b, b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'_' | b'-' | b'.' | b'/'))
    {
        return raw.to_string();
    }
    format!("'{}'", raw.replace('\'', "'\"'\"'"))
}

fn fish_quote(raw: &str) -> String {
    if raw.is_empty() {
        return "''".to_string();
    }
    if raw
        .bytes()
        .all(|b| matches!(b, b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'_' | b'-' | b'.' | b'/'))
    {
        return raw.to_string();
    }
    format!("'{}'", raw.replace('\\', "\\\\").replace('\'', "\\'"))
}

fn is_transient_rename_err(err: &std::io::Error) -> bool {
    err.kind() == std::io::ErrorKind::PermissionDenied || matches!(err.raw_os_error(), Some(5 | 32))
}

fn write_if_changed(path: &Path, content: &str) -> std::io::Result<()> {
    let _lock = SI_WRITE_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if fs::read_to_string(path).is_ok_and(|existing| existing == content) {
        return Ok(());
    }
    let seq = SI_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let file_name = path.file_name().and_then(|s| s.to_str()).unwrap_or("si");
    let tmp_path = path.with_file_name(format!(".{file_name}.tmp.{}.{seq}", std::process::id()));
    if let Err(err) = fs::write(&tmp_path, content) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }
    for attempt in 0..5 {
        match fs::rename(&tmp_path, path) {
            Ok(()) => return Ok(()),
            Err(err) if attempt < 4 && is_transient_rename_err(&err) => {
                std::thread::sleep(std::time::Duration::from_millis(15));
            }
            Err(err) => {
                let _ = fs::remove_file(&tmp_path);
                return Err(err);
            }
        }
    }
    Ok(())
}

pub fn prepare_shell_integration_with_command(
    base_dir: &Path,
    shell: &str,
    original_zdotdir: Option<&str>,
    command: Option<&str>,
    args: &[String],
) -> std::io::Result<Option<PreparedShellLaunch>> {
    let command = command.map(str::trim).filter(|name| !name.is_empty());
    #[cfg(any(windows, test))]
    if let Some(shell) = super::windows_shell::WindowsShell::from_name(shell_name(shell)) {
        return shell.prepare(command, args).map(Some);
    }
    #[cfg(windows)]
    if shell_name(shell) == "bash" {
        if let Some(bin) = command {
            fs::create_dir_all(base_dir)?;
            let bash_init = base_dir.join("init.bash");
            write_if_changed(&bash_init, BASH_INIT_SCRIPT)?;
            return super::windows_shell::prepare_bash_cli(bin, args, &bash_init).map(Some);
        }
    }
    Ok(prepare_posix_launch(
        base_dir,
        shell,
        original_zdotdir,
        command,
        args,
    ))
}

pub(super) fn shell_name(shell: &str) -> &str {
    let name = shell.rsplit(['/', '\\']).next().unwrap_or(shell);
    name.rsplit_once('.')
        .filter(|(_, ext)| ext.eq_ignore_ascii_case("exe"))
        .map_or(name, |(stem, _)| {
            ["bash", "fish", "zsh"]
                .into_iter()
                .find(|known| stem.eq_ignore_ascii_case(known))
                .unwrap_or(stem)
        })
}

fn prepare_posix_launch(
    base_dir: &Path,
    shell: &str,
    original_zdotdir: Option<&str>,
    command: Option<&str>,
    args: &[String],
) -> Option<PreparedShellLaunch> {
    let mut launch = prepare_shell_integration(base_dir, shell, original_zdotdir)?;
    let Some(bin) = command else {
        return Some(launch);
    };

    let mut cmd_parts = Vec::with_capacity(1 + args.len());
    cmd_parts.push(shell_quote(bin));
    for arg in args {
        cmd_parts.push(shell_quote(arg));
    }
    let full_cmd = cmd_parts.join(" ");

    let base = shell_name(shell);
    match base {
        "zsh" => {
            let zsh_dir = base_dir.join("zsh");
            let zsh_dir_str = zsh_dir.to_string_lossy().to_string();
            let orig_clause = launch.extra_env.get("AITER_ORIG_ZDOTDIR").map_or_else(
                || "unset AITER_ORIG_ZDOTDIR".to_string(),
                |orig| format!("export AITER_ORIG_ZDOTDIR={}", shell_quote(orig)),
            );
            let script = format!(
                "if [ -n \"${{AITER_EXTRA_PATH_DIR:-}}\" ]; then export PATH=\"$AITER_EXTRA_PATH_DIR:$PATH\"; fi; \
                 if [ -n \"${{AITER_OMNI_BIN_DIR:-}}\" ]; then export PATH=\"$AITER_OMNI_BIN_DIR:$PATH\"; fi; \
                 if [ -n \"${{AITER_COLORFGBG:-}}\" ]; then export COLORFGBG=\"$AITER_COLORFGBG\"; fi; \
                 {full_cmd}; __aiter_ec=$?; printf '\\033]1337;AiterCliExit=%d\\007' \"$__aiter_ec\"; \
                 unset AITER_SHELL_INTEGRATION_LOADED; \
                 export ZDOTDIR={}; {orig_clause}; exec \"$0\" -l -i",
                shell_quote(&zsh_dir_str)
            );
            launch.argv = vec!["-l".to_string(), "-i".to_string(), "-c".to_string(), script];
            Some(launch)
        }
        "bash" => {
            let bash_init = base_dir.join("init.bash");
            let bash_init_str = bash_init.to_string_lossy().to_string();
            let script = format!(
                "if [ -n \"${{AITER_EXTRA_PATH_DIR:-}}\" ]; then export PATH=\"$AITER_EXTRA_PATH_DIR:$PATH\"; fi; \
                 if [ -n \"${{AITER_OMNI_BIN_DIR:-}}\" ]; then export PATH=\"$AITER_OMNI_BIN_DIR:$PATH\"; fi; \
                 if [ -n \"${{AITER_COLORFGBG:-}}\" ]; then export COLORFGBG=\"$AITER_COLORFGBG\"; fi; \
                 {full_cmd}; __aiter_ec=$?; printf '\\033]1337;AiterCliExit=%d\\007' \"$__aiter_ec\"; \
                 unset AITER_SHELL_INTEGRATION_LOADED; \
                 exec \"$0\" --rcfile {} -i",
                shell_quote(&bash_init_str)
            );
            launch.argv = vec!["-l".to_string(), "-i".to_string(), "-c".to_string(), script];
            Some(launch)
        }
        "fish" => {
            let fish_init = base_dir.join("init.fish");
            let mut fish_parts = Vec::with_capacity(1 + args.len());
            fish_parts.push(fish_quote(bin));
            for arg in args {
                fish_parts.push(fish_quote(arg));
            }
            let fish_cmd = fish_parts.join(" ");
            let init_cmd = format!(
                "if set -q AITER_EXTRA_PATH_DIR; and test -n \"$AITER_EXTRA_PATH_DIR\"; set -gx PATH \"$AITER_EXTRA_PATH_DIR\" $PATH; end; \
                 if set -q AITER_OMNI_BIN_DIR; and test -n \"$AITER_OMNI_BIN_DIR\"; set -gx PATH \"$AITER_OMNI_BIN_DIR\" $PATH; end; \
                 if set -q AITER_COLORFGBG; and test -n \"$AITER_COLORFGBG\"; set -gx COLORFGBG \"$AITER_COLORFGBG\"; end; \
                 {fish_cmd}; set __aiter_ec $status; printf '\\e]1337;AiterCliExit=%d\\a' $__aiter_ec; \
                 set -e AITER_SHELL_INTEGRATION_LOADED"
            );
            launch.argv = vec![
                "-l".to_string(),
                "-i".to_string(),
                "-C".to_string(),
                init_cmd,
                "-C".to_string(),
                format!("source {}", fish_quote(&fish_init.to_string_lossy())),
            ];
            Some(launch)
        }
        _ => None,
    }
}

fn prepare_shell_integration(
    base_dir: &Path,
    shell: &str,
    original_zdotdir: Option<&str>,
) -> Option<PreparedShellLaunch> {
    let base = shell_name(shell);
    let mut extra_env = HashMap::new();

    match base {
        "zsh" => {
            let zsh_dir = base_dir.join("zsh");
            fs::create_dir_all(&zsh_dir).ok()?;
            write_if_changed(
                &zsh_dir.join("zsh-autosuggestions.zsh"),
                ZSH_AUTOSUGGESTIONS,
            )
            .ok()?;
            for name in [".zshenv", ".zprofile"] {
                write_if_changed(
                    &zsh_dir.join(name),
                    &ZSH_STARTUP_SCRIPT.replace("@startup@", name),
                )
                .ok()?;
            }
            write_if_changed(&zsh_dir.join(".zshrc"), ZSH_RC_SCRIPT).ok()?;
            write_if_changed(&zsh_dir.join(".zlogin"), ZSH_LOGIN_SCRIPT).ok()?;

            let zsh_dir_str = zsh_dir.to_string_lossy().to_string();
            if let Some(orig) =
                original_zdotdir.filter(|dir| !dir.is_empty() && *dir != zsh_dir_str)
            {
                extra_env.insert("AITER_ORIG_ZDOTDIR".to_string(), orig.to_string());
            }
            extra_env.insert("ZDOTDIR".to_string(), zsh_dir_str);
            Some(PreparedShellLaunch {
                argv: vec!["-l".to_string(), "-i".to_string()],
                extra_env,
            })
        }
        "bash" => {
            fs::create_dir_all(base_dir).ok()?;
            let bash_init = base_dir.join("init.bash");
            write_if_changed(&bash_init, BASH_INIT_SCRIPT).ok()?;
            // Git for Windows/MSYS login profiles otherwise change to HOME or alter PATH.
            #[cfg(windows)]
            {
                extra_env.insert("CHERE_INVOKING".into(), "1".into());
                extra_env.insert("MSYS2_PATH_TYPE".into(), "inherit".into());
            }
            Some(PreparedShellLaunch {
                argv: vec![
                    "--rcfile".to_string(),
                    bash_init.to_string_lossy().to_string(),
                    "-i".to_string(),
                ],
                extra_env,
            })
        }
        "fish" => {
            fs::create_dir_all(base_dir).ok()?;
            let fish_init = base_dir.join("init.fish");
            write_if_changed(&fish_init, FISH_INIT_SCRIPT).ok()?;
            let escaped = fish_init.to_string_lossy().replace('\'', "\\'");
            Some(PreparedShellLaunch {
                argv: vec![
                    "-l".to_string(),
                    "-i".to_string(),
                    "-C".to_string(),
                    format!("source '{escaped}'"),
                ],
                extra_env,
            })
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;

    use super::prepare_shell_integration;

    fn temp_base(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("aiter_si_test_{name}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[cfg(unix)]
    #[test]
    fn zsh_suggests_from_user_history_and_respects_user_configuration() -> std::io::Result<()> {
        use std::path::Path;
        use std::process::Command;

        let zsh = Path::new("/bin/zsh");
        if !zsh.is_file() {
            return Ok(());
        }
        let root = tempfile::tempdir()?;
        let profile = root.path().join("user profile");
        fs::create_dir(&profile)?;
        let launch = prepare_shell_integration(root.path(), "/bin/zsh", profile.to_str())
            .ok_or_else(|| std::io::Error::other("could not prepare zsh integration"))?;
        let output = Command::new(zsh)
            .env_clear()
            .env("HOME", root.path())
            .env("TERM", "xterm-256color")
            .env("PATH", "/usr/bin:/bin")
            .envs(launch.extra_env)
            .args([
                "-f",
                "-c",
                include_str!("tests/zsh_autosuggestions.zsh"),
                "zsh",
            ])
            .args(launch.argv)
            .output()?;
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        Ok(())
    }

    #[test]
    fn prepares_zsh_bash_fish_and_returns_none_for_unknown_shells() {
        let si_root = temp_base("all");
        let zsh =
            prepare_shell_integration(&si_root, "/bin/zsh", Some("/Users/tester/.config/zsh"));
        assert!(zsh.is_some());
        if let Some(launch) = zsh {
            assert_eq!(launch.argv, vec!["-l", "-i"]);
            assert_eq!(
                launch
                    .extra_env
                    .get("AITER_ORIG_ZDOTDIR")
                    .map(String::as_str),
                Some("/Users/tester/.config/zsh")
            );
            let zsh_dir = si_root.join("zsh");
            assert!(zsh_dir.join(".zshenv").is_file());
            assert!(zsh_dir.join(".zprofile").is_file());
            let zshrc = fs::read_to_string(zsh_dir.join(".zshrc")).unwrap_or_default();
            assert!(zshrc.contains("133;D"));
            assert!(zshrc.contains("133;B"));
            assert!(zshrc.contains("7;file://"));
            assert!(zshrc.contains("133;C;cmdline_url="));
        }

        let bash_res = prepare_shell_integration(&si_root, "/bin/bash", None);
        assert!(bash_res.is_some());
        if let Some(launch) = bash_res {
            assert_eq!(launch.argv[0], "--rcfile");
            let init = fs::read_to_string(&launch.argv[1]).unwrap_or_default();
            assert!(init.contains("PROMPT_COMMAND"));
            assert!(init.contains("133;D"));
            assert!(init.contains("133;B"));
        }

        let fish_res = prepare_shell_integration(&si_root, "/opt/homebrew/bin/fish", None);
        assert!(fish_res.is_some());
        if let Some(launch) = fish_res {
            assert_eq!(launch.argv[2], "-C");
            assert!(si_root.join("init.fish").is_file());
            let fish_init = fs::read_to_string(si_root.join("init.fish")).unwrap_or_default();
            assert!(fish_init.contains("string replace -ai '%2f' '/'"));
        }

        assert!(prepare_shell_integration(&si_root, "/opt/homebrew/bin/nu", None).is_none());
        let _ = fs::remove_dir_all(&si_root);
    }

    #[cfg(unix)]
    #[test]
    fn validates_shell_syntax_and_bash_exit_code_preservation() -> std::io::Result<()> {
        use std::process::Command;

        let si_root = temp_base("exec");
        let empty_home = si_root.join("home");
        let work_dir = si_root.join("work dir");
        let _ = fs::create_dir_all(&empty_home);
        let _ = fs::create_dir_all(&work_dir);

        if let Some(zsh_launch) = prepare_shell_integration(&si_root, "/bin/zsh", None) {
            let zdot = zsh_launch
                .extra_env
                .get("ZDOTDIR")
                .map_or_else(String::new, Clone::clone);
            if let Ok(out) = Command::new("/bin/zsh")
                .args(["-n", &format!("{zdot}/.zshrc")])
                .output()
            {
                assert!(out.status.success(), "zsh syntax check failed");
            }
        }

        if let Some(bash_launch) = prepare_shell_integration(&si_root, "/bin/bash", None) {
            let rc_path = &bash_launch.argv[1];
            let syntax = Command::new("/bin/bash").args(["-n", rc_path]).output();
            assert!(syntax.is_ok_and(|o| o.status.success()));

            let script = format!(
                "export PROMPT_COMMAND='user_rc=$?; printf \"USER_RC=%s\\n\" \"$user_rc\";'\n\
                 source '{rc_path}'\n\
                 cd '{}'\n\
                 __aiter_in_cmd=1\n\
                 (exit 42)\n\
                 eval \"$PROMPT_COMMAND\"",
                work_dir.display()
            );
            if let Ok(out) = Command::new("/bin/bash")
                .env_remove("AITER_SHELL_INTEGRATION_LOADED")
                .env("HOME", &empty_home)
                .env("HOSTNAME", "localhost")
                .args(["--noprofile", "--norc", "-c", &script])
                .output()
            {
                assert!(out.status.success());
                let stdout = String::from_utf8_lossy(&out.stdout);
                assert!(stdout.contains("\x1b]133;D;42\x07"), "stdout: {stdout:?}");
                assert!(stdout.contains("USER_RC=42"), "stdout: {stdout:?}");
                assert!(stdout.contains("\x1b]133;A\x07"), "stdout: {stdout:?}");
                let osc7_cwd = stdout.split('\x07').find_map(|part| {
                    part.split_once("\x1b]")
                        .and_then(|(_, payload)| crate::services::ansi::parse_osc7_cwd(payload))
                });
                assert_eq!(
                    osc7_cwd.as_deref().and_then(|p| fs::canonicalize(p).ok()),
                    fs::canonicalize(&work_dir).ok()
                );
            }
        }

        if let Some(cmd_launch) = super::prepare_shell_integration_with_command(
            &si_root,
            "/bin/zsh",
            None,
            Some("eval"),
            &["echo hi".to_string()],
        )? {
            assert_eq!(cmd_launch.argv.len(), 4);
            assert!(cmd_launch.argv[3].contains("AITER_EXTRA_PATH_DIR"));
            assert!(cmd_launch.argv[3].contains("eval 'echo hi'"));
        }

        let _ = fs::remove_dir_all(&si_root);
        Ok(())
    }

    #[test]
    fn prepares_windows_bash_cli_runner_without_path_mangling() {
        let launch = crate::services::windows_shell::prepare_bash_cli_with_runner(
            "claude",
            &["--continue".to_string()],
            std::path::Path::new("C:\\Users\\dev\\.aiter\\init.bash"),
            std::path::Path::new("C:\\Program Files\\Aiter\\aiter-ctl.exe"),
        );
        assert_eq!(launch.argv[0], "--norc");
        assert_eq!(launch.argv[1], "-c");
        let temp_restore_pos = launch.argv[2].find("AITER_WIN_TEMP");
        let runner_pos = launch.argv[2].find("$AITER_PTY_RUNNER");
        assert!(
            matches!((temp_restore_pos, runner_pos), (Some(a), Some(b)) if a < b),
            "TEMP must be restored before launching $AITER_PTY_RUNNER"
        );
        assert!(launch.argv[2].contains("MSYS_NO_PATHCONV=1"));
        assert!(launch.argv[2].contains("exec \"$0\" --rcfile"));
        assert_eq!(
            launch.extra_env.get("CHERE_INVOKING").map(String::as_str),
            Some("1")
        );
        assert_eq!(
            launch.extra_env.get("MSYS2_PATH_TYPE").map(String::as_str),
            Some("inherit")
        );
    }
}
