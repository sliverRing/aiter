use std::borrow::Cow;
use std::fs::{self, OpenOptions};
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};

use arboard::{Clipboard, ImageData};
use chrono::Utc;
use serde::{Deserialize, Serialize};

use crate::contracts::{PeerBeamItem, PeerBeamKind, PeerBeamSendRequest, PeerCapabilityScope};
use crate::error::{AppError, ErrorCode};

const MAX_BEAM_BYTES: usize = 50 * 1024 * 1024;
pub(super) const MAX_CLIPBOARD_BYTES: usize = 20 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BeamWirePacket {
    pub id: String,
    pub kind: PeerBeamKind,
    pub title: String,
    pub auto_clipboard: bool,
    pub payload: Vec<u8>,
}

pub fn build_outbound_beam(req: &PeerBeamSendRequest) -> Result<BeamWirePacket, AppError> {
    let id = uuid::Uuid::new_v4().to_string();
    if req.from_clipboard {
        return read_system_clipboard_beam(id, false);
    }
    if let Some(file_path) = req.file_path.as_deref().filter(|s| !s.trim().is_empty()) {
        let p = Path::new(file_path.trim());
        let meta = fs::metadata(p)
            .map_err(|e| AppError::new(ErrorCode::FsError, format!("Cannot read file: {e}")))?;
        let len = usize::try_from(meta.len()).unwrap_or(usize::MAX);
        if len > MAX_BEAM_BYTES {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Beam file exceeds 50 MiB safety limit",
            ));
        }
        let payload = fs::read(p)
            .map_err(|e| AppError::new(ErrorCode::FsError, format!("Read failed: {e}")))?;
        let file_name = p
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("beam.bin")
            .to_string();
        let is_png = Path::new(&file_name)
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("png"));
        return Ok(BeamWirePacket {
            id,
            kind: if is_png {
                PeerBeamKind::ImagePng
            } else {
                PeerBeamKind::File
            },
            title: file_name,
            auto_clipboard: false,
            payload,
        });
    }
    if let Some(text) = req.text.as_deref().filter(|s| !s.is_empty()) {
        if text.len() > MAX_BEAM_BYTES {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Beam text exceeds 50 MiB limit",
            ));
        }
        let first_line = text.lines().next().unwrap_or("Text snippet");
        let title: String = first_line.chars().take(48).collect();
        return Ok(BeamWirePacket {
            id,
            kind: PeerBeamKind::Text,
            title: if title.trim().is_empty() {
                "Text snippet".to_string()
            } else {
                title
            },
            auto_clipboard: false,
            payload: text.as_bytes().to_vec(),
        });
    }
    Err(AppError::new(ErrorCode::InvalidInput, "Empty Beam request"))
}

pub fn capture_edge_clipboard_beam() -> Option<BeamWirePacket> {
    read_system_clipboard_beam(uuid::Uuid::new_v4().to_string(), true).ok()
}

fn read_system_clipboard_beam(
    id: String,
    auto_clipboard: bool,
) -> Result<BeamWirePacket, AppError> {
    let mut cb = Clipboard::new()
        .map_err(|e| AppError::new(ErrorCode::ClipboardError, format!("Clipboard init: {e}")))?;

    if let Ok(img) = cb.get_image() {
        if img.width > 0 && img.height > 0 {
            let png_bytes = encode_rgba_to_png(img.width, img.height, &img.bytes)?;
            if png_bytes.len() <= MAX_CLIPBOARD_BYTES {
                return Ok(BeamWirePacket {
                    id,
                    kind: PeerBeamKind::ImagePng,
                    title: format!("clipboard-{}.png", Utc::now().format("%H%M%S")),
                    auto_clipboard,
                    payload: png_bytes,
                });
            }
        }
    }

    if let Ok(text) = cb.get_text() {
        if !text.is_empty() && text.len() <= MAX_CLIPBOARD_BYTES {
            let preview: String = text
                .lines()
                .next()
                .unwrap_or("Clipboard")
                .chars()
                .take(40)
                .collect();
            return Ok(BeamWirePacket {
                id,
                kind: PeerBeamKind::Text,
                title: preview,
                auto_clipboard,
                payload: text.into_bytes(),
            });
        }
    }

    Err(AppError::new(
        ErrorCode::ClipboardError,
        "Clipboard has no transferable text or image",
    ))
}

