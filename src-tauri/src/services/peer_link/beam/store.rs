//! Inbound Beam materialization, staging, and full-text storage.

use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

use chrono::Utc;

use crate::contracts::{PeerBeamItem, PeerBeamKind, PeerCapabilityScope};
use crate::error::{AppError, ErrorCode};

use super::clip::write_formats;
use super::store_io::resolve_kind;
#[cfg(test)]
use super::store_io::source_from_legacy;
pub(crate) use super::store_io::{
    apply_clipboard_bundle, default_ext_for_mime, move_file_with_fallback, move_part_to_downloads,
    sanitize_filename, set_private_perms, sniff_mime, stage_part_path, stage_ready_path,
    write_system_clipboard, write_user_beam_file, ClipboardContent,
};
use super::wire::{
    beam_error, too_large, BeamHeader, BeamSource, PartFormat, MAX_BEAM_BYTES, MAX_CLIPBOARD_BYTES,
};
use super::{
    decode_clipboard_png, display_beam_title, text_preview, BeamWirePacket, PREVIEW_BYTES,
};

/// Payloads larger than this stay on disk instead of `held_beams` RAM (BEAM-05).
pub(crate) const IN_MEMORY_THRESHOLD: usize = 512 * 1024;

/// Reserved preferences for inbound Beam handling (BEAM-07).
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct InboundStoreOptions {
    /// Non-clipboard image files are saved to Downloads without touching the clipboard by default.
    pub auto_write_received_images: bool,
}

/// Staged payload backing a pending or truncated-text Beam.
#[derive(Debug)]
pub(crate) enum StoredBeam {
    Memory {
        bytes: Vec<u8>,
        html: Option<String>,
        mime: Option<String>,
    },
    TempFile {
        path: PathBuf,
        mime: Option<String>,
    },
}

impl StoredBeam {
    #[cfg(test)]
    pub(crate) fn as_memory_bytes(&self) -> Option<&[u8]> {
        match self {
            Self::Memory { bytes, .. } => Some(bytes.as_slice()),
            Self::TempFile { .. } => None,
        }
    }

    #[cfg(test)]
    pub(crate) fn test_bytes(&self) -> Option<Vec<u8>> {
        match self {
            Self::Memory { bytes, .. } => Some(bytes.clone()),
            Self::TempFile { path, .. } => fs::read(path).ok(),
        }
    }

    pub(crate) fn read_text(&self) -> Result<String, AppError> {
        match self {
            Self::Memory { bytes, .. } => Ok(String::from_utf8_lossy(bytes).into_owned()),
            Self::TempFile { path, .. } => {
                let bytes = fs::read(path).map_err(|e| {
                    beam_error(
                        ErrorCode::FsError,
                        &format!("Read failed: {e}"),
                        "beamReadFailed",
                    )
                })?;
                Ok(String::from_utf8_lossy(&bytes).into_owned())
            }
        }
    }

    pub(crate) fn cleanup(&self) {
        if let Self::TempFile { path, .. } = self {
            let _ = fs::remove_file(path);
        }
    }
}

pub(crate) struct MaterializedInbound {
    pub item: PeerBeamItem,
    pub held: Option<StoredBeam>,
    pub full_text: Option<StoredBeam>,
}

