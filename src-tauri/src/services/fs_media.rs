use std::collections::VecDeque;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use uuid::Uuid;

use crate::contracts::{
    FileChunkReadResult, FileReadResult, ImagePreviewResult, MediaPreviewKind, MediaPreviewResult,
};
use crate::error::{AppError, ErrorCode};
use crate::services::ide_bridge::sensitive;
use crate::services::platform::{canonicalize_clean, resolve_home_dir_path};
use crate::services::{fs_format, fs_service};

pub const EXTERNAL_FILE_ROOT: &str = "__aiter_external__";
pub const MAX_MEDIA_PREVIEW_BYTES: u64 = 200 * 1024 * 1024;
pub const MAX_RANGE_CHUNK_BYTES: u64 = 4 * 1024 * 1024;
const MAX_REGISTERED_MEDIA_TOKENS: usize = 64;

#[derive(Debug, Clone)]
pub struct RegisteredMedia {
    pub path: PathBuf,
    pub mime: &'static str,
    pub byte_size: u64,
    pub window_label: Option<String>,
}

#[derive(Debug, Default)]
pub struct MediaPreviewRegistry {
    entries: Mutex<VecDeque<(String, RegisteredMedia)>>,
}

impl MediaPreviewRegistry {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register(&self, path: PathBuf, mime: &'static str, byte_size: u64) -> String {
        self.register_for_window(None, path, mime, byte_size)
    }

    pub fn register_for_window(
        &self,
        window_label: Option<&str>,
        path: PathBuf,
        mime: &'static str,
        byte_size: u64,
    ) -> String {
        let token = Uuid::new_v4().to_string();
        let owner = window_label
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        if let Ok(mut guard) = self.entries.lock() {
            if guard.len() >= MAX_REGISTERED_MEDIA_TOKENS {
                guard.pop_front();
            }
            guard.push_back((
                token.clone(),
                RegisteredMedia {
                    path,
                    mime,
                    byte_size,
                    window_label: owner,
                },
            ));
        }
        token
    }

    #[must_use]
    pub fn get(&self, token: &str) -> Option<RegisteredMedia> {
        let guard = self.entries.lock().ok()?;
        guard
            .iter()
            .rev()
            .find(|(id, _)| id == token)
            .map(|(_, entry)| entry.clone())
    }

    pub fn remove_window(&self, window_label: &str) {
        if let Ok(mut guard) = self.entries.lock() {
            guard.retain(|(_, entry)| entry.window_label.as_deref() != Some(window_label));
        }
    }
}

fn expand_home_prefix(raw: &str) -> Option<PathBuf> {
    let rest = raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\"))?;
    Some(resolve_home_dir_path().join(rest))
}

/// Validates and canonicalizes a user-clicked local file path outside `project_root`.
/// Only non-sensitive regular files are allowed.
pub fn resolve_external_read_path(raw_path: &str) -> Result<PathBuf, AppError> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "File path cannot be empty",
        ));
    }
    let candidate = if trimmed == "~" {
        resolve_home_dir_path()
    } else {
        expand_home_prefix(trimmed).unwrap_or_else(|| PathBuf::from(trimmed))
    };
    if !candidate.is_absolute() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "External preview path must be absolute",
        ));
    }
    let canon = canonicalize_clean(&candidate)
        .map_err(|err| AppError::new(ErrorCode::FsError, format!("Path does not exist: {err}")))?;
    if sensitive::is_sensitive_path(&canon.to_string_lossy()) {
        return Err(AppError::new(
            ErrorCode::PathOutOfBounds,
            "Access to sensitive credential file is restricted",
        ));
    }
    let meta =
        fs::metadata(&canon).map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    if !meta.is_file() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Target path is not a regular file",
        ));
    }
    Ok(canon)
}

