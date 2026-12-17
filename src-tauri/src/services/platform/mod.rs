pub mod cli_installer;
pub mod ctl_client;
pub mod login_startup;
pub mod secret_store;
#[cfg(target_os = "windows")]
mod windows_dpapi;

use std::ffi::OsStr;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::contracts::AppSettings;

/// A non-interactive child of the desktop app. Callers can attach protocol pipes as needed.
pub(crate) fn background_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut command = Command::new(program);
    command.stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OpenTarget {
    Project(PathBuf),
    Scratch,
    Ssh(String),
}

#[derive(Debug, Default)]
struct BootOpenQueue {
    boot_consumed: bool,
    pending: Vec<OpenTarget>,
}

#[derive(Debug, Default)]
pub struct PlatformState {
    active_hotkey: Mutex<Option<String>>,
    hotkey_error: Mutex<Option<String>>,
    boot_queue: Mutex<BootOpenQueue>,
    quick_terminal_hide_on_blur: AtomicBool,
    quick_terminal_size: Mutex<(u32, u32)>,
    quick_terminal_size_dirty: AtomicBool,
    last_blur_hide_at: Mutex<Option<Instant>>,
    tray_opened_while_qt_visible: AtomicBool,
    omni_auto_mount_disabled: AtomicBool,
}

impl PlatformState {
    pub fn from_settings(settings: &AppSettings) -> Self {
        let state = Self::default();
        state.apply_settings_cache(settings);
        state
            .quick_terminal_size_dirty
            .store(false, Ordering::Release);
        state
    }

    pub fn apply_settings_cache(&self, settings: &AppSettings) {
        self.omni_auto_mount_disabled
            .store(!settings.omni_auto_mount_enabled, Ordering::Relaxed);
        self.quick_terminal_hide_on_blur
            .store(settings.quick_terminal_hide_on_blur, Ordering::Relaxed);
        let next = (
            settings.quick_terminal_width.clamp(520, 1600),
            settings.quick_terminal_height.clamp(260, 1000),
        );
        if let Ok(mut guard) = self.quick_terminal_size.lock() {
            if *guard != next {
                *guard = next;
                self.quick_terminal_size_dirty
                    .store(true, Ordering::Release);
            }
        }
    }

    pub fn set_hotkey_status(&self, active: Option<String>, error: Option<String>) {
        if let Ok(mut guard) = self.active_hotkey.lock() {
            *guard = active;
        }
        if let Ok(mut guard) = self.hotkey_error.lock() {
            *guard = error;
        }
    }

    pub fn active_hotkey(&self) -> Option<String> {
        self.active_hotkey.lock().ok().and_then(|g| g.clone())
    }

    pub fn hotkey_status(&self) -> (bool, Option<String>) {
        let active = self.active_hotkey().is_some();
        let error = self.hotkey_error.lock().ok().and_then(|g| g.clone());
        (active, error)
    }

    pub fn enqueue_pending_if_unbooted(&self, targets: Vec<OpenTarget>) -> bool {
        let Ok(mut guard) = self.boot_queue.lock() else {
            return false;
        };
        if guard.boot_consumed {
            return false;
        }
        for target in targets {
            if !guard.pending.contains(&target) {
                guard.pending.push(target);
            }
        }
        true
    }

    pub fn take_pending_and_mark_booted(&self) -> Vec<OpenTarget> {
        let Ok(mut guard) = self.boot_queue.lock() else {
            return Vec::new();
        };
        guard.boot_consumed = true;
        std::mem::take(&mut guard.pending)
    }

    pub fn hide_on_blur(&self) -> bool {
        self.quick_terminal_hide_on_blur.load(Ordering::Relaxed)
    }

    pub fn omni_auto_mount_enabled(&self) -> bool {
        !self.omni_auto_mount_disabled.load(Ordering::Relaxed)
    }

    pub fn quick_terminal_size(&self) -> (u32, u32) {
        self.quick_terminal_size
            .lock()
            .ok()
            .map_or((860, 460), |g| *g)
    }

    pub fn take_quick_terminal_size_dirty(&self) -> bool {
        self.quick_terminal_size_dirty.swap(false, Ordering::AcqRel)
    }

    pub fn mark_quick_terminal_blur_hidden(&self) {
        if let Ok(mut guard) = self.last_blur_hide_at.lock() {
            *guard = Some(Instant::now());
        }
    }