pub fn materialize_inbound_beam(
    from_node_id: &str,
    from_name: &str,
    scope: PeerCapabilityScope,
    pkt: BeamWirePacket,
) -> Result<(PeerBeamItem, Option<Vec<u8>>), AppError> {
    materialize_with_clipboard(from_node_id, from_name, scope, pkt, write_system_clipboard)
}

fn materialize_with_clipboard(
    from_node_id: &str,
    from_name: &str,
    scope: PeerCapabilityScope,
    pkt: BeamWirePacket,
    write: impl FnOnce(ClipboardContent<'_>) -> Result<(), arboard::Error>,
) -> Result<(PeerBeamItem, Option<Vec<u8>>), AppError> {
    if pkt.payload.len() > MAX_BEAM_BYTES {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Inbound Beam exceeds 50 MiB limit",
        ));
    }
    let byte_len = u64::try_from(pkt.payload.len()).unwrap_or(0);
    let title = display_beam_title(pkt.kind, &pkt.title);

    let (saved_path, text_content, held) = if pkt.auto_clipboard {
        let text = apply_auto_clipboard(scope, &pkt, write)?;
        (None, text, None)
    } else if scope == PeerCapabilityScope::OwnDevice {
        let (path, text) = apply_manual_beam(&pkt, write)?;
        (path, text, None)
    } else {
        let preview = (pkt.kind == PeerBeamKind::Text).then(|| {
            String::from_utf8_lossy(&pkt.payload)
                .chars()
                .take(4000)
                .collect()
        });
        (None, preview, Some(pkt.payload))
    };

    let item = PeerBeamItem {
        id: pkt.id,
        from_node_id: from_node_id.to_string(),
        from_name: from_name.to_string(),
        kind: pkt.kind,
        title,
        text_content,
        byte_len,
        saved_path,
        pending_accept: held.is_some(),
        created_at_ms: Utc::now().timestamp_millis(),
    };
    Ok((item, held))
}

pub fn accept_held_beam(item: &mut PeerBeamItem, raw: &[u8]) -> Result<(), AppError> {
    let pkt = BeamWirePacket {
        id: item.id.clone(),
        kind: item.kind,
        title: item.title.clone(),
        auto_clipboard: false,
        payload: raw.to_vec(),
    };
    let (saved_path, text_content) = apply_manual_beam(&pkt, write_system_clipboard)?;
    item.saved_path = saved_path;
    if text_content.is_some() {
        item.text_content = text_content;
    }
    item.pending_accept = false;
    Ok(())
}

