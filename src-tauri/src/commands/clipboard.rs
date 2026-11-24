#![allow(clippy::needless_pass_by_value)]

use tauri::AppHandle;
use tauri_plugin_clipboard_manager::ClipboardExt;

use crate::contracts::SavedClipboardImage;
use crate::error::{AppError, ErrorCode};
use crate::services::clipboard_service;

#[tauri::command]
pub async fn clipboard_save_image(
    app: AppHandle,
    project_root: String,
) -> Result<Option<SavedClipboardImage>, AppError> {
    if app
        .clipboard()
        .read_text()
        .is_ok_and(|text| !text.trim().is_empty())
    {
        return Ok(None);
    }

    let Ok(img) = app.clipboard().read_image() else {
        return Ok(None);
    };

    let width = img.width();
    let height = img.height();
    let rgba = img.rgba().to_vec();

    tauri::async_runtime::spawn_blocking(move || {
        clipboard_service::save_rgba_as_png(
            &std::env::temp_dir(),
            &project_root,
            width,
            height,
            &rgba,
        )
        .map(Some)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::ClipboardError, err.to_string()))?
}
