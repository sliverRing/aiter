#![allow(clippy::needless_pass_by_value)]

use std::fs;
use std::path::Path;

use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, State};

use crate::contracts::{AppSettings, BackgroundMediaKind, BackgroundMediaMeta};
use crate::error::{AppError, ErrorCode};
use crate::services::platform;
use crate::AppState;

pub const MAX_BG_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
pub const MAX_BG_VIDEO_BYTES: u64 = 40 * 1024 * 1024;

pub fn validate_background_media_file(raw_path: &str) -> Result<BackgroundMediaMeta, AppError> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Background media path cannot be empty",
        ));
    }
    let path = Path::new(trimmed);
    let meta =
        fs::metadata(path).map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    if !meta.is_file() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Target path is not a regular file",
        ));
    }
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    let (kind, mime_type, max_bytes, max_mb) = match ext.as_str() {
        "png" => (
            BackgroundMediaKind::Image,
            "image/png",
            MAX_BG_IMAGE_BYTES,
            "20",
        ),
        "jpg" | "jpeg" => (
            BackgroundMediaKind::Image,
            "image/jpeg",
            MAX_BG_IMAGE_BYTES,
            "20",
        ),
        "webp" => (
            BackgroundMediaKind::Image,
            "image/webp",
            MAX_BG_IMAGE_BYTES,
            "20",
        ),
        "gif" => (
            BackgroundMediaKind::Image,
            "image/gif",
            MAX_BG_IMAGE_BYTES,
            "20",
        ),
        "avif" => (
            BackgroundMediaKind::Image,
            "image/avif",
            MAX_BG_IMAGE_BYTES,
            "20",
        ),
        "mp4" | "m4v" => (
            BackgroundMediaKind::Video,
            "video/mp4",
            MAX_BG_VIDEO_BYTES,
            "40",
        ),
        "webm" => (
            BackgroundMediaKind::Video,
            "video/webm",
            MAX_BG_VIDEO_BYTES,
            "40",
        ),
        "mov" => (
            BackgroundMediaKind::Video,
            "video/quicktime",
            MAX_BG_VIDEO_BYTES,
            "40",
        ),
        _ => {
            return Err(AppError::new(
                ErrorCode::BackgroundMediaUnsupported,
                "Unsupported background media format",
            ));
        }
    };
    let size_bytes = meta.len();
    if size_bytes > max_bytes {
        return Err(AppError::with_param(
            ErrorCode::BackgroundMediaTooLarge,
            format!("Background media exceeds {max_mb} MB limit"),
            "maxMb",
            max_mb,
        ));
    }
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(trimmed)
        .to_string();
    Ok(BackgroundMediaMeta {
        path: trimmed.to_string(),
        file_name,
        kind,
        mime_type: mime_type.to_string(),
        size_bytes,
    })
}

#[tauri::command]
pub async fn settings_inspect_background_media(
    path: String,
) -> Result<BackgroundMediaMeta, AppError> {
    tauri::async_runtime::spawn_blocking(move || validate_background_media_file(&path))
        .await
        .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?
}

#[tauri::command]
pub async fn settings_read_background_bytes(path: String) -> Result<Response, AppError> {
    let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, AppError> {
        let _ = validate_background_media_file(&path)?;
        fs::read(&path).map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))??;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub async fn settings_get(state: State<'_, AppState>) -> Result<AppSettings, AppError> {
    let cfg = state.config_service.clone();
    tauri::async_runtime::spawn_blocking(move || cfg.get_settings())
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?
}

#[tauri::command]
pub async fn settings_save(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<(), AppError> {
    let cfg = state.config_service.clone();
    let to_save = settings.clone();
    tauri::async_runtime::spawn_blocking(move || cfg.save_settings(&to_save))
        .await
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))??;

    let normalized = {
        let cfg_reload = state.config_service.clone();
        tauri::async_runtime::spawn_blocking(move || cfg_reload.get_settings())
            .await
            .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))??
    };

    state.platform.apply_settings_cache(&normalized);
    state
        .lsp_manager
        .set_idle_timeout_secs(normalized.lsp_idle_timeout_secs);
    let _ = platform::menu::sync_app_menu(&app, normalized.locale);
    let tray_res = platform::tray::sync_tray(&app, normalized.tray_enabled, normalized.locale);
    let hotkey_res = platform::hotkey::sync_quick_terminal_hotkey(
        &app,
        normalized.quick_terminal_enabled,
        &normalized.quick_terminal_hotkey,
    );
    if !normalized.quick_terminal_enabled {
        platform::quick_terminal::destroy_quick_terminal(&app);
    }
    let _ = app.emit("settings-changed", &normalized);
    tray_res?;
    hotkey_res
}

#[cfg(test)]
mod tests {
    use super::{validate_background_media_file, MAX_BG_IMAGE_BYTES};
    use crate::contracts::BackgroundMediaKind;
    use crate::error::ErrorCode;
    use std::fs::{self, File};

    #[test]
    fn validates_background_media_format_and_size_caps() -> Result<(), Box<dyn std::error::Error>> {
        let dir = std::env::temp_dir().join(format!("aiter-bg-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir)?;

        let img_path = dir.join("wall.webp");
        fs::write(&img_path, b"webp-bytes")?;
        let img_meta = validate_background_media_file(&img_path.to_string_lossy())?;
        assert_eq!(img_meta.kind, BackgroundMediaKind::Image);
        assert_eq!(img_meta.mime_type, "image/webp");

        let vid_path = dir.join("loop.mp4");
        fs::write(&vid_path, b"mp4-bytes")?;
        let vid_meta = validate_background_media_file(&vid_path.to_string_lossy())?;
        assert_eq!(vid_meta.kind, BackgroundMediaKind::Video);

        let bad_ext = dir.join("script.sh");
        fs::write(&bad_ext, b"echo hi")?;
        let err_ext = validate_background_media_file(&bad_ext.to_string_lossy());
        assert!(matches!(
            err_ext,
            Err(ref e) if e.code == ErrorCode::BackgroundMediaUnsupported
        ));

        let huge_img = dir.join("huge.png");
        let f = File::create(&huge_img)?;
        f.set_len(MAX_BG_IMAGE_BYTES + 1024)?;
        let err_size = validate_background_media_file(&huge_img.to_string_lossy());
        assert!(matches!(
            err_size,
            Err(ref e) if e.code == ErrorCode::BackgroundMediaTooLarge
        ));

        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }
}
