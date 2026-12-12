//! Edge clipboard sampling (CLIP-01/02/03/05/06) and outbound Beam planning.

use std::fs::{self, File};
use std::io::Read;
use std::path::Path;

use crate::contracts::{PeerBeamKind, PeerBeamSendRequest};
use crate::error::{AppError, ErrorCode};

use super::clip::{change_token, is_concealed, read_snapshot, ClipSnapshot};
use super::store::{sanitize_filename, sniff_mime};
use super::stream::{BeamBody, Outbound};
use super::wire::{
    beam_error, too_large, BeamHeader, BeamSource, PartFormat, WirePart, CHUNK_BYTES,
    MAX_BEAM_BYTES, MAX_CLIPBOARD_BYTES,
};
use super::{content_digest, encode_rgba_to_png, image_key, ClipBundle};

/// Preferences shared by both ends of automatic clipboard handoff.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CaptureOptions {
    pub auto_clipboard_sync: bool,
    pub include_image: bool,
}

impl CaptureOptions {
    pub(super) fn filter_incoming(self, bundle: &mut ClipBundle) -> Result<(), AppError> {
        if !self.auto_clipboard_sync || (!self.include_image && bundle.text.is_none()) {
            return Err(AppError::new(
                ErrorCode::ClipboardError,
                "Clipboard sync disabled",
            ));
        }
        if !self.include_image && bundle.png.take().is_some() {
            bundle.digest = content_digest(bundle.text.as_deref(), bundle.html.as_deref(), None);
        }
        Ok(())
    }
}

impl Default for CaptureOptions {
    fn default() -> Self {
        Self {
            auto_clipboard_sync: true,
            include_image: true,
        }
    }
}

/// Outcome of an edge-crossing clipboard check.
pub(crate) enum CaptureResult {
    /// OS change counter matches the previous sample; no clipboard read needed.
    Unchanged,
    /// Clipboard is empty, concealed (CLIP-03), file-only, or disabled; optional token to remember.
    Skip(Option<u64>),
    /// Ready to send over the Beam stream.
    Ready {
        bundle: ClipBundle,
        token: Option<u64>,
    },
}

fn read_failed(message: impl Into<String>) -> AppError {
    beam_error(ErrorCode::FsError, &message.into(), "beamReadFailed")
}

fn clipboard_empty() -> AppError {
    beam_error(
        ErrorCode::ClipboardError,
        "Clipboard does not contain text, image, or file",
        "clipboardEmpty",
    )
}

/// Samples the local clipboard on KVM departure, exiting in <1ms when unchanged (CLIP-01).
pub(crate) fn capture_edge_clipboard(
    last_token: Option<u64>,
    options: CaptureOptions,
) -> CaptureResult {
    if !options.auto_clipboard_sync {
        return CaptureResult::Unchanged;
    }
    let token = change_token();
    if token.is_some() && token == last_token {
        return CaptureResult::Unchanged;
    }
    if is_concealed() {
        return CaptureResult::Skip(token);
    }
    let Ok(snap) = read_snapshot(options.include_image) else {
        return CaptureResult::Skip(None);
    };
    // Finder/Explorer copy places file URLs (and often bare filenames/icons) on the pasteboard;
    // file transfer goes through manual Beam rather than auto clipboard sync (CLIP-02).
    if !snap.files.is_empty() {
        return CaptureResult::Skip(token);
    }
    let Some(bundle) = snapshot_to_bundle(uuid::Uuid::new_v4().to_string(), snap, true) else {
        return CaptureResult::Skip(token);
    };
    CaptureResult::Ready { bundle, token }
}

fn snapshot_to_bundle(
    id: String,
    snap: ClipSnapshot,
    enforce_clip_limit: bool,
) -> Option<ClipBundle> {
    let text = snap.text;
    let html = snap.html;
    let img_key = snap.image.as_ref().map(image_key);
    if text.is_none() && html.is_none() && img_key.is_none() {
        return None;
    }
    let digest = content_digest(text.as_deref(), html.as_deref(), img_key);
    let mut png = match snap.image {
        Some(img) => encode_rgba_to_png(img.width, img.height, img.bytes.as_ref()).ok(),
        None => None,
    };

    let limit = if enforce_clip_limit {
        MAX_CLIPBOARD_BYTES
    } else {
        MAX_BEAM_BYTES
    };
    let text_bytes = text.as_ref().map_or(0, String::len) as u64;
    let html_bytes = html.as_ref().map_or(0, String::len) as u64;
    let png_bytes = png.as_ref().map_or(0, Vec::len) as u64;

    if text_bytes
        .saturating_add(html_bytes)
        .saturating_add(png_bytes)
        > limit
    {
        // Prefer keeping text+html if dropping the heavy PNG brings the bundle under limit.
        if text.is_some() && text_bytes.saturating_add(html_bytes) <= limit {
            png = None;
        } else {
            return None;
        }
    }

    let html = html.filter(|_| text_bytes.saturating_add(html_bytes) <= limit);
    if text.is_none() && png.is_none() {
        return None;
    }
    Some(ClipBundle {
        id,
        title: "clipboard".to_owned(),
        text,
        html,
        png,
        digest,
    })
}