/// Materializes an inbound streaming file written to `part_path`.
pub(crate) fn materialize_inbound_file(
    from_node_id: &str,
    from_name: &str,
    scope: PeerCapabilityScope,
    header: &BeamHeader,
    part_path: &Path,
    options: InboundStoreOptions,
) -> Result<MaterializedInbound, AppError> {
    let meta =
        fs::metadata(part_path).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    let byte_len = meta.len();
    if header.source != BeamSource::File && byte_len > MAX_BEAM_BYTES {
        let _ = fs::remove_file(part_path);
        return Err(too_large());
    }

    let mut head = [0_u8; 64];
    let head_len = File::open(part_path)
        .and_then(|mut f| f.read(&mut head))
        .unwrap_or(0);
    let sniffed = sniff_mime(&head[..head_len], &header.title)
        .map(str::to_owned)
        .or_else(|| header.mime.clone());
    let kind = resolve_kind(header, sniffed.as_deref());
    let title = display_beam_title(kind, &header.title);

    if kind == PeerBeamKind::Text {
        return materialize_text_file(
            from_node_id,
            from_name,
            scope,
            header,
            &title,
            byte_len,
            sniffed,
            part_path,
        );
    }

    if scope == PeerCapabilityScope::OwnDevice {
        let default_ext = default_ext_for_mime(sniffed.as_deref(), "bin");
        let dest = move_part_to_downloads(part_path, &header.title, default_ext)?;
        if options.auto_write_received_images
            && kind == PeerBeamKind::ImagePng
            && byte_len <= MAX_CLIPBOARD_BYTES
        {
            if let Ok(bytes) = fs::read(&dest) {
                if let Ok(img) = decode_clipboard_png(&bytes) {
                    let _ = write_system_clipboard(ClipboardContent::Image(img));
                }
            }
        }
        let item = PeerBeamItem {
            id: header.id.clone(),
            from_node_id: from_node_id.to_owned(),
            from_name: from_name.to_owned(),
            kind,
            title,
            text_content: None,
            text_truncated: false,
            byte_len,
            saved_path: Some(dest.to_string_lossy().into_owned()),
            pending_accept: false,
            created_at_ms: Utc::now().timestamp_millis(),
        };
        return Ok(MaterializedInbound {
            item,
            held: None,
            full_text: None,
        });
    }

    let staged = stage_ready_path(from_node_id, &header.id);
    move_file_with_fallback(part_path, &staged)?;
    set_private_perms(&staged);
    let item = PeerBeamItem {
        id: header.id.clone(),
        from_node_id: from_node_id.to_owned(),
        from_name: from_name.to_owned(),
        kind,
        title,
        text_content: None,
        text_truncated: false,
        byte_len,
        saved_path: None,
        pending_accept: true,
        created_at_ms: Utc::now().timestamp_millis(),
    };
    Ok(MaterializedInbound {
        item,
        held: Some(StoredBeam::TempFile {
            path: staged,
            mime: sniffed,
        }),
        full_text: None,
    })
}

#[allow(clippy::too_many_arguments)]
fn materialize_text_file(
    from_node_id: &str,
    from_name: &str,
    scope: PeerCapabilityScope,
    header: &BeamHeader,
    title: &str,
    byte_len: u64,
    mime: Option<String>,
    part_path: &Path,
) -> Result<MaterializedInbound, AppError> {
    let mut preview_buf =
        vec![0_u8; PREVIEW_BYTES.min(usize::try_from(byte_len).unwrap_or(PREVIEW_BYTES))];
    let read_n = File::open(part_path)
        .and_then(|mut f| f.read(&mut preview_buf))
        .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    preview_buf.truncate(read_n);
    let preview_lossy = String::from_utf8_lossy(&preview_buf);
    let (preview, _) = text_preview(&preview_lossy);
    let truncated = byte_len > PREVIEW_BYTES as u64;

    let staged = stage_ready_path(from_node_id, &header.id);
    move_file_with_fallback(part_path, &staged)?;
    set_private_perms(&staged);

    if scope == PeerCapabilityScope::OwnDevice {
        if byte_len <= MAX_BEAM_BYTES {
            if let Ok(full) = fs::read_to_string(&staged) {
                let _ = write_system_clipboard(ClipboardContent::Text(&full));
            }
        }
        let full_text = truncated.then(|| StoredBeam::TempFile {
            path: staged.clone(),
            mime,
        });
        if full_text.is_none() {
            let _ = fs::remove_file(&staged);
        }
        let item = PeerBeamItem {
            id: header.id.clone(),
            from_node_id: from_node_id.to_owned(),
            from_name: from_name.to_owned(),
            kind: PeerBeamKind::Text,
            title: title.to_owned(),
            text_content: Some(preview),
            text_truncated: truncated,
            byte_len,
            saved_path: None,
            pending_accept: false,
            created_at_ms: Utc::now().timestamp_millis(),
        };
        return Ok(MaterializedInbound {
            item,
            held: None,
            full_text,
        });
    }

    let item = PeerBeamItem {
        id: header.id.clone(),
        from_node_id: from_node_id.to_owned(),
        from_name: from_name.to_owned(),
        kind: PeerBeamKind::Text,
        title: title.to_owned(),
        text_content: Some(preview),
        text_truncated: truncated,
        byte_len,
        saved_path: None,
        pending_accept: true,
        created_at_ms: Utc::now().timestamp_millis(),
    };
    Ok(MaterializedInbound {
        item,
        held: Some(StoredBeam::TempFile { path: staged, mime }),
        full_text: None,
    })
}

