//! Cross-platform pure-Rust encoders and decoders for Windows clipboard formats
//! (`HTML Format`, `CF_DIB` / `BMP`, and `PNG`).

use std::io::Cursor;

use png::{ColorType, Decoder, Transformations};

const CF_HTML_PREFIX: &str = "Version:0.9\r\n";
const CF_HTML_BODY_PRE: &str = "<html><body>\r\n<!--StartFragment-->";
const CF_HTML_BODY_POST: &str = "<!--EndFragment-->\r\n</body></html>";
const BI_RGB: u32 = 0;
const BI_BITFIELDS: u32 = 3;
const MAX_DIB_DIM: usize = 16_384;

pub(crate) fn encode_cf_html(fragment: &str) -> String {
    let header_len = format!(
        "{CF_HTML_PREFIX}StartHTML:0000000000\r\nEndHTML:0000000000\r\nStartFragment:0000000000\r\nEndFragment:0000000000\r\n"
    )
    .len();
    let start_html = header_len;
    let start_frag = start_html + CF_HTML_BODY_PRE.len();
    let end_frag = start_frag + fragment.len();
    let end_html = end_frag + CF_HTML_BODY_POST.len();
    format!(
        "{CF_HTML_PREFIX}StartHTML:{start_html:010}\r\nEndHTML:{end_html:010}\r\nStartFragment:{start_frag:010}\r\nEndFragment:{end_frag:010}\r\n{CF_HTML_BODY_PRE}{fragment}{CF_HTML_BODY_POST}"
    )
}

pub(crate) fn decode_cf_html(raw: &[u8]) -> Option<String> {
    let clean = match raw.iter().position(|&b| b == 0) {
        Some(pos) => &raw[..pos],
        None => raw,
    };
    let text = std::str::from_utf8(clean).ok()?;
    let parse_offset = |label: &str| -> Option<usize> {
        let line = text.lines().find(|l| l.starts_with(label))?;
        line.split_once(':')?.1.trim().parse::<usize>().ok()
    };
    if let (Some(start), Some(end)) = (parse_offset("StartFragment"), parse_offset("EndFragment")) {
        if start <= end && end <= clean.len() {
            if let Ok(slice) = std::str::from_utf8(&clean[start..end]) {
                let trimmed = slice.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
            }
        }
    }
    if let Some((_, after_start)) = text.split_once("<!--StartFragment-->") {
        let frag = after_start
            .split_once("<!--EndFragment-->")
            .map_or(after_start, |(left, _)| left)
            .trim();
        if !frag.is_empty() {
            return Some(frag.to_string());
        }
    }
    let fallback = text.trim();
    (!fallback.is_empty()).then(|| fallback.to_string())
}

pub(crate) fn decode_png_to_rgba(png_bytes: &[u8]) -> Option<(usize, usize, Vec<u8>)> {
    let mut decoder = Decoder::new(Cursor::new(png_bytes));
    decoder.set_transformations(Transformations::EXPAND | Transformations::STRIP_16);
    let mut reader = decoder.read_info().ok()?;
    let buf_size = reader.output_buffer_size()?;
    let mut raw = vec![0_u8; buf_size];
    let info = reader.next_frame(&mut raw).ok()?;
    let bytes = &raw[..info.buffer_size()];
    let w = usize::try_from(info.width).ok()?;
    let h = usize::try_from(info.height).ok()?;
    if w == 0 || h == 0 {
        return None;
    }
    let rgba = match info.color_type {
        ColorType::Rgba => bytes.to_vec(),
        ColorType::Rgb => {
            let mut out = Vec::with_capacity(w.checked_mul(h)?.checked_mul(4)?);
            for &[r, g, b] in bytes.as_chunks::<3>().0 {
                out.extend_from_slice(&[r, g, b, 255]);
            }
            out
        }
        ColorType::GrayscaleAlpha => {
            let mut out = Vec::with_capacity(w.checked_mul(h)?.checked_mul(4)?);
            for &[g, a] in bytes.as_chunks::<2>().0 {
                out.extend_from_slice(&[g, g, g, a]);
            }
            out
        }
        ColorType::Grayscale => {
            let mut out = Vec::with_capacity(w.checked_mul(h)?.checked_mul(4)?);
            for &g in bytes {
                out.extend_from_slice(&[g, g, g, 255]);
            }
            out
        }
        ColorType::Indexed => return None,
    };
    Some((w, h, rgba))
}

