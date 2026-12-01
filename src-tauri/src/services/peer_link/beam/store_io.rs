//! Staging paths, MIME sniffing (BEAM-07), download file allocation, and OS clipboard I/O.

use std::fmt::Write as _;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use arboard::ImageData;
use sha2::{Digest, Sha256};

use crate::contracts::PeerBeamKind;
use crate::error::{AppError, ErrorCode};

use super::clip::{change_token, write_formats};
use super::wire::BeamHeader;
#[cfg(test)]
use super::wire::BeamSource;
use super::{decode_clipboard_png, ClipBundle};

pub(crate) enum ClipboardContent<'a> {
    Text(&'a str),
    Image(ImageData<'static>),
}

pub(crate) fn write_system_clipboard(content: ClipboardContent<'_>) -> Result<(), arboard::Error> {
    match content {
        ClipboardContent::Text(text) => write_formats(Some(text), None, None, None),
        ClipboardContent::Image(image) => write_formats(None, None, None, Some(&image)),
    }
}

/// Applies an auto-clipboard `ClipBundle` to the OS pasteboard and returns the new OS change token.
pub(crate) fn apply_clipboard_bundle(bundle: &ClipBundle) -> Result<Option<u64>, AppError> {
    let image = bundle
        .png
        .as_deref()
        .map(decode_clipboard_png)
        .transpose()?;
    write_formats(
        bundle.text.as_deref(),
        bundle.html.as_deref(),
        bundle.png.as_deref(),
        image.as_ref(),
    )
    .map_err(|err| AppError::new(ErrorCode::ClipboardError, err.to_string()))?;
    Ok(change_token())
}

/// Deterministic staging `.part` path per `(peer_id, beam_id)` for resumable transfers.
pub(crate) fn stage_part_path(peer_id: &str, beam_id: &str) -> PathBuf {
    let dir = stage_dir();
    let _ = fs::create_dir_all(&dir);
    let key = stage_hash(peer_id, beam_id);
    dir.join(format!("{key}.part"))
}

pub(crate) fn stage_ready_path(peer_id: &str, beam_id: &str) -> PathBuf {
    let dir = stage_dir();
    let _ = fs::create_dir_all(&dir);
    let key = stage_hash(peer_id, beam_id);
    dir.join(format!("{key}.staged"))
}

fn stage_dir() -> PathBuf {
    std::env::temp_dir().join("aiter-beam-stage")
}

fn stage_hash(peer_id: &str, beam_id: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(peer_id.as_bytes());
    hasher.update(b":");
    hasher.update(beam_id.as_bytes());
    let digest = hasher.finalize();
    let mut out = String::with_capacity(32);
    for b in &digest[..16] {
        let _ = write!(out, "{b:02x}");
    }
    out
}

/// Sniffs MIME type from magic bytes first, then filename extension (BEAM-07).
pub(crate) fn sniff_mime(head: &[u8], title: &str) -> Option<&'static str> {
    if head.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("image/png");
    }
    if head.starts_with(b"\xFF\xD8\xFF") {
        return Some("image/jpeg");
    }
    if head.starts_with(b"GIF87a") || head.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if head.len() >= 12 && &head[..4] == b"RIFF" && &head[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if head.starts_with(b"BM") {
        return Some("image/bmp");
    }
    if head.starts_with(b"%PDF-") {
        return Some("application/pdf");
    }
    if head.starts_with(b"PK\x03\x04") {
        return Some("application/zip");
    }
    let ext = Path::new(title)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);
    match ext.as_deref() {
        Some("png") => Some("image/png"),
        Some("jpg" | "jpeg") => Some("image/jpeg"),
        Some("gif") => Some("image/gif"),
        Some("webp") => Some("image/webp"),
        Some("bmp") => Some("image/bmp"),
        Some("svg") => Some("image/svg+xml"),
        Some("pdf") => Some("application/pdf"),
        Some("txt" | "log" | "md") => Some("text/plain"),
        Some("json") => Some("application/json"),
        _ => None,
    }
}