/// Materializes an inbound in-memory header + parts (manual text or manual clipboard bundle).
pub(crate) fn materialize_inbound_parts(
    from_node_id: &str,
    from_name: &str,
    scope: PeerCapabilityScope,
    header: &BeamHeader,
    parts: Vec<Vec<u8>>,
    options: InboundStoreOptions,
) -> Result<MaterializedInbound, AppError> {
    if header.total() > MAX_BEAM_BYTES {
        return Err(too_large());
    }
    let mut text_bytes: Option<Vec<u8>> = None;
    let mut html_bytes: Option<Vec<u8>> = None;
    let mut png_bytes: Option<Vec<u8>> = None;
    let mut raw_bytes: Option<Vec<u8>> = None;
    for (meta, bytes) in header.parts.iter().zip(parts) {
        match meta.format {
            PartFormat::Text => text_bytes = Some(bytes),
            PartFormat::Html => html_bytes = Some(bytes),
            PartFormat::Png => png_bytes = Some(bytes),
            PartFormat::Bytes => raw_bytes = Some(bytes),
        }
    }

    // Multi-format clipboard bundle (e.g. "Send Clipboard" button)
    if header.source == BeamSource::Clipboard && (text_bytes.is_some() || png_bytes.is_some()) {
        return materialize_clipboard_bundle(
            from_node_id,
            from_name,
            scope,
            header,
            text_bytes,
            html_bytes.as_deref(),
            png_bytes,
        );
    }

    let payload = text_bytes.or(png_bytes).or(raw_bytes).unwrap_or_default();
    let pkt = BeamWirePacket {
        id: header.id.clone(),
        kind: header.kind,
        title: header.title.clone(),
        auto_clipboard: header.auto_clipboard,
        payload,
    };
    materialize_packet_internal(
        from_node_id,
        from_name,
        scope,
        pkt,
        header.source,
        header.mime.as_deref(),
        options,
        write_system_clipboard,
    )
}