pub(crate) fn encode_rgba_to_dib(width: usize, height: usize, rgba: &[u8]) -> Option<Vec<u8>> {
    if width == 0 || height == 0 || width > MAX_DIB_DIM || height > MAX_DIB_DIM {
        return None;
    }
    let expected = width.checked_mul(height)?.checked_mul(4)?;
    if rgba.len() != expected {
        return None;
    }
    let w_i32 = i32::try_from(width).ok()?;
    let h_i32 = i32::try_from(height).ok()?;
    let img_bytes = u32::try_from(expected).ok()?;

    let mut out = Vec::with_capacity(40 + expected);
    out.extend_from_slice(&40_u32.to_le_bytes());
    out.extend_from_slice(&w_i32.to_le_bytes());
    out.extend_from_slice(&h_i32.to_le_bytes());
    out.extend_from_slice(&1_u16.to_le_bytes());
    out.extend_from_slice(&32_u16.to_le_bytes());
    out.extend_from_slice(&BI_RGB.to_le_bytes());
    out.extend_from_slice(&img_bytes.to_le_bytes());
    out.extend_from_slice(&[0_u8; 16]);

    let row_bytes = width * 4;
    for y in (0..height).rev() {
        let row = &rgba[y * row_bytes..(y + 1) * row_bytes];
        for &[r, g, b, a] in row.as_chunks::<4>().0 {
            out.extend_from_slice(&[b, g, r, a]);
        }
    }
    Some(out)
}

fn le_u32(slice: &[u8], off: usize) -> Option<u32> {
    let chunk: [u8; 4] = slice.get(off..off + 4)?.try_into().ok()?;
    Some(u32::from_le_bytes(chunk))
}

fn le_i32(slice: &[u8], off: usize) -> Option<i32> {
    let chunk: [u8; 4] = slice.get(off..off + 4)?.try_into().ok()?;
    Some(i32::from_le_bytes(chunk))
}

fn le_u16(slice: &[u8], off: usize) -> Option<u16> {
    let chunk: [u8; 2] = slice.get(off..off + 2)?.try_into().ok()?;
    Some(u16::from_le_bytes(chunk))
}

fn extract_channel(pixel: u32, mask: u32) -> u8 {
    if mask == 0 {
        return 0;
    }
    let shift = mask.trailing_zeros();
    let shifted = (pixel & mask) >> shift;
    let max_val = mask >> shift;
    if max_val == 255 {
        u8::try_from(shifted).unwrap_or(255)
    } else if max_val == 0 {
        0
    } else {
        u8::try_from((u64::from(shifted) * 255) / u64::from(max_val)).unwrap_or(255)
    }
}

