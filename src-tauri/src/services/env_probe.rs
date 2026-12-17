use std::collections::{HashMap, HashSet};
#[cfg(not(windows))]
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread;
#[cfg(not(windows))]
use std::time::Duration;
use std::time::Instant;

use crate::contracts::{EnvProbeSource, EnvSummary};
use crate::services::platform::background_command;

#[cfg(not(windows))]
const PROBE_TIMEOUT: Duration = Duration::from_millis(5000);
#[cfg(not(windows))]
const LOGIN_FALLBACK_TIMEOUT: Duration = Duration::from_millis(2000);
#[cfg(not(windows))]
const MAX_PROBE_STDOUT_BYTES: u64 = 1024 * 1024;
const PROBE_START_SENTINEL: &str = "__AITER_ENV_BEGIN__";
const PROBE_END_SENTINEL: &str = "__AITER_ENV_END__";
const WELL_KNOWN_CLIS: [&str; 6] = ["claude", "codex", "agy", "opencode", "git", "node"];
static LOCAL_HOSTNAME: OnceLock<Option<String>> = OnceLock::new();

pub fn local_hostname() -> Option<String> {
    LOCAL_HOSTNAME
        .get_or_init(|| {
            #[cfg(windows)]
            if let Some(name) = std::env::var("COMPUTERNAME")
                .ok()
                .filter(|s| !s.trim().is_empty())
            {
                return Some(name.trim().to_string());
            }
            let from_cmd = background_command("hostname")
                .stderr(Stdio::null())
                .output()
                .ok()
                .filter(|out| out.status.success())
                .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
                .filter(|s| !s.is_empty());
            from_cmd.or_else(|| {
                std::env::var("HOSTNAME")
                    .or_else(|_| std::env::var("HOST"))
                    .or_else(|_| std::env::var("COMPUTERNAME"))
                    .ok()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
            })
        })
        .clone()
}

#[derive(Debug, Clone)]
pub struct ResolvedEnv {
    pub shell: String,
    pub native_path: String,
    pub env_map: HashMap<String, String>,
    pub source: EnvProbeSource,
    pub duration_ms: u32,
}

#[derive(Debug, Default)]
struct ProbeSlot {
    cached: Option<ResolvedEnv>,
    in_flight: bool,
}

struct InFlightGuard<'a> {
    state: &'a (Mutex<ProbeSlot>, Condvar),
    armed: bool,
}

impl Drop for InFlightGuard<'_> {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        if let Ok(mut guard) = self.state.0.lock() {
            guard.in_flight = false;
        }
        self.state.1.notify_all();
    }
}

#[derive(Debug, Clone)]
pub struct EnvService {
    state: Arc<(Mutex<ProbeSlot>, Condvar)>,
}

impl Default for EnvService {
    fn default() -> Self {
        Self::new()
    }
}

impl EnvService {
    pub fn new() -> Self {
        Self {
            state: Arc::new((Mutex::new(ProbeSlot::default()), Condvar::new())),
        }
    }

    pub fn warm_up(&self) {
        let cloned = self.clone();
        thread::spawn(move || {
            let _ = cloned.get_or_probe();
        });
    }

    pub fn get_or_probe(&self) -> ResolvedEnv {
        self.probe_with_refresh(false)
    }

    pub fn get_fast_or_fallback(&self) -> ResolvedEnv {
        let (lock, _) = &*self.state;
        let should_warm = if let Ok(guard) = lock.lock() {
            if let Some(env) = guard.cached.as_ref() {
                return env.clone();
            }
            !guard.in_flight
        } else {
            false
        };
        if should_warm {
            self.warm_up();
        }
        build_fast_fallback_env()
    }

    pub fn refresh(&self) -> ResolvedEnv {
        self.probe_with_refresh(true)
    }

