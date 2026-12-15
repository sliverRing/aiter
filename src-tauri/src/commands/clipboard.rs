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
        save_snapshot_image(snapshot, &project_root)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::ClipboardError, err.to_string()))?
}

fn save_snapshot_image(
    snapshot: clip::ClipSnapshot,
    project_root: &str,
) -> Result<Option<SavedClipboardImage>, AppError> {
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
        project_root,
        width,
        height,
        img.bytes.as_ref(),
    )
    .map(Some)
}

/// Read native file references or a screenshot as one clipboard snapshot.
#[tauri::command]
pub async fn clipboard_dialogue_attachments(
    project_root: String,
) -> Result<Vec<crate::contracts::OmniDialogueAttachment>, AppError> {
    use crate::contracts::{OmniAttachmentScope, OmniDialogueAttachment};
    tauri::async_runtime::spawn_blocking(move || {
        let snapshot = clip::read_snapshot(true)
            .map_err(|err| AppError::new(ErrorCode::ClipboardError, err.to_string()))?;
        if !snapshot.files.is_empty() {
            return Ok(snapshot
                .files
                .into_iter()
                .filter(|p| p.is_absolute())
                .map(|p| OmniDialogueAttachment {
                    scope: OmniAttachmentScope::Local,
                    path: p.to_string_lossy().into_owned(),
                    start_line: None,
                    end_line: None,
                })
                .collect());
        }
        let Some(saved) = save_snapshot_image(snapshot, &project_root)? else {
            return Ok(Vec::new());
        };
        Ok(vec![OmniDialogueAttachment {
            scope: OmniAttachmentScope::Temporary,
            path: saved.abs_path,
            start_line: None,
            end_line: None,
        }])
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::ClipboardError, err.to_string()))?
}
