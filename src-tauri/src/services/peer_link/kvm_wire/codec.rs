//! Length-prefixed binary framing between the main process and the native input helper.
//! Hot input frames are fixed-size binary; rare frames fall back to JSON.

use std::io::{Error, ErrorKind, Read, Result, Write};

use super::{KvmControlFrame, PointerSample, SidecarIpcFrame};
use crate::services::peer_link::kvm_pointer::Point;

const TAG_JSON: u8 = 0;
const TAG_POINTER: u8 = 1;
const TAG_KEY: u8 = 2;
const TAG_BUTTON: u8 = 3;
const TAG_WHEEL: u8 = 4;
const TAG_HEARTBEAT: u8 = 5;
const TAG_CTRL_POINTER: u8 = 6;
const MAX_FRAME_BYTES: usize = 256 * 1024;

fn invalid(message: &'static str) -> Error {
    Error::new(ErrorKind::InvalidData, message)
}

fn put_pointer(out: &mut Vec<u8>, p: PointerSample) {
    out.extend_from_slice(&p.capture.to_le_bytes());
    out.extend_from_slice(&p.seq.to_le_bytes());
    out.extend_from_slice(&p.point.x.to_le_bytes());
    out.extend_from_slice(&p.point.y.to_le_bytes());
}

struct Cursor<'a>(&'a [u8]);
impl Cursor<'_> {
    fn take<const N: usize>(&mut self) -> Result<[u8; N]> {
        let (head, rest) = self
            .0
            .split_first_chunk::<N>()
            .ok_or_else(|| invalid("Truncated sidecar frame"))?;
        self.0 = rest;
        Ok(*head)
    }
    fn u8(&mut self) -> Result<u8> {
        Ok(self.take::<1>()?[0])
    }
    fn u16(&mut self) -> Result<u16> {
        Ok(u16::from_le_bytes(self.take()?))
    }
    fn i32(&mut self) -> Result<i32> {
        Ok(i32::from_le_bytes(self.take()?))
    }
    fn f32(&mut self) -> Result<f32> {
        Ok(f32::from_le_bytes(self.take()?))
    }
    fn pointer(&mut self) -> Result<PointerSample> {
        Ok(PointerSample {
            capture: u64::from_le_bytes(self.take()?),
            seq: u32::from_le_bytes(self.take()?),
            point: Point::new(self.i32()?, self.i32()?),
        })
    }
}

fn encode_control_body(frame: &KvmControlFrame, out: &mut Vec<u8>, raw_json: bool) -> Result<()> {
    match frame {
        KvmControlFrame::Heartbeat => out.push(TAG_HEARTBEAT),
        KvmControlFrame::Pointer { pointer } => {
            out.push(TAG_CTRL_POINTER);
            put_pointer(out, *pointer);
        }
        KvmControlFrame::KeyHid {
            hid_usage,
            down,
            modifiers,
        } => {
            out.push(TAG_KEY);
            out.extend_from_slice(&hid_usage.to_le_bytes());
            out.extend_from_slice(&[u8::from(*down), *modifiers]);
        }
        KvmControlFrame::MouseButton {
            button,
            down,
            modifiers,
            pointer,
        } => {
            out.extend_from_slice(&[TAG_BUTTON, *button, u8::from(*down), *modifiers]);
            put_pointer(out, *pointer);
        }
        KvmControlFrame::Wheel {
            pointer,
            dx,
            dy,
            px,
            py,
            phase,
            momentum,
        } => {
            out.push(TAG_WHEEL);
            put_pointer(out, *pointer);
            out.extend_from_slice(&dx.to_le_bytes());
            out.extend_from_slice(&dy.to_le_bytes());
            out.extend_from_slice(&px.to_le_bytes());
            out.extend_from_slice(&py.to_le_bytes());
            out.extend_from_slice(&[*phase, *momentum]);
        }
        other => {
            if !raw_json {
                out.push(TAG_JSON);
            }
            serde_json::to_writer(&mut *out, other)
                .map_err(|e| Error::new(ErrorKind::InvalidData, e))?;
        }
    }
    Ok(())
}

/// Serialises one control frame into `out` without a length prefix, using compact binary
/// tags for hot input frames and raw JSON for rare frames.
pub fn encode_control_payload(frame: &KvmControlFrame, out: &mut Vec<u8>) -> Result<()> {
    out.clear();
    encode_control_body(frame, out, true)?;
    if out.len() > MAX_FRAME_BYTES {
        return Err(Error::new(ErrorKind::InvalidInput, "Frame too large"));
    }
    Ok(())
}

