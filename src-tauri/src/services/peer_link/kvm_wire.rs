use std::io::{Read, Write};

use serde::{Deserialize, Serialize};

use crate::contracts::{KvmEdgeSide, KvmModifierProfile};

pub const MOD_LEFT_CTRL: u8 = 1 << 0;
pub const MOD_LEFT_SHIFT: u8 = 1 << 1;
pub const MOD_LEFT_ALT: u8 = 1 << 2;
pub const MOD_LEFT_META: u8 = 1 << 3;
pub const MOD_CAPS_LOCK: u8 = 1 << 4;

pub const DGRAM_TAG_MOUSE_DELTA: u8 = 0x01;
pub const DGRAM_TAG_WHEEL: u8 = 0x02;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KvmDatagram {
    MouseDelta { seq: u32, dx: i16, dy: i16 },
    Wheel { dx: i16, dy: i16, pixel: bool },
}

impl KvmDatagram {
    pub fn encode(self) -> [u8; 9] {
        match self {
            Self::MouseDelta { seq, dx, dy } => {
                let mut buf = [0_u8; 9];
                buf[0] = DGRAM_TAG_MOUSE_DELTA;
                buf[1..5].copy_from_slice(&seq.to_le_bytes());
                buf[5..7].copy_from_slice(&dx.to_le_bytes());
                buf[7..9].copy_from_slice(&dy.to_le_bytes());
                buf
            }
            Self::Wheel { dx, dy, pixel } => {
                let mut buf = [0_u8; 9];
                buf[0] = DGRAM_TAG_WHEEL;
                buf[1] = u8::from(pixel);
                buf[5..7].copy_from_slice(&dx.to_le_bytes());
                buf[7..9].copy_from_slice(&dy.to_le_bytes());
                buf
            }
        }
    }

    pub fn decode(raw: &[u8]) -> Option<Self> {
        if raw.len() < 9 {
            return None;
        }
        match raw[0] {
            DGRAM_TAG_MOUSE_DELTA => {
                let seq = u32::from_le_bytes([raw[1], raw[2], raw[3], raw[4]]);
                let dx = i16::from_le_bytes([raw[5], raw[6]]);
                let dy = i16::from_le_bytes([raw[7], raw[8]]);
                Some(Self::MouseDelta { seq, dx, dy })
            }
            DGRAM_TAG_WHEEL => {
                let pixel = raw[1] != 0;
                let dx = i16::from_le_bytes([raw[5], raw[6]]);
                let dy = i16::from_le_bytes([raw[7], raw[8]]);
                Some(Self::Wheel { dx, dy, pixel })
            }
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KvmEdgeTarget {
    pub node_id: String,
    pub display_name: String,
    pub platform: String,
    pub edge: KvmEdgeSide,
    #[serde(default)]
    pub offset: i16,
    pub modifier_profile: KvmModifierProfile,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum KvmControlFrame {
    Heartbeat,
    ConfigureMaster {
        targets: Vec<KvmEdgeTarget>,
        cursor_locked: bool,
    },
    ForceReleaseMaster,
    ScreenEnter {
        target_node_id: String,
        entry_edge: KvmEdgeSide,
        norm_pos: u16,
        modifiers: u8,
    },
    ScreenLeave,
    EdgeReturn {
        return_edge: KvmEdgeSide,
        norm_pos: u16,
    },
    MouseButton {
        button: u8,
        down: bool,
        modifiers: u8,
    },
    KeyHid {
        hid_usage: u16,
        down: bool,
        modifiers: u8,
    },
    ReleaseAllKeys,
    LocalScreenInfo {
        width: u32,
        height: u32,
        accessibility_granted: bool,
    },
    EscapeTriggered,
    SyncTopology {
        sender_places_receiver_at: Option<KvmEdgeSide>,
        #[serde(default)]
        sender_offset: i16,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "envelope", content = "data", rename_all = "kebab-case")]
pub enum SidecarIpcFrame {
    Control(KvmControlFrame),
    Datagram {
        target_node_id: String,
        raw: [u8; 9],
    },
}

pub fn write_sidecar_frame<W: Write>(
    writer: &mut W,
    frame: &SidecarIpcFrame,
) -> std::io::Result<()> {
    let payload = serde_json::to_vec(frame)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    let len = u32::try_from(payload.len())
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "Frame too large"))?;
    writer.write_all(&len.to_le_bytes())?;
    writer.write_all(&payload)?;
    writer.flush()
}

pub fn read_sidecar_frame<R: Read>(reader: &mut R) -> std::io::Result<SidecarIpcFrame> {
    let mut len_buf = [0_u8; 4];
    reader.read_exact(&mut len_buf)?;
    let len = usize::try_from(u32::from_le_bytes(len_buf)).unwrap_or(0);
    if len == 0 || len > 256 * 1024 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "Invalid sidecar frame length",
        ));
    }
    let mut buf = vec![0_u8; len];
    reader.read_exact(&mut buf)?;
    serde_json::from_slice(&buf)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))
}

pub const fn opposite_edge(edge: KvmEdgeSide) -> KvmEdgeSide {
    match edge {
        KvmEdgeSide::Left => KvmEdgeSide::Right,
        KvmEdgeSide::Right => KvmEdgeSide::Left,
        KvmEdgeSide::Top => KvmEdgeSide::Bottom,
        KvmEdgeSide::Bottom => KvmEdgeSide::Top,
    }
}

#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_lossless
)]
pub fn shift_norm_pos_by_offset(norm_pos: u16, offset_permille: i16) -> u16 {
    let clamped_off = offset_permille.clamp(-500, 500);
    let delta = (i64::from(clamped_off) * 65535) / 1000;
    (i64::from(norm_pos) - delta).clamp(0, 65535) as u16
}

pub fn map_modifiers_for_profile(modifiers: u8, profile: KvmModifierProfile) -> u8 {
    match profile {
        KvmModifierProfile::Native => modifiers,
        KvmModifierProfile::MacIntuition => {
            let has_ctrl = (modifiers & MOD_LEFT_CTRL) != 0;
            let has_meta = (modifiers & MOD_LEFT_META) != 0;
            let mut out = modifiers & !(MOD_LEFT_CTRL | MOD_LEFT_META);
            if has_meta {
                out |= MOD_LEFT_CTRL;
            }
            if has_ctrl {
                out |= MOD_LEFT_META;
            }
            out
        }
    }
}

pub fn map_hid_for_profile(hid_usage: u16, profile: KvmModifierProfile) -> u16 {
    match profile {
        KvmModifierProfile::Native => hid_usage,
        KvmModifierProfile::MacIntuition => match hid_usage {
            0xE3 | 0xE7 => 0xE0, // Left/Right Meta (Cmd) -> Left Ctrl
            0xE0 => 0xE3,        // Left Ctrl -> Left Meta (Win)
            other => other,
        },
    }
}