    fn probe_with_refresh(&self, force_refresh: bool) -> ResolvedEnv {
        let (lock, cvar) = &*self.state;
        if let Ok(mut guard) = lock.lock() {
            while guard.in_flight && (force_refresh || guard.cached.is_none()) {
                let Ok(next) = cvar.wait(guard) else {
                    return probe_blocking(None);
                };
                guard = next;
            }
            if !force_refresh {
                if let Some(env) = guard.cached.as_ref() {
                    return env.clone();
                }
            }
            guard.in_flight = true;
        }

        let mut in_flight_guard = InFlightGuard {
            state: &self.state,
            armed: true,
        };
        let resolved = probe_blocking(None);
        if let Ok(mut guard) = lock.lock() {
            guard.cached = Some(resolved.clone());
            guard.in_flight = false;
            in_flight_guard.armed = false;
        }
        cvar.notify_all();
        resolved
    }

    pub fn summary(&self) -> EnvSummary {
        let env = self.get_or_probe();
        let path_val = env.env_map.get("PATH").map_or("", String::as_str);
        let path_entries = std::env::split_paths(path_val)
            .filter(|s| !s.as_os_str().is_empty())
            .count();
        let detected_bins = WELL_KNOWN_CLIS
            .iter()
            .filter(|bin| find_executable_in_path(bin, path_val).is_some())
            .map(|bin| (*bin).to_string())
            .collect::<Vec<_>>();
        EnvSummary {
            shell: env.shell,
            path_entries,
            source: env.source,
            duration_ms: env.duration_ms,
            has_node: detected_bins.iter().any(|b| b == "node"),
            detected_bins,
            hostname: local_hostname(),
        }
    }
}

pub fn build_fast_fallback_env() -> ResolvedEnv {
    let shell = resolve_default_shell(None);
    let mut env_map = inherited_environment();
    hydrate_essential_env(&mut env_map);
    let native_path = env_map.get("PATH").cloned().unwrap_or_default();
    #[cfg(windows)]
    let native_path = super::windows_path::refresh_native_path(&native_path);
    env_map.insert("PATH".to_string(), merge_fallback_paths(&native_path));

    ResolvedEnv {
        shell,
        native_path,
        env_map,
        source: EnvProbeSource::Fallback,
        duration_ms: 0,
    }
}

pub fn probe_blocking(shell_override: Option<&str>) -> ResolvedEnv {
    let started = Instant::now();
    let shell = resolve_default_shell(shell_override);
    let (source, mut env_map) = read_shell_environment(&shell);
    hydrate_essential_env(&mut env_map);
    let native_path = env_map.get("PATH").cloned().unwrap_or_default();
    #[cfg(windows)]
    let native_path = super::windows_path::refresh_native_path(&native_path);
    env_map.insert("PATH".to_string(), merge_fallback_paths(&native_path));

    ResolvedEnv {
        shell,
        native_path,
        env_map,
        source,
        duration_ms: u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX),
    }
}

fn read_shell_environment(shell: &str) -> (EnvProbeSource, HashMap<String, String>) {
    #[cfg(windows)]
    {
        let _ = shell;
        (EnvProbeSource::Process, inherited_environment())
    }
    #[cfg(not(windows))]
    {
        let name = Path::new(shell)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        let script = login_env_script(&name);
        run_probe_command(shell, &["-l", "-i", "-c", &script], PROBE_TIMEOUT)
            .or_else(|| run_probe_command(shell, &["-l", "-c", &script], LOGIN_FALLBACK_TIMEOUT))
            .map_or_else(
                || (EnvProbeSource::Fallback, inherited_environment()),
                |raw| (EnvProbeSource::LoginShell, parse_null_env(&raw)),
            )
    }
}

fn inherited_environment() -> HashMap<String, String> {
    std::env::vars_os()
        .filter_map(|(key, value)| {
            let key = key.into_string().ok()?;
            if matches!(key.as_str(), "SHLVL" | "PWD" | "OLDPWD" | "_") {
                return None;
            }
            #[cfg(windows)]
            let key = if key.eq_ignore_ascii_case("PATH") {
                "PATH".to_string()
            } else {
                key
            };
            Some((key, value.into_string().ok()?))
        })
        .collect()
}

