#![allow(clippy::needless_pass_by_value)]

use tauri::{State, Window};

use crate::contracts::{
    ContentReplaceRequest, ContentReplaceResult, ContentSearchRequest, ContentSearchResult,
    DirEntryNode, FileChunkReadResult, FileReadResult, FormatFileResult, FsEntryKind,
    FuzzyFileMatch, ImagePreviewResult, MediaPreviewResult,
};
use crate::error::{AppError, ErrorCode};
use crate::services::{fs_format, fs_media};
use crate::AppState;

#[tauri::command]
pub async fn fs_read_dir(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    rel_dir: String,
    show_ignored: bool,
) -> Result<Vec<DirEntryNode>, AppError> {
    let provider = state
        .window_registry
        .resolve_fs_provider(Some(window.label()), &project_root)?;
    tauri::async_runtime::spawn_blocking(move || provider.read_dir(&rel_dir, show_ignored))
        .await
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_fuzzy_search(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    query: String,
    limit: u32,
) -> Result<Vec<FuzzyFileMatch>, AppError> {
    let provider = state
        .window_registry
        .resolve_fs_provider(Some(window.label()), &project_root)?;
    tauri::async_runtime::spawn_blocking(move || provider.fuzzy_search(&query, limit))
        .await
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_create_entry(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    rel_path: String,
    kind: FsEntryKind,
) -> Result<(), AppError> {
    let provider = state
        .window_registry
        .resolve_fs_provider(Some(window.label()), &project_root)?;
    tauri::async_runtime::spawn_blocking(move || provider.create_entry(&rel_path, kind))
        .await
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_rename_entry(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    old_rel_path: String,
    new_rel_path: String,
) -> Result<(), AppError> {
    let provider = state
        .window_registry
        .resolve_fs_provider(Some(window.label()), &project_root)?;
    tauri::async_runtime::spawn_blocking(move || {
        provider.rename_entry(&old_rel_path, &new_rel_path)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_trash_entry(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    rel_path: String,
) -> Result<(), AppError> {
    let provider = state
        .window_registry
        .resolve_fs_provider(Some(window.label()), &project_root)?;
    tauri::async_runtime::spawn_blocking(move || provider.trash_entry(&rel_path))
        .await
        .map_err(|err| AppError::new(ErrorCode::TrashFailed, err.to_string()))?
}

#[tauri::command]
pub async fn fs_reveal_in_os(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    rel_path: String,
) -> Result<(), AppError> {
    if project_root == fs_media::EXTERNAL_FILE_ROOT {
        return tauri::async_runtime::spawn_blocking(move || {
            let target = fs_media::resolve_external_read_path(&rel_path)?;
            tauri_plugin_opener::reveal_item_in_dir(&target)
                .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))
        })
        .await
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    }
    let provider = state
        .window_registry
        .resolve_fs_provider(Some(window.label()), &project_root)?;
    tauri::async_runtime::spawn_blocking(move || {
        let target = provider.resolve_local_path(&rel_path, true)?;
        tauri_plugin_opener::reveal_item_in_dir(&target)
            .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_open_in_os(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    rel_path: String,
) -> Result<(), AppError> {
    if project_root == fs_media::EXTERNAL_FILE_ROOT {
        return tauri::async_runtime::spawn_blocking(move || {
            let target = fs_media::resolve_external_read_path(&rel_path)?;
            tauri_plugin_opener::open_path(&target, None::<&str>)
                .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))
        })
        .await
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    }
    let provider = state
        .window_registry
        .resolve_fs_provider(Some(window.label()), &project_root)?;
    tauri::async_runtime::spawn_blocking(move || {
        let target = provider.resolve_local_path(&rel_path, true)?;
        tauri_plugin_opener::open_path(&target, None::<&str>)
            .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_read_file(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    rel_path: String,
) -> Result<FileReadResult, AppError> {
    let provider = state
        .window_registry
        .resolve_fs_provider(Some(window.label()), &project_root)?;
    tauri::async_runtime::spawn_blocking(move || provider.read_file(&rel_path))
        .await
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_read_file_chunk(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    rel_path: String,
    offset: Option<u64>,
    max_bytes: Option<u32>,
    from_end: bool,
) -> Result<FileChunkReadResult, AppError> {
    let provider = state
        .window_registry
        .resolve_fs_provider(Some(window.label()), &project_root)?;
    tauri::async_runtime::spawn_blocking(move || {
        provider.read_file_chunk(&rel_path, offset, max_bytes, from_end)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_write_file(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    rel_path: String,
    content: String,
) -> Result<(), AppError> {
    let provider = state
        .window_registry
        .resolve_fs_provider(Some(window.label()), &project_root)?;
    tauri::async_runtime::spawn_blocking(move || provider.write_file(&rel_path, &content))
        .await
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_search_content(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    req: ContentSearchRequest,
) -> Result<ContentSearchResult, AppError> {
    let provider = state
        .window_registry
        .resolve_fs_provider(Some(window.label()), &project_root)?;
    tauri::async_runtime::spawn_blocking(move || provider.search_content(&req))
        .await
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_replace_content(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    req: ContentReplaceRequest,
) -> Result<ContentReplaceResult, AppError> {
    let provider = state
        .window_registry
        .resolve_fs_provider(Some(window.label()), &project_root)?;
    tauri::async_runtime::spawn_blocking(move || provider.replace_content(&req))
        .await
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_read_image_preview(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    rel_path: String,
) -> Result<ImagePreviewResult, AppError> {
    let provider = state
        .window_registry
        .resolve_fs_provider(Some(window.label()), &project_root)?;
    tauri::async_runtime::spawn_blocking(move || provider.read_image_preview(&rel_path))
        .await
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_read_external_file(abs_path: String) -> Result<FileReadResult, AppError> {
    tauri::async_runtime::spawn_blocking(move || fs_media::read_external_file(&abs_path))
        .await
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_read_external_file_chunk(
    abs_path: String,
    offset: Option<u64>,
    max_bytes: Option<u32>,
    from_end: bool,
) -> Result<FileChunkReadResult, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        fs_media::read_external_file_chunk(&abs_path, offset, max_bytes, from_end)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_read_external_image_preview(
    abs_path: String,
) -> Result<ImagePreviewResult, AppError> {
    tauri::async_runtime::spawn_blocking(move || fs_media::read_external_image_preview(&abs_path))
        .await
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_prepare_media_preview(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    rel_path: String,
) -> Result<MediaPreviewResult, AppError> {
    let registry = std::sync::Arc::clone(&state.media_preview_registry);
    let win_label = window.label().to_string();
    if project_root == fs_media::EXTERNAL_FILE_ROOT {
        return tauri::async_runtime::spawn_blocking(move || {
            let target = fs_media::resolve_external_read_path(&rel_path)?;
            let display_path = target.to_string_lossy().replace('\\', "/");
            fs_media::prepare_media_preview_for_window(
                &registry,
                Some(&win_label),
                target,
                display_path,
                fs_media::MAX_MEDIA_PREVIEW_BYTES,
            )
        })
        .await
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    }
    let provider = state
        .window_registry
        .resolve_fs_provider(Some(&win_label), &project_root)?;
    tauri::async_runtime::spawn_blocking(move || {
        let target = provider.resolve_local_path(&rel_path, true)?;
        fs_media::prepare_media_preview_for_window(
            &registry,
            Some(&win_label),
            target,
            rel_path,
            fs_media::MAX_MEDIA_PREVIEW_BYTES,
        )
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}

#[tauri::command]
pub async fn fs_format_file(
    window: Window,
    state: State<'_, AppState>,
    project_root: String,
    rel_path: String,
    content: String,
) -> Result<FormatFileResult, AppError> {
    let provider = state
        .window_registry
        .resolve_fs_provider(Some(window.label()), &project_root)?;
    let is_remote = provider.is_remote();
    let root = if is_remote {
        std::env::temp_dir().to_string_lossy().to_string()
    } else {
        provider.root().to_string()
    };
    let env_service = state.env_service.clone();
    let cfg_service = state.config_service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let resolved_env = env_service.get_or_probe();
        let trusted = !is_remote && cfg_service.is_local_binaries_trusted(&root);
        fs_format::format_file_content(&root, &rel_path, &content, &resolved_env, trusted)
    })
    .await
    .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?
}
