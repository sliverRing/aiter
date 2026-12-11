#![cfg(windows)]

use std::borrow::Cow;
use std::path::PathBuf;

use arboard::ImageData;
use clipboard_win::formats;
use clipboard_win::{raw, Clipboard, Getter};

use super::clip_formats::{
    decode_bmp_or_dib_to_rgba, decode_cf_html, decode_png_to_rgba, encode_cf_html,
    encode_rgba_to_dib,
};
use super::{host, with_clipboard, ClipSnapshot};

const CF_UNICODETEXT_ID: u32 = 13;
const CF_DIB_ID: u32 = 8;
const CF_DIBV5_ID: u32 = 17;

fn read_registered_format_bytes(name: &str) -> Option<Vec<u8>> {
    let format = raw::register_format(name)?;
    if !raw::is_format_avail(format.get()) {
        return None;
    }
    let mut buf = Vec::new();
    raw::get_vec(format.get(), &mut buf).ok()?;
    (!buf.is_empty()).then_some(buf)
}

fn read_image_from_open_clipboard() -> Option<ImageData<'static>> {
    if let Some(png_bytes) = read_registered_format_bytes("PNG") {
        if let Some((width, height, rgba)) = decode_png_to_rgba(&png_bytes) {
            return Some(ImageData {
                width,
                height,
                bytes: Cow::Owned(rgba),
            });
        }
    }
    if raw::is_format_avail(CF_DIB_ID) {
        let mut dib = Vec::new();
        if raw::get_vec(CF_DIB_ID, &mut dib).is_ok() {
            if let Some((width, height, rgba)) = decode_bmp_or_dib_to_rgba(&dib) {
                return Some(ImageData {
                    width,
                    height,
                    bytes: Cow::Owned(rgba),
                });
            }
        }
    }
    let mut bmp = Vec::new();
    if formats::Bitmap.read_clipboard(&mut bmp).is_ok() {
        if let Some((width, height, rgba)) = decode_bmp_or_dib_to_rgba(&bmp) {
            return Some(ImageData {
                width,
                height,
                bytes: Cow::Owned(rgba),
            });
        }
    }
    None
}

fn open_clipboard_with_backoff() -> Result<Clipboard, arboard::Error> {
    let mut last_err = None;
    for delay_ms in [0_u64, 15, 35, 70] {
        if delay_ms > 0 {
            std::thread::sleep(std::time::Duration::from_millis(delay_ms));
        }
        match Clipboard::new_attempts(10) {
            Ok(session) => return Ok(session),
            Err(err) => last_err = Some(err),
        }
    }
    Err(arboard::Error::Unknown {
        description: format!(
            "OpenClipboard failed: {}",
            last_err.map_or_else(|| "busy".to_string(), |e| e.to_string())
        ),
    })
}

pub(super) fn read_snapshot(include_image: bool) -> Result<ClipSnapshot, arboard::Error> {
    let (mut snapshot, try_dibv5_fallback) = {
        let _guard = host();
        let _session = open_clipboard_with_backoff()?;
        let mut files: Vec<PathBuf> = Vec::new();
        let _ = formats::FileList.read_clipboard(&mut files);

        let mut text_buf = String::new();
        let text = formats::Unicode
            .read_clipboard(&mut text_buf)
            .ok()
            .map(|_| text_buf)
            .filter(|t| !t.is_empty());

        let html = read_registered_format_bytes("HTML Format")
            .and_then(|bytes| decode_cf_html(&bytes))
            .filter(|h| !h.trim().is_empty());

        let (image, needs_dibv5) = if include_image && files.is_empty() {
            match read_image_from_open_clipboard() {
                Some(img) => (Some(img), false),
                None => (None, raw::is_format_avail(CF_DIBV5_ID)),
            }
        } else {
            (None, false)
        };

        (
            ClipSnapshot {
                text,
                html,
                image,
                files,
            },
            needs_dibv5,
        )
    };

    if snapshot.image.is_none() && try_dibv5_fallback {
        snapshot.image = with_clipboard(arboard::Clipboard::get_image)
            .ok()
            .filter(|img| img.width > 0 && img.height > 0);
    }
    Ok(snapshot)
}

pub(super) fn write_formats(
    text: Option<&str>,
    html: Option<&str>,
    png: Option<&[u8]>,
    image: Option<&ImageData<'static>>,
) -> Result<(), arboard::Error> {
    if text.is_none() && html.is_none() && png.is_none() && image.is_none() {
        return Err(arboard::Error::ContentNotAvailable);
    }
    let _guard = host();
    let _session = open_clipboard_with_backoff()?;
    raw::empty().map_err(|err| arboard::Error::Unknown {
        description: format!("EmptyClipboard failed: {err}"),
    })?;

    let mut wrote_any = false;
    if let Some(text) = text {
        let mut utf16: Vec<u16> = text.encode_utf16().collect();
        utf16.push(0);
        let bytes: Vec<u8> = utf16.into_iter().flat_map(u16::to_le_bytes).collect();
        if raw::set_without_clear(CF_UNICODETEXT_ID, &bytes).is_ok() {
            wrote_any = true;
        }
    }
    if let Some(html) = html {
        if let Some(format) = raw::register_format("HTML Format") {
            let wire = encode_cf_html(html);
            if raw::set_without_clear(format.get(), wire.as_bytes()).is_ok() {
                wrote_any = true;
            }
        }
    }
    if let Some(png) = png {
        if let Some(format) = raw::register_format("PNG") {
            if raw::set_without_clear(format.get(), png).is_ok() {
                wrote_any = true;
            }
        }
    }
    if let Some(image) = image {
        if let Some(dib) = encode_rgba_to_dib(image.width, image.height, image.bytes.as_ref()) {
            if raw::set_without_clear(CF_DIB_ID, &dib).is_ok() {
                wrote_any = true;
            }
        }
    }

    if wrote_any {
        Ok(())
    } else {
        Err(arboard::Error::Unknown {
            description: "Windows clipboard rejected all representations".into(),
        })
    }
}