fn hydrate_essential_env(env_map: &mut HashMap<String, String>) {
    for key in ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "SSH_AUTH_SOCK"] {
        let missing = env_map.get(key).is_none_or(|v| v.trim().is_empty());
        if missing {
            if let Ok(val) = std::env::var(key) {
                if !val.trim().is_empty() {
                    env_map.insert(key.to_string(), val);
                }
            }
        }
    }
    #[cfg(target_os = "macos")]
    if env_map
        .get("SSH_AUTH_SOCK")
        .is_none_or(|v| v.trim().is_empty())
    {
        if let Some(sock) = Command::new("/bin/launchctl")
            .args(["getenv", "SSH_AUTH_SOCK"])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .filter(|s| !s.is_empty())
        {
            env_map.insert("SSH_AUTH_SOCK".to_string(), sock);
        }
    }
}

fn resolve_default_shell(shell_override: Option<&str>) -> String {
    #[cfg(windows)]
    let interactive_shell =
        crate::services::windows_git_runtime::resolve_windows_interactive_shell();
    #[cfg(not(windows))]
    let interactive_shell: Option<PathBuf> = None;

    let env_shell = std::env::var("SHELL").ok();
    let env_comspec = std::env::var("COMSPEC").ok();
    crate::services::platform::resolve_default_shell_for_platform(
        cfg!(windows),
        shell_override,
        interactive_shell,
        env_shell.as_deref(),
        env_comspec.as_deref(),
        Path::is_file,
    )
}

#[cfg(not(windows))]
fn login_env_script(shell_name: &str) -> String {
    // MSYS and Cygwin export POSIX paths. Append the native PATH to the same environment dump.
    let native_path = match (cfg!(windows), shell_name) {
        (true, "fish") => {
            r#"if type -q cygpath
    set -l native_path (cygpath -wp (string join : $PATH))
    and printf 'PATH=%s\0' "$native_path"
end"#
        }
        (true, _) => {
            r#"if command -v cygpath >/dev/null && native_path=$(cygpath -wp "$PATH"); then
    printf 'PATH=%s\0' "$native_path"
fi"#
        }
        _ => "",
    };
    format!("printf '__AITER_ENV_BEGIN__\\0'\ncommand env -0\n{native_path}\nprintf '\\0__AITER_ENV_END__'")
}

#[cfg(not(windows))]
fn run_probe_command(shell: &str, args: &[&str], timeout: Duration) -> Option<Vec<u8>> {
    let mut cmd = background_command(shell);
    cmd.args(args)
        .env("DISABLE_AUTO_UPDATE", "true")
        .env("ZSH_DISABLE_COMPFIX", "true")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        if home.is_dir() {
            cmd.current_dir(home);
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd.spawn().ok()?;
    let stdout = child.stdout.take()?;

    let reader = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.take(MAX_PROBE_STDOUT_BYTES).read_to_end(&mut buf);
        buf
    });

    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return reader.join().ok(),
            Ok(Some(_)) | Err(_) => {
                let _ = reader.join();
                return None;
            }
            Ok(None) if Instant::now() >= deadline => {
                thread::spawn(move || {
                    #[cfg(unix)]
                    crate::services::unix_pgid::terminate_process_group(child.id());
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = reader.join();
                });
                return None;
            }
            Ok(None) => thread::sleep(Duration::from_millis(20)),
        }
    }
}

pub fn parse_null_env(raw: &[u8]) -> HashMap<String, String> {
    let start_marker = PROBE_START_SENTINEL.as_bytes();
    let end_marker = PROBE_END_SENTINEL.as_bytes();
    let sliced = if let Some(start_idx) = raw
        .windows(start_marker.len())
        .position(|w| w == start_marker)
    {
        let after_start = &raw[start_idx + start_marker.len()..];
        let end_idx = after_start
            .windows(end_marker.len())
            .position(|w| w == end_marker)
            .unwrap_or(after_start.len());
        &after_start[..end_idx]
    } else {
        raw
    };

    let mut map = HashMap::new();
    for entry in sliced.split(|b| *b == 0) {
        if entry.is_empty() {
            continue;
        }
        let line = String::from_utf8_lossy(entry);
        let Some((key, val)) = line.split_once('=') else {
            continue;
        };
        if key.is_empty() || matches!(key, "SHLVL" | "PWD" | "OLDPWD" | "_") {
            continue;
        }
        map.insert(key.to_string(), val.to_string());
    }
    map
}