    pub fn was_blur_hidden_within(&self, window: Duration) -> bool {
        self.last_blur_hide_at
            .lock()
            .ok()
            .and_then(|g| *g)
            .is_some_and(|at| at.elapsed() <= window)
    }

    pub fn clear_quick_terminal_blur_hide(&self) {
        if let Ok(mut guard) = self.last_blur_hide_at.lock() {
            *guard = None;
        }
    }

    pub fn set_tray_opened_while_qt_visible(&self, visible: bool) {
        self.tray_opened_while_qt_visible
            .store(visible, Ordering::Release);
    }

    pub fn take_tray_opened_while_qt_visible(&self) -> bool {
        self.tray_opened_while_qt_visible
            .swap(false, Ordering::AcqRel)
    }
}

pub fn resolve_app_data_dir() -> PathBuf {
    if let Ok(explicit) = std::env::var("AITER_DATA_DIR") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
        PathBuf::from(home).join("Library/Application Support/com.sliver.aiter.desktop")
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            if !appdata.trim().is_empty() {
                return PathBuf::from(appdata).join("com.sliver.aiter.desktop");
            }
        }
        let home = std::env::var("USERPROFILE").unwrap_or_else(|_| "C:\\Temp".to_string());
        PathBuf::from(home).join("AppData\\Roaming\\com.sliver.aiter.desktop")
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
            if !xdg.trim().is_empty() {
                return PathBuf::from(xdg).join("com.sliver.aiter.desktop");
            }
        }
        let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
        PathBuf::from(home).join(".local/share/com.sliver.aiter.desktop")
    }
}

pub fn canonicalize_clean(path: impl AsRef<Path>) -> std::io::Result<PathBuf> {
    dunce::canonicalize(path.as_ref())
}

pub(crate) fn strip_windows_verbatim_prefix(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(prefix_len) = ["\\\\?\\UNC\\", "//?/UNC/"].iter().find_map(|prefix| {
        trimmed
            .get(..prefix.len())
            .filter(|head| head.eq_ignore_ascii_case(prefix))
            .map(|_| prefix.len())
    }) {
        return format!("//{}", &trimmed[prefix_len..]);
    }
    if let Some(rest) = trimmed
        .strip_prefix("\\\\?\\")
        .or_else(|| trimmed.strip_prefix("//?/"))
    {
        return rest.to_string();
    }
    trimmed.to_string()
}

pub(crate) fn normalize_path_key_with_case(raw: &str, fold_case: bool) -> String {
    let stripped = strip_windows_verbatim_prefix(raw);
    if stripped.is_empty() {
        return String::new();
    }
    let mut out = stripped.replace('\\', "/");
    while out.len() > 1 && out.ends_with('/') {
        let bytes = out.as_bytes();
        if bytes.len() == 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            break;
        }
        if out == "//" {
            break;
        }
        out.pop();
    }
    let bytes = out.as_bytes();
    if bytes.len() == 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        out.push('/');
    }
    if fold_case {
        out.make_ascii_lowercase();
    }
    out
}

#[must_use]
pub fn normalize_path_key(raw: &str) -> String {
    normalize_path_key_with_case(raw, cfg!(windows))
}

pub(crate) fn is_same_or_child_path_with_case(
    candidate: &str,
    root: &str,
    fold_case: bool,
) -> bool {
    let cand_key = normalize_path_key_with_case(candidate, fold_case);
    let root_key = normalize_path_key_with_case(root, fold_case);
    if cand_key.is_empty() || root_key.is_empty() {
        return false;
    }
    if cand_key == root_key {
        return true;
    }
    if root_key.ends_with('/') {
        cand_key.starts_with(&root_key)
    } else {
        cand_key
            .strip_prefix(&root_key)
            .is_some_and(|rest| rest.starts_with('/'))
    }
}

#[must_use]
pub fn is_same_or_child_path(candidate: &str, root: &str) -> bool {
    is_same_or_child_path_with_case(candidate, root, cfg!(windows))
}

