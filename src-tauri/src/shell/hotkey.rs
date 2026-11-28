use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

use crate::error::{AppError, ErrorCode};
use crate::AppState;

pub fn sync_quick_terminal_hotkey(
    app: &AppHandle,
    enabled: bool,
    raw_shortcut: &str,
) -> Result<(), AppError> {
    let platform = &app.state::<AppState>().platform;
    let trimmed = raw_shortcut.trim();
    let prev_raw = platform.active_hotkey();

    if enabled && !trimmed.is_empty() && prev_raw.as_deref() == Some(trimmed) {
        return Ok(());
    }

    if let Some(prev) = prev_raw {
        if let Ok(prev_shortcut) = prev.parse::<Shortcut>() {
            let _ = app.global_shortcut().unregister(prev_shortcut);
        }
    }

    if !enabled || trimmed.is_empty() {
        platform.set_hotkey_status(None, None);
        return Ok(());
    }

    let shortcut: Shortcut = match trimmed.parse() {
        Ok(s) => s,
        Err(err) => {
            let msg = format!("Invalid shortcut '{trimmed}': {err}");
            platform.set_hotkey_status(None, Some(msg.clone()));
            return Err(AppError::new(ErrorCode::InvalidInput, msg));
        }
    };

    match app.global_shortcut().register(shortcut) {
        Ok(()) => {
            platform.set_hotkey_status(Some(trimmed.to_string()), None);
            Ok(())
        }
        Err(err) => {
            let msg = err.to_string();
            platform.set_hotkey_status(None, Some(msg.clone()));
            Err(AppError::new(ErrorCode::InvalidInput, msg))
        }
    }
}