fn format_display_path(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

pub fn read_external_file(abs_path: &str) -> Result<FileReadResult, AppError> {
    let target = resolve_external_read_path(abs_path)?;
    let display = format_display_path(&target);
    fs_service::read_file_at_path(&target, display)
}

pub fn read_external_file_chunk(
    abs_path: &str,
    offset: Option<u64>,
    max_bytes: Option<u32>,
    from_end: bool,
) -> Result<FileChunkReadResult, AppError> {
    let target = resolve_external_read_path(abs_path)?;
    let display = format_display_path(&target);
    fs_service::read_file_chunk_at_path(&target, display, offset, max_bytes, from_end)
}

pub fn read_external_image_preview(abs_path: &str) -> Result<ImagePreviewResult, AppError> {
    let mime = fs_format::image_mime_for_path(abs_path).ok_or_else(|| {
        AppError::new(
            ErrorCode::InvalidInput,
            "Unsupported image format for preview",
        )
    })?;
    let target = resolve_external_read_path(abs_path)?;
    let display = format_display_path(&target);
    fs_format::read_image_preview_at_path(&target, display, mime)
}

#[must_use]
pub fn media_kind_and_mime_for_path(path: &str) -> Option<(MediaPreviewKind, &'static str)> {
    let ext = Path::new(path)
        .extension()
        .and_then(|s| s.to_str())
        .map(str::to_ascii_lowercase)?;
    match ext.as_str() {
        "mp4" | "m4v" => Some((MediaPreviewKind::Video, "video/mp4")),
        "webm" => Some((MediaPreviewKind::Video, "video/webm")),
        "mov" => Some((MediaPreviewKind::Video, "video/quicktime")),
        "ogv" => Some((MediaPreviewKind::Video, "video/ogg")),
        "mp3" => Some((MediaPreviewKind::Audio, "audio/mpeg")),
        "wav" => Some((MediaPreviewKind::Audio, "audio/wav")),
        "ogg" => Some((MediaPreviewKind::Audio, "audio/ogg")),
        "m4a" => Some((MediaPreviewKind::Audio, "audio/mp4")),
        "flac" => Some((MediaPreviewKind::Audio, "audio/flac")),
        "aac" => Some((MediaPreviewKind::Audio, "audio/aac")),
        _ => None,
    }
}

fn build_media_stream_url(token: &str) -> String {
    #[cfg(target_os = "windows")]
    {
        format!("http://aiter-media.localhost/{token}")
    }
    #[cfg(not(target_os = "windows"))]
    {
        format!("aiter-media://localhost/{token}")
    }
}

pub fn prepare_media_preview_at_path(
    registry: &MediaPreviewRegistry,
    target: PathBuf,
    display_path: String,
    max_bytes: u64,
) -> Result<MediaPreviewResult, AppError> {
    prepare_media_preview_for_window(registry, None, target, display_path, max_bytes)
}

pub fn prepare_media_preview_for_window(
    registry: &MediaPreviewRegistry,
    window_label: Option<&str>,
    target: PathBuf,
    display_path: String,
    max_bytes: u64,
) -> Result<MediaPreviewResult, AppError> {
    let (kind, mime) = media_kind_and_mime_for_path(&display_path).ok_or_else(|| {
        AppError::new(
            ErrorCode::InvalidInput,
            "Unsupported media format for preview",
        )
    })?;
    let meta =
        fs::metadata(&target).map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    if !meta.is_file() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Target media path is not a regular file",
        ));
    }
    let byte_size = meta.len();
    if byte_size > max_bytes {
        return Ok(MediaPreviewResult {
            rel_path: display_path,
            kind,
            mime_type: mime.to_string(),
            byte_size,
            max_bytes,
            too_large: true,
            stream_url: None,
        });
    }
    let token = registry.register_for_window(window_label, target, mime, byte_size);
    Ok(MediaPreviewResult {
        rel_path: display_path,
        kind,
        mime_type: mime.to_string(),
        byte_size,
        max_bytes,
        too_large: false,
        stream_url: Some(build_media_stream_url(&token)),
    })
}

pub enum ParsedByteRange {
    Inclusive(u64, u64),
    Unsatisfiable,
}

#[must_use]
pub fn parse_range_header(header_val: &str, total: u64) -> ParsedByteRange {
    if total == 0 {
        return ParsedByteRange::Unsatisfiable;
    }
    let Some(spec) = header_val.trim().strip_prefix("bytes=") else {
        return ParsedByteRange::Unsatisfiable;
    };
    let first = spec.split(',').next().unwrap_or_default().trim();
    let Some((start_raw, end_raw)) = first.split_once('-') else {
        return ParsedByteRange::Unsatisfiable;
    };
    let start_str = start_raw.trim();
    let end_str = end_raw.trim();

    if start_str.is_empty() {
        let Ok(suffix) = end_str.parse::<u64>() else {
            return ParsedByteRange::Unsatisfiable;
        };
        if suffix == 0 {
            return ParsedByteRange::Unsatisfiable;
        }
        let start = total.saturating_sub(suffix);
        return ParsedByteRange::Inclusive(start, total - 1);
    }

    let Ok(start) = start_str.parse::<u64>() else {
        return ParsedByteRange::Unsatisfiable;
    };
    if start >= total {
        return ParsedByteRange::Unsatisfiable;
    }
    let end = if end_str.is_empty() {
        total - 1
    } else {
        let Ok(parsed_end) = end_str.parse::<u64>() else {
            return ParsedByteRange::Unsatisfiable;
        };
        if parsed_end < start {
            return ParsedByteRange::Unsatisfiable;
        }
        parsed_end.min(total - 1)
    };
    ParsedByteRange::Inclusive(start, end)
}

