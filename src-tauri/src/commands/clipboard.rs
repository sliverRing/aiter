#![allow(clippy::needless_pass_by_value)]

use crate::contracts::SavedClipboardImage;
use crate::error::{AppError, ErrorCode};
use crate::services::clipboard_service;
use crate::services::peer_link::beam::clip;

#[tauri::command]
pub async fn clipboard_save_image(
    project_root: String,
) -> Result<Option<SavedClipboardImage>, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(snapshot) = clip::read_snapshot(true) else {
            return Ok(None);
        };
        if !snapshot.files.is_empty() {
            return Ok(None);
        }
        let Some(img) = snapshot.image else {
            return Ok(None);
        };
        let width = u32::try_from(img.width)
            .map_err(|err| AppError::new(ErrorCode::ClipboardError, err.to_string()))?;
        let height = u32::try_from(img.height)
            .map_err(|err| AppError::new(ErrorCode::ClipboardError, err.to_string()))?;
        clipboard_service::save_rgba_as_png(
            &std::env::temp_dir(),
            &project_root,
            width,
            height,
            img.bytes.as_ref(),
        )
        .map(Some)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::ClipboardError, err.to_string()))?
}
