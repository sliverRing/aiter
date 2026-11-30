pub mod cli_installer;
pub mod ctl_client;
pub mod login_startup;
pub mod secret_store;

use std::fmt::Write as _;
use std::path::PathBuf;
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

pub fn resolve_home_dir() -> String {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .map_or_else(|| "/".to_string(), |p| p.to_string_lossy().to_string())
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

#[cfg(test)]
#[path = "platform_tests.rs"]
mod tests;