fn non_empty_trimmed_path(raw: Option<&OsStr>) -> Option<PathBuf> {
    let s = raw?.to_string_lossy();
    let trimmed = s.trim();
    (!trimmed.is_empty()).then(|| PathBuf::from(trimmed))
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn resolve_home_dir_from_env<F>(
    is_windows: bool,
    userprofile: Option<&OsStr>,
    homedrive: Option<&OsStr>,
    homepath: Option<&OsStr>,
    home: Option<&OsStr>,
    current_dir: Option<PathBuf>,
    temp_dir: PathBuf,
    is_dir: F,
) -> PathBuf
where
    F: Fn(&Path) -> bool,
{
    if is_windows {
        let drive_home = match (homedrive, homepath) {
            (Some(drive), Some(path)) => {
                let d = drive.to_string_lossy();
                let p = path.to_string_lossy();
                let dt = d.trim();
                let pt = p.trim();
                if !dt.is_empty() && !pt.is_empty() {
                    Some(PathBuf::from(format!("{dt}{pt}")))
                } else {
                    None
                }
            }
            _ => None,
        };
        let valid_win_home = home.and_then(|val| {
            let s = val.to_string_lossy();
            let trimmed = s.trim();
            (!trimmed.is_empty() && !trimmed.starts_with('/')).then(|| PathBuf::from(trimmed))
        });
        for candidate in [
            non_empty_trimmed_path(userprofile),
            drive_home,
            valid_win_home,
        ]
        .into_iter()
        .flatten()
        {
            if is_dir(&candidate) {
                return dunce::simplified(&candidate).to_path_buf();
            }
        }
        let fallback = current_dir.filter(|dir| is_dir(dir)).unwrap_or(temp_dir);
        return dunce::simplified(&fallback).to_path_buf();
    }

    for candidate in [
        non_empty_trimmed_path(home),
        non_empty_trimmed_path(userprofile),
    ]
    .into_iter()
    .flatten()
    {
        if is_dir(&candidate) {
            return candidate;
        }
    }
    current_dir
        .filter(|dir| is_dir(dir))
        .unwrap_or_else(|| PathBuf::from("/"))
}

#[must_use]
pub fn resolve_home_dir_path() -> PathBuf {
    let userprofile = std::env::var_os("USERPROFILE");
    let homedrive = std::env::var_os("HOMEDRIVE");
    let homepath = std::env::var_os("HOMEPATH");
    let home = std::env::var_os("HOME");
    resolve_home_dir_from_env(
        cfg!(windows),
        userprofile.as_deref(),
        homedrive.as_deref(),
        homepath.as_deref(),
        home.as_deref(),
        std::env::current_dir().ok(),
        std::env::temp_dir(),
        Path::is_dir,
    )
}

#[must_use]
pub fn resolve_home_dir() -> String {
    resolve_home_dir_path().to_string_lossy().to_string()
}

#[must_use]
pub fn resolve_default_shell_for_platform(
    is_windows: bool,
    shell_override: Option<&str>,
    interactive_shell: Option<PathBuf>,
    env_shell: Option<&str>,
    env_comspec: Option<&str>,
    is_file: impl Fn(&Path) -> bool,
) -> String {
    if let Some(explicit) = shell_override.map(str::trim).filter(|s| !s.is_empty()) {
        return explicit.to_string();
    }
    if is_windows {
        if let Some(shell) = interactive_shell {
            return shell.to_string_lossy().into_owned();
        }
        if let Some(valid_env_shell) = env_shell
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.starts_with('/') && is_file(Path::new(s)))
        {
            return valid_env_shell.to_string();
        }
        return env_comspec
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map_or_else(|| "cmd.exe".to_string(), str::to_string);
    }
    if let Some(shell) = env_shell.map(str::trim).filter(|s| !s.is_empty()) {
        return shell.to_string();
    }
    resolve_unix_fallback_shell(cfg!(target_os = "macos"), is_file)
}

#[must_use]
pub fn resolve_unix_fallback_shell(is_macos: bool, is_file: impl Fn(&Path) -> bool) -> String {
    let candidates: [&str; 3] = if is_macos {
        ["/bin/zsh", "/bin/bash", "/bin/sh"]
    } else {
        ["/bin/bash", "/bin/sh", "/bin/zsh"]
    };
    for candidate in candidates {
        if is_file(Path::new(candidate)) {
            return candidate.to_string();
        }
    }
    "/bin/sh".to_string()
}