pub fn merge_fallback_paths(existing: &str) -> String {
    let mut seen = HashSet::new();
    let mut ordered: Vec<PathBuf> = Vec::new();
    for segment in std::env::split_paths(existing).filter(|s| !s.as_os_str().is_empty()) {
        if seen.insert(segment.clone()) {
            ordered.push(segment);
        }
    }
    for candidate in supplemental_paths() {
        if candidate.is_dir() && seen.insert(candidate.clone()) {
            ordered.push(candidate);
        }
    }
    std::env::join_paths(&ordered).map_or_else(
        |_| {
            let sep = if cfg!(windows) { ";" } else { ":" };
            ordered
                .iter()
                .map(|p| p.to_string_lossy().to_string())
                .collect::<Vec<_>>()
                .join(sep)
        },
        |os| os.to_string_lossy().to_string(),
    )
}

#[cfg(windows)]
fn supplemental_paths() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    for (key, suffix) in [
        ("USERPROFILE", r".local\bin"),
        ("USERPROFILE", r".opencode\bin"),
        ("USERPROFILE", r"scoop\shims"),
        ("USERPROFILE", r".cargo\bin"),
        ("USERPROFILE", r".bun\bin"),
        ("USERPROFILE", r".volta\bin"),
        ("VOLTA_HOME", "bin"),
        ("APPDATA", "npm"),
        ("LOCALAPPDATA", "pnpm"),
        ("LOCALAPPDATA", r"agy\bin"),
        ("LOCALAPPDATA", r"Programs\Antigravity\resources\app\bin"),
        ("LOCALAPPDATA", r"Programs\OpenAI\Codex\bin"),
        ("LOCALAPPDATA", r"Microsoft\WinGet\Links"),
        ("ChocolateyInstall", "bin"),
        ("UV_TOOL_BIN_DIR", ""),
        ("PIPX_BIN_DIR", ""),
        ("NPM_CONFIG_PREFIX", ""),
    ] {
        if let Some(base) = std::env::var_os(key).filter(|v| !v.is_empty()) {
            paths.push(PathBuf::from(base).join(suffix));
        }
    }
    paths
}

#[cfg(not(windows))]
fn supplemental_paths() -> Vec<PathBuf> {
    let mut paths = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/opt/homebrew/sbin"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/Applications/Antigravity.app/Contents/Resources/app/bin"),
    ];
    push_glob_bins(
        &mut paths,
        Path::new("/opt/homebrew/opt"),
        "python",
        "libexec/bin",
    );
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        paths.push(home.join("Applications/Antigravity.app/Contents/Resources/app/bin"));
        paths.push(home.join(".antigravity/antigravity/bin"));
        paths.push(home.join(".local/bin"));
        paths.push(home.join(".opencode/bin"));
        paths.push(home.join("Library/pnpm"));
        paths.push(home.join(".npm-global/bin"));
        paths.push(home.join(".yarn/bin"));
        paths.push(home.join(".cargo/bin"));
        paths.push(home.join(".bun/bin"));
        paths.push(home.join(".asdf/shims"));
        paths.push(home.join(".local/share/mise/shims"));
        paths.push(home.join(".fnm/aliases/default/bin"));
        paths.push(home.join(".volta/bin"));
        paths.push(home.join(".pyenv/shims"));
        push_glob_bins(&mut paths, &home.join("Library/Python"), "", "bin");
        if let Ok(entries) = std::fs::read_dir(home.join(".nvm/versions/node")) {
            let mut versions: Vec<((u64, u64, u64), PathBuf)> = entries
                .flatten()
                .filter_map(|e| {
                    let bin = e.path().join("bin");
                    bin.is_dir().then(|| {
                        let name = e.file_name();
                        (parse_nvm_semver(&name.to_string_lossy()), bin)
                    })
                })
                .collect();
            versions.sort_by_key(|a| std::cmp::Reverse(a.0));
            paths.extend(versions.into_iter().map(|(_, p)| p));
        }
    }
    paths
}

