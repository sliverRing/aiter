use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, RwLock};
use std::thread;
use std::time::{Duration, Instant};

use crate::contracts::{EnvProbeSource, EnvSummary};

const PROBE_TIMEOUT: Duration = Duration::from_millis(2000);
const WELL_KNOWN_CLIS: [&str; 7] = ["claude", "codex", "agy", "aider", "opencode", "git", "node"];

#[derive(Debug, Clone)]
pub struct ResolvedEnv {
    pub shell: String,
    pub env_map: HashMap<String, String>,
    pub source: EnvProbeSource,
    pub duration_ms: u32,
}

#[derive(Debug, Clone)]
pub struct EnvService {
    cached: Arc<RwLock<Option<ResolvedEnv>>>,
}

impl Default for EnvService {
    fn default() -> Self {
        Self::new()
    }
}

impl EnvService {
    pub fn new() -> Self {
        Self {
            cached: Arc::new(RwLock::new(None)),
        }
    }

    pub fn warm_up(&self) {
        let cloned = self.clone();
        thread::spawn(move || {
            let resolved = probe_blocking(None);
            if let Ok(mut guard) = cloned.cached.write() {
                *guard = Some(resolved);
            }
        });
    }

    pub fn get_or_probe(&self) -> ResolvedEnv {
        if let Ok(guard) = self.cached.read() {
            if let Some(env) = guard.as_ref() {
                return env.clone();
            }
        }
        let resolved = probe_blocking(None);
        if let Ok(mut guard) = self.cached.write() {
            *guard = Some(resolved.clone());
        }
        resolved
    }

    pub fn summary(&self) -> EnvSummary {
        let env = self.get_or_probe();
        let path_val = env.env_map.get("PATH").map_or("", String::as_str);
        let path_entries = path_val.split(':').filter(|s| !s.is_empty()).count();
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
        }
    }
}

pub fn probe_blocking(shell_override: Option<&str>) -> ResolvedEnv {
    let started = Instant::now();
    let shell = resolve_default_shell(shell_override);
    let probe_args = login_env_args(&shell);

    if let Some(raw) = run_probe_command(&shell, &probe_args, PROBE_TIMEOUT) {
        let mut env_map = parse_null_env(&raw);
        let current_path = env_map.get("PATH").cloned().unwrap_or_default();
        env_map.insert("PATH".to_string(), merge_fallback_paths(&current_path));
        return ResolvedEnv {
            shell,
            env_map,
            source: EnvProbeSource::LoginShell,
            duration_ms: u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX),
        };
    }

    let mut env_map: HashMap<String, String> = std::env::vars().collect();
    for ephemeral in ["SHLVL", "PWD", "OLDPWD", "_"] {
        env_map.remove(ephemeral);
    }
    let current_path = env_map.get("PATH").cloned().unwrap_or_default();
    env_map.insert("PATH".to_string(), merge_fallback_paths(&current_path));

    ResolvedEnv {
        shell,
        env_map,
        source: EnvProbeSource::Fallback,
        duration_ms: u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX),
    }
}

fn resolve_default_shell(shell_override: Option<&str>) -> String {
    shell_override
        .map(str::to_string)
        .or_else(|| std::env::var("SHELL").ok().filter(|s| !s.trim().is_empty()))
        .unwrap_or_else(|| "/bin/zsh".to_string())
}

fn login_env_args(shell: &str) -> [&'static str; 4] {
    let base = Path::new(shell)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("zsh");
    match base {
        "fish" => ["-l", "-i", "-c", "env -0"],
        _ => ["-l", "-i", "-c", "command env -0"],
    }
}

fn run_probe_command(shell: &str, args: &[&str], timeout: Duration) -> Option<Vec<u8>> {
    let mut cmd = Command::new(shell);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = cmd.spawn().ok()?;
    let mut stdout = child.stdout.take()?;

    let reader = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        buf
    });

    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return reader.join().ok(),
            Ok(Some(_)) | Err(_) => return None,
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            Ok(None) => thread::sleep(Duration::from_millis(20)),
        }
    }
}

pub fn parse_null_env(raw: &[u8]) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for entry in raw.split(|b| *b == 0) {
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
    let mut ordered = Vec::new();
    for segment in existing.split(':').filter(|s| !s.is_empty()) {
        if seen.insert(segment.to_string()) {
            ordered.push(segment.to_string());
        }
    }
    for candidate in supplemental_paths() {
        let s = candidate.to_string_lossy().to_string();
        if candidate.is_dir() && seen.insert(s.clone()) {
            ordered.push(s);
        }
    }
    ordered.join(":")
}

fn supplemental_paths() -> Vec<PathBuf> {
    let mut paths = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/opt/homebrew/sbin"),
        PathBuf::from("/usr/local/bin"),
    ];
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        paths.push(home.join(".local/bin"));
        paths.push(home.join(".antigravity/antigravity/bin"));
        paths.push(home.join(".cargo/bin"));
        paths.push(home.join(".bun/bin"));
        paths.push(home.join(".fnm/aliases/default/bin"));
        paths.push(home.join(".volta/bin"));
        paths.push(home.join(".pyenv/shims"));
        if let Ok(entries) = std::fs::read_dir(home.join(".nvm/versions/node")) {
            let mut versions: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path().join("bin"))
                .filter(|p| p.is_dir())
                .collect();
            versions.sort();
            versions.reverse();
            paths.extend(versions);
        }
    }
    paths
}

pub fn find_executable_in_path(bin: &str, path_env: &str) -> Option<PathBuf> {
    for dir in path_env.split(':').filter(|s| !s.is_empty()) {
        let candidate = Path::new(dir).join(bin);
        if is_executable(&candidate) {
            return Some(candidate);
        }
    }
    None
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    path.metadata()
        .is_ok_and(|m| m.is_file() && (m.permissions().mode() & 0o111) != 0)
}

#[cfg(not(unix))]
fn is_executable(path: &Path) -> bool {
    path.is_file()
}

#[cfg(test)]
#[path = "env_probe_tests.rs"]
mod tests;