pub fn encode_query_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.bytes() {
        if matches!(
            byte,
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~'
        ) {
            out.push(char::from(byte));
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

pub fn percent_decode_utf8(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_nibble(bytes[i + 1]), hex_nibble(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

pub fn parse_open_url(raw: &str) -> Option<OpenTarget> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed == "aiter://scratch" || trimmed.starts_with("aiter://scratch?") {
        return Some(OpenTarget::Scratch);
    }
    if trimmed == "aiter://ssh" {
        return Some(OpenTarget::Ssh(String::new()));
    }
    if let Some(rest) = trimmed.strip_prefix("aiter://ssh?") {
        for pair in rest.split('&') {
            if let Some(val) = pair.strip_prefix("host=") {
                let decoded = percent_decode_utf8(&val.replace('+', "%20"))
                    .trim()
                    .to_string();
                if !decoded.is_empty() {
                    return Some(OpenTarget::Ssh(decoded));
                }
            }
        }
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix("aiter://open?") {
        for pair in rest.split('&') {
            if let Some(val) = pair.strip_prefix("path=") {
                let decoded = percent_decode_utf8(&val.replace('+', "%20"));
                let path = PathBuf::from(decoded);
                if path.is_dir() {
                    return Some(OpenTarget::Project(path));
                }
            }
        }
        return None;
    }
    if let Some(after_scheme) = trimmed.strip_prefix("file://") {
        let delim = [
            after_scheme.find('/'),
            after_scheme.find('\\'),
            after_scheme
                .as_bytes()
                .windows(3)
                .position(|w| w.eq_ignore_ascii_case(b"%2f") || w.eq_ignore_ascii_case(b"%5c")),
        ]
        .into_iter()
        .flatten()
        .min()?;
        let host = &after_scheme[..delim];
        let is_bare_drive = {
            let hb = host.as_bytes();
            (hb.len() == 2 && hb[0].is_ascii_alphabetic() && hb[1] == b':')
                || (hb.len() == 4
                    && hb[0].is_ascii_alphabetic()
                    && hb[1..].eq_ignore_ascii_case(b"%3a"))
        };
        if !host.is_empty()
            && !is_bare_drive
            && !host.eq_ignore_ascii_case("localhost")
            && host != "127.0.0.1"
        {
            return None;
        }
        let raw_path = if is_bare_drive {
            after_scheme
        } else {
            &after_scheme[delim..]
        };
        let mut decoded = percent_decode_utf8(raw_path);
        let db = decoded.as_bytes();
        if db.len() >= 3
            && (db[0] == b'/' || db[0] == b'\\')
            && db[1].is_ascii_alphabetic()
            && db[2] == b':'
        {
            decoded.remove(0);
        }
        let path = PathBuf::from(decoded);
        return path.is_dir().then_some(OpenTarget::Project(path));
    }
    let path = PathBuf::from(trimmed);
    path.is_dir().then_some(OpenTarget::Project(path))
}

pub fn parse_cli_args(args: &[String]) -> Vec<OpenTarget> {
    parse_cli_args_from(args, std::path::Path::new("."))
}

pub fn parse_cli_args_from(args: &[String], cwd: &std::path::Path) -> Vec<OpenTarget> {
    let mut targets = Vec::new();
    let mut iter = args.iter().skip(1);
    while let Some(arg) = iter.next() {
        if arg.starts_with("-psn_") {
            continue;
        }
        if arg == "--scratch" || arg == "-s" {
            targets.push(OpenTarget::Scratch);
            continue;
        }
        if arg == "ssh" {
            let host_arg = iter.next().map_or_default(|h| h.trim().to_string());
            targets.push(OpenTarget::Ssh(host_arg));
            continue;
        }
        let target = if arg.contains("://") || std::path::Path::new(arg).is_absolute() {
            parse_open_url(arg)
        } else {
            let path = cwd.join(arg);
            path.is_dir().then_some(OpenTarget::Project(path))
        };
        if let Some(target) = target {
            targets.push(target);
        }
    }
    targets
}

pub(crate) fn spawn_startup_temp_cleanup() {
    std::thread::spawn(|| {
        let tmp = std::env::temp_dir();
        let _ = crate::services::clipboard_service::cleanup_stale_clips(
            &tmp,
            std::time::Duration::from_hours(24),
        );
        let runtime_dir = resolve_app_data_dir().join("runtime");
        crate::services::pty_service::cleanup_stale_agy_logs(
            &tmp,
            std::time::Duration::from_hours(6),
        );
        crate::services::pty_service::cleanup_stale_agy_logs(
            &runtime_dir,
            std::time::Duration::from_hours(6),
        );
        crate::services::omni::cli_mount::cleanup_stale_omni_configs(
            &tmp,
            std::time::Duration::from_hours(12),
        );
        crate::services::omni::cli_mount::cleanup_stale_omni_configs(
            &runtime_dir,
            std::time::Duration::from_hours(12),
        );
    });
}

#[cfg(test)]
#[path = "platform_tests.rs"]
mod tests;