#[cfg(not(windows))]
fn push_glob_bins(out: &mut Vec<PathBuf>, parent: &Path, prefix: &str, suffix: &str) {
    let Ok(entries) = std::fs::read_dir(parent) else {
        return;
    };
    let mut dirs: Vec<PathBuf> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if !prefix.is_empty() && !name_str.starts_with(prefix) {
                return None;
            }
            let bin_dir = entry.path().join(suffix);
            bin_dir.is_dir().then_some(bin_dir)
        })
        .collect();
    dirs.sort();
    out.extend(dirs);
}

pub fn parse_nvm_semver(dir_name: &str) -> (u64, u64, u64) {
    let trimmed = dir_name.trim_start_matches(['v', 'V']);
    let mut parts = trimmed.split('.').map(|p| p.parse::<u64>().unwrap_or(0));
    let major = parts.next().unwrap_or(0);
    let minor = parts.next().unwrap_or(0);
    let patch = parts.next().unwrap_or(0);
    (major, minor, patch)
}

pub fn resolve_path_from_env(resolved_env: &ResolvedEnv) -> &str {
    let map_path = resolved_env
        .env_map
        .get("PATH")
        .or_else(|| {
            resolved_env
                .env_map
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case("PATH"))
                .map(|(_, v)| v)
        })
        .map_or("", String::as_str);
    if map_path.is_empty() {
        resolved_env.native_path.as_str()
    } else {
        map_path
    }
}

pub fn find_executable_in_path(bin: &str, path_env: &str) -> Option<PathBuf> {
    #[cfg(windows)]
    if Path::new(bin).components().count() > 1 {
        return executable_at(Path::new(bin));
    }
    std::env::split_paths(path_env)
        .filter(|dir| !dir.as_os_str().is_empty())
        .find_map(|dir| executable_at(&dir.join(bin)))
}

/// Build a PATHEXT candidate path with a lowercase extension.
/// Windows `PATHEXT` is usually uppercase (`.CMD`); on-disk npm shims use `.cmd`.
#[cfg(any(test, windows))]
pub(crate) fn with_pathext_extension(path: &Path, ext: &str) -> PathBuf {
    path.with_extension(ext.trim_start_matches('.').to_ascii_lowercase())
}

pub fn executable_at(path: &Path) -> Option<PathBuf> {
    #[cfg(windows)]
    if path.extension().is_none() {
        // npm installs an extensionless sh wrapper beside its Windows .cmd entry.
        let extensions = std::env::var("PATHEXT").unwrap_or_else(|_| ".EXE;.CMD;.BAT;.COM".into());
        return extensions
            .split(';')
            .map(str::trim)
            .filter(|ext| !ext.is_empty())
            .map(|ext| with_pathext_extension(path, ext))
            .find(|candidate| is_executable(candidate));
    }
    is_executable(path).then(|| path.to_owned())
}

fn expand_tilde(raw: &str) -> PathBuf {
    if let Some(rest) = raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\")) {
        return crate::services::platform::resolve_home_dir_path().join(rest);
    }
    PathBuf::from(raw)
}

fn same_directory(left: &Path, right: &Path) -> bool {
    #[cfg(windows)]
    return super::windows_path::dir_key(left) == super::windows_path::dir_key(right);
    #[cfg(not(windows))]
    return left == right;
}