pub(crate) fn default_ext_for_mime<'a>(mime: Option<&'a str>, fallback: &'a str) -> &'a str {
    match mime {
        Some("image/png") => "png",
        Some("image/jpeg") => "jpg",
        Some("image/gif") => "gif",
        Some("image/webp") => "webp",
        Some("image/bmp") => "bmp",
        Some("image/svg+xml") => "svg",
        Some("application/pdf") => "pdf",
        Some("application/zip") => "zip",
        Some("text/plain") => "txt",
        Some("application/json") => "json",
        _ => fallback,
    }
}

pub(crate) fn resolve_kind(header: &BeamHeader, sniffed: Option<&str>) -> PeerBeamKind {
    if header.kind == PeerBeamKind::Text {
        return PeerBeamKind::Text;
    }
    if sniffed == Some("image/png") {
        return PeerBeamKind::ImagePng;
    }
    header.kind
}

pub(crate) fn sanitize_filename(raw: &str) -> String {
    let base = Path::new(raw)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("beam-item");
    let cleaned: String = base
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| {
            if c.is_alphanumeric()
                || matches!(c, ' ' | '.' | '-' | '_' | '(' | ')' | '[' | ']' | '+')
            {
                c
            } else {
                '_'
            }
        })
        .take(96)
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "beam-item".to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn resolve_user_downloads_dir() -> PathBuf {
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from);
    if let Some(h) = home {
        let dl = h.join("Downloads");
        if dl.is_dir() {
            return dl;
        }
    }
    let fallback = std::env::temp_dir().join("aiter-drops");
    let _ = fs::create_dir_all(&fallback);
    fallback
}

fn allocate_unique_download_path(
    title: &str,
    default_ext: &str,
) -> Result<(PathBuf, File), AppError> {
    let dir = resolve_user_downloads_dir();
    fs::create_dir_all(&dir).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    let clean = sanitize_filename(title);
    let (stem, ext) = match clean.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() && !e.is_empty() => (s.to_owned(), e.to_owned()),
        _ => (clean, default_ext.to_owned()),
    };
    for idx in 0..100_u32 {
        let candidate_name = if idx == 0 {
            format!("{stem}.{ext}")
        } else {
            format!("{stem} ({idx}).{ext}")
        };
        let dest = dir.join(candidate_name);
        match OpenOptions::new().write(true).create_new(true).open(&dest) {
            Ok(file) => return Ok((dest, file)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(AppError::new(ErrorCode::FsError, e.to_string())),
        }
    }
    let uid = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let fallback = dir.join(format!("{stem}-{uid}.{ext}"));
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&fallback)
        .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    Ok((fallback, file))
}

pub(crate) fn write_user_beam_file(
    title: &str,
    default_ext: &str,
    bytes: &[u8],
) -> Result<PathBuf, AppError> {
    let (dest, mut file) = allocate_unique_download_path(title, default_ext)?;
    if let Err(e) = file.write_all(bytes) {
        let _ = fs::remove_file(&dest);
        return Err(AppError::new(ErrorCode::FsError, e.to_string()));
    }
    Ok(dest)
}

pub(crate) fn move_part_to_downloads(
    part_path: &Path,
    title: &str,
    default_ext: &str,
) -> Result<PathBuf, AppError> {
    let (dest, file) = allocate_unique_download_path(title, default_ext)?;
    drop(file);
    if let Err(e) = move_file_with_fallback(part_path, &dest) {
        let _ = fs::remove_file(&dest);
        return Err(e);
    }
    Ok(dest)
}

pub(crate) fn move_file_with_fallback(src: &Path, dst: &Path) -> Result<(), AppError> {
    if fs::rename(src, dst).is_ok() {
        return Ok(());
    }
    fs::copy(src, dst).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    let _ = fs::remove_file(src);
    Ok(())
}

pub(crate) fn set_private_perms(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    let _ = path;
}

#[cfg(test)]
pub(crate) fn source_from_legacy(kind: PeerBeamKind, auto_clipboard: bool) -> BeamSource {
    match kind {
        PeerBeamKind::Text | PeerBeamKind::ImagePng if auto_clipboard => BeamSource::Clipboard,
        PeerBeamKind::Text => BeamSource::Text,
        PeerBeamKind::ImagePng | PeerBeamKind::File => BeamSource::File,
    }
}
