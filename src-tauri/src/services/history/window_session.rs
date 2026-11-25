use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::contracts::{SavedWindowEntry, WindowRestorePlan};
use crate::error::{AppError, ErrorCode};
use crate::services::config_io::write_json_atomic;

pub const CRASH_WINDOW_SECS: i64 = 10;
pub const CRASH_THRESHOLD: usize = 2;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WindowsSessionFile {
    #[serde(default)]
    windows: Vec<SavedWindowEntry>,
    #[serde(default)]
    clean_quit: bool,
    #[serde(default)]
    unacked_boot_epochs: Vec<i64>,
}

fn session_file_path(data_dir: &Path) -> PathBuf {
    data_dir.join("windows_session.json")
}

fn quarantine_session_file(data_dir: &Path, src: &Path, tag: &str, now_epoch: i64) {
    let q_dir = data_dir.join("quarantine");
    if fs::create_dir_all(&q_dir).is_ok() {
        let dest = q_dir.join(format!("windows_session-{tag}-{now_epoch}.json"));
        let _ = fs::rename(src, dest);
    }
}

fn read_session_lenient(path: &Path) -> WindowsSessionFile {
    if !path.exists() {
        return WindowsSessionFile::default();
    }
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<WindowsSessionFile>(&raw).ok())
        .unwrap_or_default()
}

pub fn begin_boot_and_build_restore_plan(
    data_dir: &Path,
    now_epoch_secs: i64,
) -> Result<WindowRestorePlan, AppError> {
    let path = session_file_path(data_dir);
    if !path.exists() {
        let next = WindowsSessionFile {
            windows: Vec::new(),
            clean_quit: false,
            unacked_boot_epochs: vec![now_epoch_secs],
        };
        write_json_atomic(&path, &next)?;
        return Ok(WindowRestorePlan::default());
    }

    let raw = fs::read_to_string(&path)
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
    let Ok(mut session) = serde_json::from_str::<WindowsSessionFile>(&raw) else {
        quarantine_session_file(data_dir, &path, "corrupt", now_epoch_secs);
        let reset = WindowsSessionFile {
            windows: Vec::new(),
            clean_quit: false,
            unacked_boot_epochs: vec![now_epoch_secs],
        };
        write_json_atomic(&path, &reset)?;
        return Ok(WindowRestorePlan {
            windows: Vec::new(),
            quarantined: true,
            quarantine_reason: Some("corrupt".to_string()),
        });
    };

    let min_epoch = now_epoch_secs.saturating_sub(CRASH_WINDOW_SECS);
    let max_epoch = now_epoch_secs.saturating_add(1);
    let mut recent: Vec<i64> = session
        .unacked_boot_epochs
        .iter()
        .copied()
        .filter(|ts| *ts >= min_epoch && *ts <= max_epoch)
        .collect();

    if recent.len() >= CRASH_THRESHOLD {
        quarantine_session_file(data_dir, &path, "crashloop", now_epoch_secs);
        let reset = WindowsSessionFile::default();
        write_json_atomic(&path, &reset)?;
        return Ok(WindowRestorePlan {
            windows: Vec::new(),
            quarantined: true,
            quarantine_reason: Some("crash-loop".to_string()),
        });
    }

    recent.push(now_epoch_secs);
    let windows = std::mem::take(&mut session.windows);
    let next = WindowsSessionFile {
        windows: windows.clone(),
        clean_quit: session.clean_quit,
        unacked_boot_epochs: recent,
    };
    write_json_atomic(&path, &next)?;

    Ok(WindowRestorePlan {
        windows,
        quarantined: false,
        quarantine_reason: None,
    })
}

pub fn ack_boot_heartbeat(data_dir: &Path) -> Result<(), AppError> {
    let path = session_file_path(data_dir);
    let mut session = read_session_lenient(&path);
    if !session.unacked_boot_epochs.is_empty() {
        session.unacked_boot_epochs.clear();
        write_json_atomic(&path, &session)?;
    }
    Ok(())
}

pub fn save_window_session(
    data_dir: &Path,
    windows: Vec<SavedWindowEntry>,
    clean_quit: bool,
) -> Result<(), AppError> {
    let path = session_file_path(data_dir);
    let current = read_session_lenient(&path);
    let next = WindowsSessionFile {
        windows,
        clean_quit,
        unacked_boot_epochs: if clean_quit {
            Vec::new()
        } else {
            current.unacked_boot_epochs
        },
    };
    write_json_atomic(&path, &next)
}

pub fn remove_window_from_session(data_dir: &Path, window_label: &str) -> Result<(), AppError> {
    let path = session_file_path(data_dir);
    if !path.exists() {
        return Ok(());
    }
    let mut session = read_session_lenient(&path);
    let before = session.windows.len();
    session.windows.retain(|w| w.window_label != window_label);
    if session.windows.len() != before {
        write_json_atomic(&path, &session)?;
    }
    Ok(())
}
