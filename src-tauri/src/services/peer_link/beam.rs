mod capture;
pub(crate) mod clip;
mod clipboard_store;
pub(crate) mod inbound;
mod service;
pub(crate) mod store;
pub(crate) mod store_io;
pub(crate) mod stream;
pub(crate) mod transfers;
pub(crate) mod wire;

use std::borrow::Cow;
use std::io::Cursor;

use arboard::ImageData;
use sha2::{Digest, Sha256};

use crate::contracts::PeerBeamKind;
use crate::error::{AppError, ErrorCode};

pub(crate) use self::capture::{capture_edge_clipboard, CaptureOptions, CaptureResult};
#[cfg(test)]
pub(crate) use self::store::materialize_inbound_beam;
pub(crate) use self::store::StoredBeam;
#[cfg(test)]
use self::store::{apply_auto_clipboard, materialize_with_clipboard, sniff_mime, ClipboardContent};
pub(crate) use self::transfers::BeamRuntime;
#[cfg(test)]
use self::wire::MAX_CLIPBOARD_BYTES;
pub(crate) use self::wire::{BeamHeader, BeamSource, PartFormat, WirePart};

/// Snapshot previews never carry more than this many bytes of text (BEAM-06).
pub(crate) const PREVIEW_BYTES: usize = 4096;

/// One in-memory Beam with a single representation (manual text, tests).
#[derive(Debug, Clone)]
pub struct BeamWirePacket {
    pub id: String,
    pub kind: PeerBeamKind,
    pub title: String,
    pub auto_clipboard: bool,
    pub payload: Vec<u8>,
}

/// Clipboard representations captured and written together (CLIP-02).
#[derive(Debug, Clone, Default)]
pub(crate) struct ClipBundle {
    pub id: String,
    pub title: String,
    pub text: Option<String>,
    pub html: Option<String>,
    pub png: Option<Vec<u8>>,
    /// Echo-suppression key; independent of PNG encoder output.
    pub digest: [u8; 32],
}

impl ClipBundle {
    #[cfg(test)]
    pub(crate) fn text(id: &str, text: &str) -> Self {
        Self {
            id: id.to_owned(),
            title: "clipboard".to_owned(),
            text: Some(text.to_owned()),
            html: None,
            png: None,
            digest: content_digest(Some(text), None, None),
        }
    }

    pub(crate) fn kind(&self) -> PeerBeamKind {
        if self.text.is_some() || self.png.is_none() {
            PeerBeamKind::Text
        } else {
            PeerBeamKind::ImagePng
        }
    }

    pub(crate) fn into_wire(self) -> (BeamHeader, Vec<Vec<u8>>) {
        let mut parts = Vec::new();
        let mut body = Vec::new();
        let mut push = |format, bytes: Vec<u8>| {
            parts.push(WirePart {
                format,
                len: bytes.len() as u64,
            });
            body.push(bytes);
        };
        let kind = self.kind();
        if let Some(text) = self.text {
            push(PartFormat::Text, text.into_bytes());
        }
        if let Some(html) = self.html {
            push(PartFormat::Html, html.into_bytes());
        }
        if let Some(png) = self.png {
            push(PartFormat::Png, png);
        }
        let header = BeamHeader {
            id: self.id,
            kind,
            title: self.title,
            auto_clipboard: true,
            source: BeamSource::Clipboard,
            parts,
            resumable: false,
            digest: Some(hex(&self.digest)),
            mime: None,
        };
        (header, body)
    }