/// Decodes a QUIC KVM control payload, auto-discriminating raw JSON (`0x7B`) from compact
/// binary tags (`0..=6`) without needing an extra handshake.
pub fn decode_control_payload(payload: &[u8]) -> Result<KvmControlFrame> {
    if payload.first().copied() == Some(b'{') {
        return serde_json::from_slice(payload).map_err(|e| Error::new(ErrorKind::InvalidData, e));
    }
    match decode_sidecar_payload(payload)? {
        SidecarIpcFrame::Control(ctrl) => Ok(ctrl),
        SidecarIpcFrame::Datagram { pointer } => Ok(KvmControlFrame::Pointer { pointer }),
    }
}

/// Serialises one frame, including its 4-byte length prefix, into `out`.
pub fn encode_sidecar_frame(frame: &SidecarIpcFrame, out: &mut Vec<u8>) -> Result<()> {
    out.clear();
    out.extend_from_slice(&[0; 4]);
    match frame {
        SidecarIpcFrame::Datagram { pointer } => {
            out.push(TAG_POINTER);
            put_pointer(out, *pointer);
        }
        SidecarIpcFrame::Control(ctrl) => encode_control_body(ctrl, out, false)?,
    }
    let len = u32::try_from(out.len() - 4)
        .ok()
        .filter(|len| *len as usize <= MAX_FRAME_BYTES)
        .ok_or_else(|| Error::new(ErrorKind::InvalidInput, "Frame too large"))?;
    out[..4].copy_from_slice(&len.to_le_bytes());
    Ok(())
}

pub fn decode_sidecar_payload(payload: &[u8]) -> Result<SidecarIpcFrame> {
    let (&tag, body) = payload
        .split_first()
        .ok_or_else(|| invalid("Empty sidecar frame"))?;
    let mut c = Cursor(body);
    let frame = match tag {
        TAG_POINTER => SidecarIpcFrame::Datagram {
            pointer: c.pointer()?,
        },
        TAG_CTRL_POINTER => SidecarIpcFrame::Control(KvmControlFrame::Pointer {
            pointer: c.pointer()?,
        }),
        TAG_HEARTBEAT => SidecarIpcFrame::Control(KvmControlFrame::Heartbeat),
        TAG_KEY => SidecarIpcFrame::Control(KvmControlFrame::KeyHid {
            hid_usage: c.u16()?,
            down: c.u8()? != 0,
            modifiers: c.u8()?,
        }),
        TAG_BUTTON => SidecarIpcFrame::Control(KvmControlFrame::MouseButton {
            button: c.u8()?,
            down: c.u8()? != 0,
            modifiers: c.u8()?,
            pointer: c.pointer()?,
        }),
        TAG_WHEEL => SidecarIpcFrame::Control(KvmControlFrame::Wheel {
            pointer: c.pointer()?,
            dx: c.i32()?,
            dy: c.i32()?,
            px: c.f32()?,
            py: c.f32()?,
            phase: c.u8()?,
            momentum: c.u8()?,
        }),
        TAG_JSON => {
            return serde_json::from_slice(body)
                .map(SidecarIpcFrame::Control)
                .map_err(|e| Error::new(ErrorKind::InvalidData, e));
        }
        _ => return Err(invalid("Unknown sidecar frame tag")),
    };
    if c.0.is_empty() {
        Ok(frame)
    } else {
        Err(invalid("Trailing bytes in sidecar frame"))
    }
}

/// Writes one frame with a single `write_all`, reusing `buf` between calls.
pub fn write_sidecar_frame_buf<W: Write>(
    writer: &mut W,
    frame: &SidecarIpcFrame,
    buf: &mut Vec<u8>,
) -> Result<()> {
    encode_sidecar_frame(frame, buf)?;
    writer.write_all(buf)?;
    writer.flush()
}

pub fn write_sidecar_frame<W: Write>(writer: &mut W, frame: &SidecarIpcFrame) -> Result<()> {
    write_sidecar_frame_buf(writer, frame, &mut Vec::with_capacity(64))
}

pub fn read_sidecar_frame<R: Read>(reader: &mut R) -> Result<SidecarIpcFrame> {
    let mut len_buf = [0_u8; 4];
    reader.read_exact(&mut len_buf)?;
    let len = usize::try_from(u32::from_le_bytes(len_buf)).unwrap_or(0);
    if len == 0 || len > MAX_FRAME_BYTES {
        return Err(invalid("Invalid sidecar frame length"));
    }
    let mut buf = vec![0_u8; len];
    reader.read_exact(&mut buf)?;
    decode_sidecar_payload(&buf)
}