pub fn read_file_slice(path: &Path, start: u64, len: usize) -> Result<Vec<u8>, std::io::Error> {
    let mut file = File::open(path)?;
    file.seek(SeekFrom::Start(start))?;
    let mut buf = Vec::with_capacity(len);
    file.take(u64::try_from(len).unwrap_or(u64::MAX))
        .read_to_end(&mut buf)?;
    Ok(buf)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn resolves_external_regular_files_and_rejects_traversal_and_dirs() -> Result<(), String> {
        let dir = TempDir::new().map_err(|e| e.to_string())?;
        let file = dir.path().join("note.txt");
        fs::write(&file, "hello external\n").map_err(|e| e.to_string())?;

        assert!(resolve_external_read_path("").is_err());
        assert!(resolve_external_read_path("relative/note.txt").is_err());
        assert!(resolve_external_read_path(&dir.path().to_string_lossy()).is_err());
        let with_parent = format!("{}/../note.txt", dir.path().to_string_lossy());
        assert!(resolve_external_read_path(&with_parent).is_err());

        let loaded = read_external_file(&file.to_string_lossy()).map_err(|e| e.message)?;
        assert_eq!(loaded.content, "hello external\n");
        assert!(!loaded.is_binary);

        let chunk = read_external_file_chunk(&file.to_string_lossy(), Some(6), Some(16_384), false)
            .map_err(|e| e.message)?;
        assert_eq!(chunk.content, "external\n");
        Ok(())
    }

    #[test]
    fn reads_external_image_and_enforces_20mb_limit() -> Result<(), String> {
        let dir = TempDir::new().map_err(|e| e.to_string())?;
        let small = dir.path().join("clip.png");
        fs::write(&small, b"\x89PNG\r\n\x1a\n").map_err(|e| e.to_string())?;
        let img = read_external_image_preview(&small.to_string_lossy()).map_err(|e| e.message)?;
        assert_eq!(img.mime_type, "image/png");
        assert_eq!(img.byte_size, 8);
        assert!(img.data_url.starts_with("data:image/png;base64,"));

        let oversized = dir.path().join("huge.png");
        let f = File::create(&oversized).map_err(|e| e.to_string())?;
        f.set_len(fs_format::MAX_IMAGE_PREVIEW_BYTES + 1)
            .map_err(|e| e.to_string())?;
        assert!(read_external_image_preview(&oversized.to_string_lossy()).is_err());
        Ok(())
    }

    #[test]
    fn prepares_media_preview_tokens_and_checks_max_size() -> Result<(), String> {
        let dir = TempDir::new().map_err(|e| e.to_string())?;
        let video = dir.path().join("clip.mp4");
        fs::write(&video, b"0123456789abcdef").map_err(|e| e.to_string())?;

        let registry = MediaPreviewRegistry::new();
        let prep = prepare_media_preview_at_path(
            &registry,
            video.clone(),
            video.to_string_lossy().to_string(),
            MAX_MEDIA_PREVIEW_BYTES,
        )
        .map_err(|e| e.message)?;
        assert!(!prep.too_large);
        assert_eq!(prep.kind, MediaPreviewKind::Video);
        assert_eq!(prep.mime_type, "video/mp4");
        let url = prep.stream_url.ok_or("missing stream url")?;
        let token = url.rsplit('/').next().ok_or("missing token")?.to_string();
        assert!(registry.get(&token).is_some());

        let large_prep = prepare_media_preview_at_path(&registry, video, "clip.mp4".to_string(), 8)
            .map_err(|e| e.message)?;
        assert!(large_prep.too_large);
        assert!(large_prep.stream_url.is_none());

        // Legitimate `..` segments pointing to an existing regular file resolve cleanly
        let nested = dir.path().join("sub");
        fs::create_dir_all(&nested).map_err(|e| e.to_string())?;
        let via_parent = nested.join("..").join("note.txt");
        fs::write(dir.path().join("note.txt"), "ok").map_err(|e| e.to_string())?;
        assert!(resolve_external_read_path(&via_parent.to_string_lossy()).is_ok());

        // Sensitive credential files are rejected even when canonicalized
        let secret_key = dir.path().join("id_ed25519");
        fs::write(&secret_key, "PRIVATE").map_err(|e| e.to_string())?;
        assert!(resolve_external_read_path(&secret_key.to_string_lossy()).is_err());

        // Window cleanup removes owned media tokens while keeping others
        let win_a = dir.path().join("a.mp4");
        let win_b = dir.path().join("b.mp4");
        fs::write(&win_a, b"aaaa").map_err(|e| e.to_string())?;
        fs::write(&win_b, b"bbbb").map_err(|e| e.to_string())?;
        let tok_a = registry.register_for_window(Some("win-a"), win_a, "video/mp4", 4);
        let tok_b = registry.register_for_window(Some("win-b"), win_b, "video/mp4", 4);
        registry.remove_window("win-a");
        assert!(registry.get(&tok_a).is_none());
        assert!(registry.get(&tok_b).is_some());
        Ok(())
    }
}