    /// Rebuilds a bundle; invalid UTF-8 fails before anything touches the clipboard.
    pub(crate) fn from_wire(header: &BeamHeader, parts: Vec<Vec<u8>>) -> Result<Self, AppError> {
        let utf8 = |bytes: Vec<u8>| {
            String::from_utf8(bytes)
                .map_err(|_| AppError::new(ErrorCode::InvalidInput, "Clipboard text is not UTF-8"))
        };
        let mut bundle = Self {
            id: header.id.clone(),
            title: header.title.clone(),
            ..Self::default()
        };
        for (meta, bytes) in header.parts.iter().zip(parts) {
            match meta.format {
                PartFormat::Text => bundle.text = Some(utf8(bytes)?),
                PartFormat::Html => bundle.html = Some(utf8(bytes)?),
                PartFormat::Png => bundle.png = Some(bytes),
                PartFormat::Bytes => {}
            }
        }
        if bundle.text.is_none() && bundle.png.is_none() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Empty clipboard bundle",
            ));
        }
        let png_key = bundle.png.as_deref().map(|p| Sha256::digest(p).into());
        bundle.digest = header.digest.as_deref().and_then(unhex).unwrap_or_else(|| {
            content_digest(bundle.text.as_deref(), bundle.html.as_deref(), png_key)
        });
        Ok(bundle)
    }
}

pub(crate) fn content_digest(
    text: Option<&str>,
    html: Option<&str>,
    image_key: Option<[u8; 32]>,
) -> [u8; 32] {
    let mut hasher = Sha256::new();
    for (tag, bytes) in [
        (b't', text.map(str::as_bytes)),
        (b'h', html.map(str::as_bytes)),
    ] {
        if let Some(bytes) = bytes {
            hasher.update([tag]);
            hasher.update((bytes.len() as u64).to_le_bytes());
            hasher.update(bytes);
        }
    }
    if let Some(key) = image_key {
        hasher.update(b"i");
        hasher.update(key);
    }
    hasher.finalize().into()
}

/// Cheap image identity: dimensions plus ~64K sampled pixels, so an unchanged
/// screenshot is recognised without encoding it.
pub(crate) fn image_key(image: &ImageData<'_>) -> [u8; 32] {
    let bytes = image.bytes.as_ref();
    let pixels = bytes.len() / 4;
    let step = (pixels / 65_536).max(1) | 1;
    let mut hasher = Sha256::new();
    hasher.update((image.width as u64).to_le_bytes());
    hasher.update((image.height as u64).to_le_bytes());
    for px in bytes.as_chunks::<4>().0.iter().step_by(step) {
        hasher.update(px);
    }
    hasher.finalize().into()
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(out, "{b:02x}");
    }
    out
}

fn unhex(s: &str) -> Option<[u8; 32]> {
    let mut out = [0_u8; 32];
    if s.len() != 64 {
        return None;
    }
    for (i, slot) in out.iter_mut().enumerate() {
        *slot = u8::from_str_radix(s.get(i * 2..i * 2 + 2)?, 16).ok()?;
    }
    Some(out)
}

/// First `PREVIEW_BYTES` of text on a char boundary, plus whether it was cut.
pub(crate) fn text_preview(text: &str) -> (String, bool) {
    if text.len() <= PREVIEW_BYTES {
        return (text.to_owned(), false);
    }
    let mut end = PREVIEW_BYTES;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    (text[..end].to_owned(), true)
}

pub(crate) fn display_beam_title(kind: PeerBeamKind, raw: &str) -> String {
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
            "Text snippet".to_owned()
        } else {
            trimmed.to_owned()
        };
    }
    self::store::sanitize_filename(raw)
}

pub(crate) fn encode_rgba_to_png(
    width: usize,
    height: usize,
    rgba: &[u8],
) -> Result<Vec<u8>, AppError> {
    let w = u32::try_from(width).map_err(|_| AppError::new(ErrorCode::ClipboardError, "Width"))?;
    let h =
        u32::try_from(height).map_err(|_| AppError::new(ErrorCode::ClipboardError, "Height"))?;
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, w, h);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        enc.set_compression(png::Compression::Fast);
        let mut writer = enc
            .write_header()
            .map_err(|e| AppError::new(ErrorCode::ClipboardError, e.to_string()))?;
        writer
            .write_image_data(rgba)
            .map_err(|e| AppError::new(ErrorCode::ClipboardError, e.to_string()))?;
    }
    Ok(out)
}

pub(crate) fn decode_clipboard_png(png_bytes: &[u8]) -> Result<ImageData<'static>, AppError> {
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