pub fn detect_executable_three_state(
    bin: &str,
    native_path: &str,
    expanded_path: &str,
) -> crate::contracts::DetectResult {
    use crate::contracts::{DetectResult, DetectStatus};

    let clean = bin.trim();
    if clean.is_empty() {
        return DetectResult {
            installed: false,
            status: DetectStatus::NotInstalled,
            bin_path: None,
            missing_path_dir: None,
        };
    }

    if clean.starts_with('/')
        || clean.starts_with("~/")
        || clean.starts_with("~\\")
        || Path::new(clean).is_absolute()
    {
        if let Some(abs) = executable_at(&expand_tilde(clean)) {
            let parent_dir = abs.parent().map(|p| p.to_string_lossy().to_string());
            let in_native = abs.parent().is_some_and(|dir| {
                std::env::split_paths(native_path)
                    .any(|entry| !entry.as_os_str().is_empty() && same_directory(&entry, dir))
            });
            return DetectResult {
                installed: true,
                status: if in_native {
                    DetectStatus::InPath
                } else {
                    DetectStatus::FoundOutsidePath
                },
                bin_path: Some(abs.to_string_lossy().to_string()),
                missing_path_dir: if in_native { None } else { parent_dir },
            };
        }
        return DetectResult {
            installed: false,
            status: DetectStatus::NotInstalled,
            bin_path: None,
            missing_path_dir: None,
        };
    }

    if let Some(found_native) = find_executable_in_path(clean, native_path) {
        return DetectResult {
            installed: true,
            status: DetectStatus::InPath,
            bin_path: Some(found_native.to_string_lossy().to_string()),
            missing_path_dir: None,
        };
    }

    if let Some(found_ext) = find_executable_in_path(clean, expanded_path) {
        let missing_path_dir = found_ext.parent().map(|p| p.to_string_lossy().to_string());
        return DetectResult {
            installed: true,
            status: DetectStatus::FoundOutsidePath,
            bin_path: Some(found_ext.to_string_lossy().to_string()),
            missing_path_dir,
        };
    }

    DetectResult {
        installed: false,
        status: DetectStatus::NotInstalled,
        bin_path: None,
        missing_path_dir: None,
    }
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    path.metadata()
        .is_ok_and(|m| m.is_file() && (m.permissions().mode() & 0o111) != 0)
}

#[cfg(windows)]
fn is_executable(path: &Path) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .is_some_and(|ext| {
            ["exe", "com", "cmd", "bat"]
                .iter()
                .any(|known| ext.eq_ignore_ascii_case(known))
        })
        && (path.is_file() || std::fs::symlink_metadata(path).is_ok_and(|m| !m.is_dir()))
}

pub fn apply_env_map<S: std::hash::BuildHasher>(
    cmd: &mut Command,
    env_map: Option<&HashMap<String, String, S>>,
) {
    if let Some(map) = env_map {
        cmd.envs(map);
    }
}

#[must_use]
pub fn command_with_env(program: &str, resolved: Option<&ResolvedEnv>) -> Command {
    let resolved_path = resolved
        .and_then(|env| {
            let map_path = env.env_map.get("PATH").map_or("", String::as_str);
            let search = if map_path.is_empty() {
                env.native_path.as_str()
            } else {
                map_path
            };
            find_executable_in_path(program, search)
        })
        .map_or_else(|| program.to_string(), |p| p.to_string_lossy().to_string());
    let mut cmd = background_command(resolved_path);
    if let Some(env) = resolved {
        apply_env_map(&mut cmd, Some(&env.env_map));
    }
    cmd
}

#[derive(Debug)]
pub struct ChildTimedOutput {
    pub status: Option<std::process::ExitStatus>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub timed_out: bool,
}

pub fn wait_child_with_timeout(
    mut child: std::process::Child,
    timeout: std::time::Duration,
    max_pipe_bytes: usize,
) -> std::io::Result<ChildTimedOutput> {
    use std::io::Read;
    let max_u64 = u64::try_from(max_pipe_bytes).unwrap_or(u64::MAX);
    let stdout_handle = child.stdout.take().map(|out| {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = out.take(max_u64).read_to_end(&mut buf);
            buf
        })
    });
    let stderr_handle = child.stderr.take().map(|err| {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = err.take(max_u64).read_to_end(&mut buf);
            buf
        })
    });

    let deadline = Instant::now() + timeout;
    let mut timed_out = false;
    let final_status = loop {
        if let Some(status) = child.try_wait()? {
            break Some(status);
        }
        if Instant::now() >= deadline {
            timed_out = true;
            let _ = child.kill();
            break child.wait().ok();
        }
        thread::sleep(std::time::Duration::from_millis(25));
    };

    let stdout = stdout_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    let stderr = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    Ok(ChildTimedOutput {
        status: final_status,
        stdout,
        stderr,
        timed_out,
    })
}

#[cfg(test)]
#[path = "env_probe_tests.rs"]
mod tests;