pub(crate) fn decode_bmp_or_dib_to_rgba(bytes: &[u8]) -> Option<(usize, usize, Vec<u8>)> {
    let (dib, explicit_pixel_offset) = if bytes.starts_with(b"BM") {
        let off = usize::try_from(le_u32(bytes, 10)?).ok()?;
        (bytes.get(14..)?, off.checked_sub(14))
    } else {
        (bytes, None)
    };
    let header_size = usize::try_from(le_u32(dib, 0)?).ok()?;
    if header_size < 40 || dib.len() < header_size {
        return None;
    }
    let width_i32 = le_i32(dib, 4)?;
    let height_i32 = le_i32(dib, 8)?;
    if width_i32 <= 0 || height_i32 == 0 {
        return None;
    }
    let width = usize::try_from(width_i32).ok()?;
    let top_down = height_i32 < 0;
    let height = usize::try_from(height_i32.unsigned_abs()).ok()?;
    if width > MAX_DIB_DIM || height > MAX_DIB_DIM {
        return None;
    }
    let planes = le_u16(dib, 12)?;
    let bpp = le_u16(dib, 14)?;
    let compression = le_u32(dib, 16)?;
    if planes != 1 || !matches!(bpp, 24 | 32) || !matches!(compression, BI_RGB | BI_BITFIELDS) {
        return None;
    }
    let mask_bytes = if compression == BI_BITFIELDS && header_size == 40 {
        12_usize
    } else {
        0_usize
    };
    let (r_mask, g_mask, b_mask, a_mask) = if compression == BI_BITFIELDS {
        let r = le_u32(dib, 40)?;
        let g = le_u32(dib, 44)?;
        let b = le_u32(dib, 48)?;
        let a = if header_size >= 56 {
            le_u32(dib, 52).unwrap_or(0)
        } else {
            0
        };
        (r, g, b, a)
    } else {
        (0x00FF_0000, 0x0000_FF00, 0x0000_00FF, 0xFF00_0000)
    };
    let pixel_offset = explicit_pixel_offset.unwrap_or(header_size + mask_bytes);
    let stride = (width.checked_mul(usize::from(bpp))?.checked_add(31)? / 32).checked_mul(4)?;
    let needed = pixel_offset.checked_add(stride.checked_mul(height)?)?;
    if dib.len() < needed {
        return None;
    }
    let mut out = vec![0_u8; width.checked_mul(height)?.checked_mul(4)?];
    let mut any_nonzero_alpha = false;
    for y in 0..height {
        let src_row = if top_down { y } else { height - 1 - y };
        let src = &dib[pixel_offset + src_row * stride..pixel_offset + (src_row + 1) * stride];
        let dst_off = y * width * 4;
        if bpp == 24 {
            for x in 0..width {
                let b = src[x * 3];
                let g = src[x * 3 + 1];
                let r = src[x * 3 + 2];
                out[dst_off + x * 4..dst_off + x * 4 + 4].copy_from_slice(&[r, g, b, 255]);
            }
            any_nonzero_alpha = true;
        } else {
            for x in 0..width {
                let px = le_u32(src, x * 4)?;
                let r = extract_channel(px, r_mask);
                let g = extract_channel(px, g_mask);
                let b = extract_channel(px, b_mask);
                let a = if a_mask == 0 {
                    255
                } else {
                    extract_channel(px, a_mask)
                };
                if a != 0 {
                    any_nonzero_alpha = true;
                }
                out[dst_off + x * 4..dst_off + x * 4 + 4].copy_from_slice(&[r, g, b, a]);
            }
        }
    }
    if bpp == 32 && !any_nonzero_alpha {
        for px in out.as_chunks_mut::<4>().0 {
            px[3] = 255;
        }
    }
    Some((width, height, out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_cf_html_with_utf8_cjk_byte_offsets() {
        let frag = "<b>你好 Aiter</b> &amp; Beam";
        let wire = encode_cf_html(frag);
        assert_eq!(decode_cf_html(wire.as_bytes()).as_deref(), Some(frag));
    }

    #[test]
    fn round_trips_rgba_through_dib_and_decodes_24bit_bmp() -> Result<(), &'static str> {
        let rgba = vec![
            10, 20, 30, 255, 40, 50, 60, 200, // row 0 (2x2)
            70, 80, 90, 150, 100, 110, 120, 255, // row 1
        ];
        let dib = encode_rgba_to_dib(2, 2, &rgba).ok_or("dib encode")?;
        assert_eq!(decode_bmp_or_dib_to_rgba(&dib), Some((2, 2, rgba)));

        // Minimal 1x1 24-bit BGR BMP with BM file header and 4-byte padded row.
        let mut bmp = vec![0_u8; 58];
        bmp[0..2].copy_from_slice(b"BM");
        bmp[10..14].copy_from_slice(&54_u32.to_le_bytes());
        bmp[14..18].copy_from_slice(&40_u32.to_le_bytes());
        bmp[18..22].copy_from_slice(&1_i32.to_le_bytes());
        bmp[22..26].copy_from_slice(&1_i32.to_le_bytes());
        bmp[26..28].copy_from_slice(&1_u16.to_le_bytes());
        bmp[28..30].copy_from_slice(&24_u16.to_le_bytes());
        bmp[54..57].copy_from_slice(&[0x33, 0x22, 0x11]); // B, G, R
        assert_eq!(
            decode_bmp_or_dib_to_rgba(&bmp),
            Some((1, 1, vec![0x11, 0x22, 0x33, 255]))
        );
        Ok(())
    }
}