fn materialize_clipboard_bundle(
    from_node_id: &str,
    from_name: &str,
    scope: PeerCapabilityScope,
    header: &BeamHeader,
    text_bytes: Option<Vec<u8>>,
    html_bytes: Option<&[u8]>,
    png_bytes: Option<Vec<u8>>,
) -> Result<MaterializedInbound, AppError> {
    let html_str = html_bytes
        .and_then(|b| std::str::from_utf8(b).ok())
        .map(str::to_owned);
    let text_str = text_bytes
        .as_deref()
        .map(|b| String::from_utf8_lossy(b).into_owned());
    let byte_len = header.total();
    let kind = if text_str.is_some() {
        PeerBeamKind::Text
    } else {
        PeerBeamKind::ImagePng
    };
    let title = match (&kind, &text_str) {
        (PeerBeamKind::Text, Some(t)) => display_beam_title(PeerBeamKind::Text, t),
        _ => display_beam_title(kind, &header.title),
    };
    let (preview, truncated) = match &text_str {
        Some(t) => {
            let (p, tr) = text_preview(t);
            (Some(p), tr)
        }
        None => (None, false),
    };

    if scope == PeerCapabilityScope::OwnDevice {
        let saved_path = if let Some(ref png) = png_bytes {
            if text_str.is_none() {
                Some(
                    write_user_beam_file(&header.title, "png", png)?
                        .to_string_lossy()
                        .into_owned(),
                )
            } else {
                None
            }
        } else {
            None
        };
        let image = png_bytes
            .as_deref()
            .and_then(|p| decode_clipboard_png(p).ok());
        let _ = write_formats(
            text_str.as_deref(),
            html_str.as_deref(),
            png_bytes.as_deref(),
            image.as_ref(),
        );
        let full_text = if truncated {
            text_bytes.map(|b| StoredBeam::Memory {
                bytes: b,
                html: html_str,
                mime: Some("text/plain".to_owned()),
            })
        } else {
            None
        };
        return Ok(MaterializedInbound {
            item: PeerBeamItem {
                id: header.id.clone(),
                from_node_id: from_node_id.to_owned(),
                from_name: from_name.to_owned(),
                kind,
                title,
                text_content: preview,
                text_truncated: truncated,
                byte_len,
                saved_path,
                pending_accept: false,
                created_at_ms: Utc::now().timestamp_millis(),
            },
            held: None,
            full_text,
        });
    }

    let primary_bytes = text_bytes.or(png_bytes).unwrap_or_default();
    let stored = stage_memory_or_disk(
        from_node_id,
        &header.id,
        primary_bytes,
        html_str,
        header.mime.clone(),
    )?;
    Ok(MaterializedInbound {
        item: PeerBeamItem {
            id: header.id.clone(),
            from_node_id: from_node_id.to_owned(),
            from_name: from_name.to_owned(),
            kind,
            title,
            text_content: preview,
            text_truncated: truncated,
            byte_len,
            saved_path: None,
            pending_accept: true,
            created_at_ms: Utc::now().timestamp_millis(),
        },
        held: Some(stored),
        full_text: None,
    })
}

/// Legacy packet entry point used by existing unit tests.
#[cfg(test)]
pub fn materialize_inbound_beam(
    from_node_id: &str,
    from_name: &str,
    scope: PeerCapabilityScope,
    pkt: BeamWirePacket,
) -> Result<(PeerBeamItem, Option<StoredBeam>), AppError> {
    let source = source_from_legacy(pkt.kind, pkt.auto_clipboard);
    let res = materialize_packet_internal(
        from_node_id,
        from_name,
        scope,
        pkt,
        source,
        None,
        InboundStoreOptions::default(),
        write_system_clipboard,
    )?;
    Ok((res.item, res.held))
}