pub(super) fn transfer_id(req: &PeerBeamSendRequest) -> String {
    req.client_beam_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map_or_else(|| uuid::Uuid::new_v4().to_string(), str::to_owned)
}

/// Plan one immutable transfer identity before opening the stream.
pub(super) fn plan_outbound(
    req: &PeerBeamSendRequest,
    id: String,
    cancelled: &dyn Fn() -> bool,
) -> Result<Outbound, AppError> {
    if let Some(file_path) = req
        .file_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return plan_file_outbound(id, Path::new(file_path), cancelled);
    }

    if let Some(text) = req.text.as_deref().filter(|s| !s.is_empty()) {
        let len = u64::try_from(text.len()).map_err(|_| too_large())?;
        if len > MAX_BEAM_BYTES {
            return Err(too_large());
        }
        let title = super::display_beam_title(PeerBeamKind::Text, text);
        let bytes = text.as_bytes().to_vec();
        let header = BeamHeader {
            id,
            kind: PeerBeamKind::Text,
            title,
            auto_clipboard: false,
            source: BeamSource::Text,
            parts: vec![WirePart {
                format: PartFormat::Text,
                len,
            }],
            resumable: false,
            digest: None,
            mime: Some("text/plain; charset=utf-8".to_owned()),
        };
        return Ok(Outbound {
            header,
            body: BeamBody::Memory(vec![bytes]),
        });
    }

    if req.from_clipboard {
        return plan_clipboard_outbound(id, cancelled);
    }

    Err(beam_error(
        ErrorCode::InvalidInput,
        "Nothing to send in Beam request",
        "clipboardEmpty",
    ))
}

fn plan_file_outbound(
    id: String,
    path: &Path,
    cancelled: &dyn Fn() -> bool,
) -> Result<Outbound, AppError> {
    let meta = fs::metadata(path).map_err(|e| read_failed(format!("Cannot access file: {e}")))?;
    if !meta.is_file() {
        return Err(read_failed("Selected path is not a regular file"));
    }
    let len = meta.len();
    let title = sanitize_filename(&path.to_string_lossy());
    let mut head = [0_u8; 64];
    let head_len = File::open(path)
        .and_then(|mut f| f.read(&mut head))
        .map_err(|e| read_failed(format!("Cannot read file header: {e}")))?;
    let mime = sniff_mime(&head[..head_len], &title).map(str::to_owned);
    let resumable = len > CHUNK_BYTES as u64;
    let header = BeamHeader {
        id,
        kind: PeerBeamKind::File,
        title,
        auto_clipboard: false,
        source: BeamSource::File,
        parts: vec![WirePart {
            format: PartFormat::Bytes,
            len,
        }],
        resumable,
        digest: Some(super::stream::file_digest(path, len, cancelled)?),
        mime,
    };
    Ok(Outbound {
        header,
        body: BeamBody::File(path.to_path_buf()),
    })
}

fn plan_clipboard_outbound(id: String, cancelled: &dyn Fn() -> bool) -> Result<Outbound, AppError> {
    if is_concealed() {
        return Err(clipboard_empty());
    }
    let snap = read_snapshot(true).map_err(|e| {
        beam_error(
            ErrorCode::ClipboardError,
            &format!("Clipboard read failed: {e}"),
            "clipboardEmpty",
        )
    })?;
    if let Some(first_file) = snap.files.into_iter().find(|p| p.is_file()) {
        return plan_file_outbound(id, &first_file, cancelled);
    }
    if let Some(ref img) = snap.image {
        // Estimate before encoding only if raw RGBA is huge? PNG compresses, so encode and check limit.
        let _ = img;
    }
    let has_content = snap.text.is_some() || snap.html.is_some() || snap.image.is_some();
    if !has_content {
        return Err(clipboard_empty());
    }
    let bundle = snapshot_to_bundle(
        id,
        ClipSnapshot {
            files: Vec::new(),
            ..snap
        },
        false,
    )
    .ok_or_else(too_large)?;
    let (mut header, body) = bundle.into_wire();
    header.auto_clipboard = false;
    Ok(Outbound {
        header,
        body: BeamBody::Memory(body),
    })
}