enum ClipboardContent<'a> {
    Text(&'a str),
    Image(ImageData<'static>),
}

fn write_system_clipboard(content: ClipboardContent<'_>) -> Result<(), arboard::Error> {
    let mut clipboard = Clipboard::new()?;
    match content {
        ClipboardContent::Text(text) => clipboard.set_text(text),
        ClipboardContent::Image(image) => clipboard.set_image(image),
    }
}

fn apply_auto_clipboard(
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
    if pkt.payload.len() > MAX_CLIPBOARD_BYTES {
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
            Ok(Some(text.to_owned()))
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

fn apply_manual_beam(
    pkt: &BeamWirePacket,
    write: impl FnOnce(ClipboardContent<'_>) -> Result<(), arboard::Error>,
) -> Result<(Option<String>, Option<String>), AppError> {
    match pkt.kind {
        PeerBeamKind::Text => {
            let text = String::from_utf8_lossy(&pkt.payload).to_string();
            let _ = write(ClipboardContent::Text(&text));
            Ok((None, Some(text)))
        }
        PeerBeamKind::ImagePng => {
            let path = write_user_beam_file(&pkt.title, "png", &pkt.payload)?;
            if let Ok(image) = decode_clipboard_png(&pkt.payload) {
                let _ = write(ClipboardContent::Image(image));
            }
            Ok((Some(path.to_string_lossy().to_string()), None))
        }
        PeerBeamKind::File => {
            let path = write_user_beam_file(&pkt.title, "bin", &pkt.payload)?;
            Ok((Some(path.to_string_lossy().to_string()), None))
        }
    }
}

fn display_beam_title(kind: PeerBeamKind, raw: &str) -> String {
    if kind == PeerBeamKind::Text {
        let preview: String = raw
            .lines()
            .find(|line| !line.trim().is_empty())
            .unwrap_or(raw)
            .chars()
            .filter(|c| !c.is_control())
            .take(60)
            .collect();
        let trimmed = preview.trim();
        return if trimmed.is_empty() {
            "Text snippet".to_string()
        } else {
            trimmed.to_string()
        };
    }
    sanitize_filename(raw)
}

fn sanitize_filename(raw: &str) -> String {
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
        "beam-item".to_string()
    } else {
        trimmed.to_string()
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

fn write_user_beam_file(title: &str, default_ext: &str, bytes: &[u8]) -> Result<PathBuf, AppError> {
    let dir = resolve_user_downloads_dir();
    fs::create_dir_all(&dir).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    let clean = sanitize_filename(title);
    let (stem, ext) = match clean.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() && !e.is_empty() => (s.to_string(), e.to_string()),
        _ => (clean, default_ext.to_string()),
    };
    for idx in 0..100_u32 {
        let candidate_name = if idx == 0 {
            format!("{stem}.{ext}")
        } else {
            format!("{stem} ({idx}).{ext}")
        };
        let dest = dir.join(candidate_name);
        match OpenOptions::new().write(true).create_new(true).open(&dest) {
            Ok(mut f) => {
                f.write_all(bytes)
                    .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
                return Ok(dest);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(AppError::new(ErrorCode::FsError, e.to_string())),
        }
    }
    write_temp_clip_file("aiter-drops", title, default_ext, bytes)
}

fn write_temp_clip_file(
    subdir: &str,
    title: &str,
    default_ext: &str,
    bytes: &[u8],
) -> Result<PathBuf, AppError> {
    let dir = std::env::temp_dir().join(subdir);
    fs::create_dir_all(&dir).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    let clean = sanitize_filename(title);
    let final_name = if clean.contains('.') {
        format!(
            "{}-{}",
            &uuid::Uuid::new_v4().simple().to_string()[..8],
            clean
        )
    } else {
        format!(
            "{}-{}.{default_ext}",
            &uuid::Uuid::new_v4().simple().to_string()[..8],
            clean
        )
    };
    let dest = dir.join(final_name);
    fs::write(&dest, bytes).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&dest, fs::Permissions::from_mode(0o600));
    }
    Ok(dest)
}

fn encode_rgba_to_png(width: usize, height: usize, rgba: &[u8]) -> Result<Vec<u8>, AppError> {
    let w = u32::try_from(width).map_err(|_| AppError::new(ErrorCode::ClipboardError, "Width"))?;
    let h =
        u32::try_from(height).map_err(|_| AppError::new(ErrorCode::ClipboardError, "Height"))?;
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, w, h);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut writer = enc
            .write_header()
            .map_err(|e| AppError::new(ErrorCode::ClipboardError, e.to_string()))?;
        writer
            .write_image_data(rgba)
            .map_err(|e| AppError::new(ErrorCode::ClipboardError, e.to_string()))?;
    }
    Ok(out)
}

fn decode_clipboard_png(png_bytes: &[u8]) -> Result<ImageData<'static>, AppError> {
    let mut decoder = png::Decoder::new(Cursor::new(png_bytes));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder
        .read_info()
        .map_err(|e| AppError::new(ErrorCode::ClipboardError, e.to_string()))?;
    let buf_len = reader
        .output_buffer_size()
        .ok_or_else(|| AppError::new(ErrorCode::ClipboardError, "PNG size overflow"))?;
    let mut buf = vec![0_u8; buf_len];
    let info = reader
        .next_frame(&mut buf)
        .map_err(|e| AppError::new(ErrorCode::ClipboardError, e.to_string()))?;
    buf.truncate(info.buffer_size());
    let w = usize::try_from(info.width).unwrap_or(0);
    let h = usize::try_from(info.height).unwrap_or(0);
    let rgba = match info.color_type {
        png::ColorType::Rgba => buf,
        png::ColorType::Rgb => {
            let mut out = Vec::with_capacity(w * h * 4);
            for chunk in buf.as_chunks::<3>().0 {
                out.extend_from_slice(&[chunk[0], chunk[1], chunk[2], 255]);
            }
            out
        }
        png::ColorType::Grayscale => buf.into_iter().flat_map(|v| [v, v, v, 255]).collect(),
        png::ColorType::GrayscaleAlpha => buf
            .as_chunks::<2>()
            .0
            .iter()
            .flat_map(|&[v, a]| [v, v, v, a])
            .collect(),
        png::ColorType::Indexed => {
            return Err(AppError::new(
                ErrorCode::ClipboardError,
                "Unsupported PNG color type",
            ))
        }
    };
    Ok(ImageData {
        width: w,
        height: h,
        bytes: Cow::Owned(rgba),
    })
}

#[cfg(test)]
mod tests;