#[cfg(test)]
pub(crate) fn materialize_with_clipboard(
    from_node_id: &str,
    from_name: &str,
    scope: PeerCapabilityScope,
    pkt: BeamWirePacket,
    write: impl FnOnce(ClipboardContent<'_>) -> Result<(), arboard::Error>,
) -> Result<(PeerBeamItem, Option<StoredBeam>), AppError> {
    let source = source_from_legacy(pkt.kind, pkt.auto_clipboard);
    let res = materialize_packet_internal(
        from_node_id,
        from_name,
        scope,
        pkt,
        source,
        None,
        InboundStoreOptions::default(),
        write,
    )?;
    Ok((res.item, res.held))
}

#[allow(clippy::too_many_arguments)]
fn materialize_packet_internal(
    from_node_id: &str,
    from_name: &str,
    scope: PeerCapabilityScope,
    pkt: BeamWirePacket,
    source: BeamSource,
    header_mime: Option<&str>,
    options: InboundStoreOptions,
    write: impl FnOnce(ClipboardContent<'_>) -> Result<(), arboard::Error>,
) -> Result<MaterializedInbound, AppError> {
    if u64::try_from(pkt.payload.len()).unwrap_or(u64::MAX) > MAX_BEAM_BYTES {
        return Err(too_large());
    }
    let byte_len = u64::try_from(pkt.payload.len()).unwrap_or(0);
    let head = &pkt.payload[..pkt.payload.len().min(64)];
    let sniffed = sniff_mime(head, &pkt.title)
        .map(str::to_owned)
        .or_else(|| header_mime.map(str::to_owned));
    let kind = if pkt.kind == PeerBeamKind::File && sniffed.as_deref() == Some("image/png") {
        PeerBeamKind::ImagePng
    } else {
        pkt.kind
    };
    let title = display_beam_title(kind, &pkt.title);

    let (saved_path, text_content, text_truncated, held_payload, full_text) = if pkt.auto_clipboard
    {
        let text = apply_auto_clipboard(scope, &pkt, write)?;
        (None, text, false, None, None)
    } else if scope == PeerCapabilityScope::OwnDevice {
        let (path, text, truncated, extra_text) = apply_manual_beam(
            from_node_id,
            &pkt,
            kind,
            source,
            sniffed.as_deref(),
            options,
            write,
        )?;
        (path, text, truncated, None, extra_text)
    } else {
        let (preview, truncated) = if kind == PeerBeamKind::Text {
            let lossy = String::from_utf8_lossy(&pkt.payload);
            let (p, tr) = text_preview(&lossy);
            (Some(p), tr)
        } else {
            (None, false)
        };
        let stored = stage_memory_or_disk(from_node_id, &pkt.id, pkt.payload, None, sniffed)?;
        (None, preview, truncated, Some(stored), None)
    };

    let item = PeerBeamItem {
        id: pkt.id,
        from_node_id: from_node_id.to_owned(),
        from_name: from_name.to_owned(),
        kind,
        title,
        text_content,
        text_truncated,
        byte_len,
        saved_path,
        pending_accept: held_payload.is_some(),
        created_at_ms: Utc::now().timestamp_millis(),
    };
    Ok(MaterializedInbound {
        item,
        held: held_payload,
        full_text,
    })
}

fn stage_memory_or_disk(
    peer_id: &str,
    beam_id: &str,
    bytes: Vec<u8>,
    html: Option<String>,
    mime: Option<String>,
) -> Result<StoredBeam, AppError> {
    if bytes.len() <= IN_MEMORY_THRESHOLD {
        return Ok(StoredBeam::Memory { bytes, html, mime });
    }
    let staged = stage_ready_path(peer_id, beam_id);
    fs::write(&staged, &bytes).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    set_private_perms(&staged);
    Ok(StoredBeam::TempFile { path: staged, mime })
}

/// Accepts a held Beam; returns `Err(Box::new((err, stored)))` on failure so the caller can roll back (BEAM-05).
pub(crate) fn accept_stored_beam(
    item: &mut PeerBeamItem,
    stored: StoredBeam,
    options: InboundStoreOptions,
) -> Result<Option<StoredBeam>, Box<(AppError, StoredBeam)>> {
    match item.kind {
        PeerBeamKind::Text => {
            let text = match stored.read_text() {
                Ok(t) => t,
                Err(e) => return Err(Box::new((e, stored))),
            };
            if let StoredBeam::Memory {
                html: Some(ref html),
                ..
            } = stored
            {
                let _ = write_formats(Some(&text), Some(html), None, None);
            } else {
                let _ = write_system_clipboard(ClipboardContent::Text(&text));
            }
            let (preview, truncated) = text_preview(&text);
            item.text_content = Some(preview);
            item.text_truncated = truncated;
            item.pending_accept = false;
            if truncated {
                Ok(Some(stored))
            } else {
                stored.cleanup();
                Ok(None)
            }
        }
        PeerBeamKind::ImagePng | PeerBeamKind::File => {
            let default_ext = if item.kind == PeerBeamKind::ImagePng {
                "png"
            } else {
                "bin"
            };
            let mime = match &stored {
                StoredBeam::Memory { mime, .. } | StoredBeam::TempFile { mime, .. } => {
                    mime.as_deref()
                }
            };
            let ext = default_ext_for_mime(mime, default_ext);
            let saved = match &stored {
                StoredBeam::Memory { bytes, .. } => write_user_beam_file(&item.title, ext, bytes),
                StoredBeam::TempFile { path, .. } => move_part_to_downloads(path, &item.title, ext),
            };
            let dest = match saved {
                Ok(p) => p,
                Err(e) => return Err(Box::new((e, stored))),
            };
            if options.auto_write_received_images
                && item.kind == PeerBeamKind::ImagePng
                && item.byte_len <= MAX_CLIPBOARD_BYTES
            {
                if let Ok(bytes) = fs::read(&dest) {
                    if let Ok(img) = decode_clipboard_png(&bytes) {
                        let _ = write_system_clipboard(ClipboardContent::Image(img));
                    }
                }
            }
            item.saved_path = Some(dest.to_string_lossy().into_owned());
            item.pending_accept = false;
            Ok(None)
        }
    }
}

pub(crate) fn apply_auto_clipboard(
    scope: PeerCapabilityScope,
    pkt: &BeamWirePacket,
    write: impl FnOnce(ClipboardContent<'_>) -> Result<(), arboard::Error>,
) -> Result<Option<String>, AppError> {
    if scope != PeerCapabilityScope::OwnDevice {
        return Err(AppError::new(
            ErrorCode::PeerAuthFailed,
            "Automatic clipboard sync requires an own-device grant",
        ));
    }
    if u64::try_from(pkt.payload.len()).unwrap_or(u64::MAX) > MAX_CLIPBOARD_BYTES {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Automatic clipboard payload exceeds 20 MiB",
        ));
    }
    let clipboard_error =
        |err: arboard::Error| AppError::new(ErrorCode::ClipboardError, err.to_string());
    match pkt.kind {
        PeerBeamKind::Text => {
            let text = std::str::from_utf8(&pkt.payload)
                .map_err(|e| AppError::new(ErrorCode::InvalidInput, e.to_string()))?;
            write(ClipboardContent::Text(text)).map_err(clipboard_error)?;
            let (preview, _) = text_preview(text);
            Ok(Some(preview))
        }
        PeerBeamKind::ImagePng => {
            write(ClipboardContent::Image(decode_clipboard_png(&pkt.payload)?))
                .map_err(clipboard_error)?;
            Ok(None)
        }
        PeerBeamKind::File => Err(AppError::new(
            ErrorCode::InvalidInput,
            "Automatic clipboard sync accepts only text or PNG",
        )),
    }
}

#[allow(clippy::type_complexity, clippy::too_many_arguments)]
fn apply_manual_beam(
    peer_id: &str,
    pkt: &BeamWirePacket,
    kind: PeerBeamKind,
    source: BeamSource,
    mime: Option<&str>,
    options: InboundStoreOptions,
    write: impl FnOnce(ClipboardContent<'_>) -> Result<(), arboard::Error>,
) -> Result<(Option<String>, Option<String>, bool, Option<StoredBeam>), AppError> {
    match kind {
        PeerBeamKind::Text => {
            let text = String::from_utf8_lossy(&pkt.payload).into_owned();
            let _ = write(ClipboardContent::Text(&text));
            let (preview, truncated) = text_preview(&text);
            let extra = if truncated {
                Some(stage_memory_or_disk(
                    peer_id,
                    &pkt.id,
                    pkt.payload.clone(),
                    None,
                    Some("text/plain".to_owned()),
                )?)
            } else {
                None
            };
            Ok((None, Some(preview), truncated, extra))
        }
        PeerBeamKind::ImagePng => {
            let ext = default_ext_for_mime(mime, "png");
            let path = write_user_beam_file(&pkt.title, ext, &pkt.payload)?;
            // BEAM-07: non-clipboard images do NOT auto-write to clipboard unless configured.
            if source == BeamSource::Clipboard || options.auto_write_received_images {
                if let Ok(image) = decode_clipboard_png(&pkt.payload) {
                    let _ = write(ClipboardContent::Image(image));
                }
            }
            Ok((Some(path.to_string_lossy().into_owned()), None, false, None))
        }
        PeerBeamKind::File => {
            let ext = default_ext_for_mime(mime, "bin");
            let path = write_user_beam_file(&pkt.title, ext, &pkt.payload)?;
            Ok((Some(path.to_string_lossy().into_owned()), None, false, None))
        }
    }
}
