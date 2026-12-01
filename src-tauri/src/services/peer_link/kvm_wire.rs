use std::io::{Read, Write};

use serde::{Deserialize, Serialize};

use super::kvm_pointer::{Point, Screen};
use crate::contracts::{KvmCorner, KvmEdgeSide, KvmModifierProfile};

pub const MOD_LEFT_CTRL: u8 = 1 << 0;
pub const MOD_LEFT_SHIFT: u8 = 1 << 1;
pub const MOD_LEFT_ALT: u8 = 1 << 2;
pub const MOD_LEFT_META: u8 = 1 << 3;
pub const MOD_CAPS_LOCK: u8 = 1 << 4;

pub const HELD_MODIFIERS: [(u8, u16); 4] = [
    (MOD_LEFT_CTRL, 0xe0),
    (MOD_LEFT_SHIFT, 0xe1),
    (MOD_LEFT_ALT, 0xe2),
    (MOD_LEFT_META, 0xe3),
];

pub struct PointerAction {
    pub at: Point,
    pub restore: Option<Point>,
}

pub const POINTER_PACKET_SIZE: usize = 21;
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PointerSample {
    pub capture: u64,
    pub seq: u32,
    pub point: Point,
}
impl PointerSample {
    pub const fn is_newer_than(self, last: Self) -> bool {
        self.capture == last.capture
            && self.seq != last.seq
            && self.seq.wrapping_sub(last.seq) < (1 << 31)
    }
    /// Reliable clicks and wheel events carry their own location. A motion datagram can overtake them.
    pub fn action_at(self, current: &mut Option<Self>) -> Option<PointerAction> {
        let last = (*current)?;
        if last.capture != self.capture {
            return None;
        }
        if self.is_newer_than(last) {
            *current = Some(self);
        }
        let restore = (last.is_newer_than(self) && self.point != last.point).then_some(last.point);
        Some(PointerAction {
            at: self.point,
            restore,
        })
    }
    pub fn encode(self) -> [u8; POINTER_PACKET_SIZE] {
        let mut raw = [0; POINTER_PACKET_SIZE];
        raw[0] = 3;
        raw[1..9].copy_from_slice(&self.capture.to_le_bytes());
        raw[9..13].copy_from_slice(&self.seq.to_le_bytes());
        raw[13..17].copy_from_slice(&self.point.x.to_le_bytes());
        raw[17..21].copy_from_slice(&self.point.y.to_le_bytes());
        raw
    }
    pub fn decode(raw: &[u8]) -> Option<Self> {
        if raw.len() != POINTER_PACKET_SIZE || raw[0] != 3 {
            return None;
        }
        Some(Self {
            capture: u64::from_le_bytes(raw[1..9].try_into().ok()?),
            seq: u32::from_le_bytes(raw[9..13].try_into().ok()?),
            point: Point::new(
                i32::from_le_bytes(raw[13..17].try_into().ok()?),
                i32::from_le_bytes(raw[17..21].try_into().ok()?),
            ),
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KvmEdgeTarget {
    pub node_id: String,
    pub display_name: String,
    pub platform: String,
    pub edge: KvmEdgeSide,
    pub screen: Screen,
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
        corners: Vec<KvmCorner>,
    },
    ForceReleaseMaster,
    CaptureRejected {
        capture: u64,
    },
    ScreenEnter {
        target_node_id: String,
        pointer: PointerSample,
        modifiers: u8,
    },
    ScreenLeave {
        /// Present only when the pointer crosses back from this capture.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        returned_capture: Option<u64>,
    },
    Pointer {
        pointer: PointerSample,
    },
    Wheel {
        pointer: PointerSample,
        dx: i16,
        dy: i16,
        pixel: bool,
    },
    MouseButton {
        button: u8,
        down: bool,
        modifiers: u8,
        pointer: PointerSample,
    },
    KeyHid {
        hid_usage: u16,
        down: bool,
        modifiers: u8,
    },
    ReleaseAllKeys,
    LocalScreenInfo {
        screen: Screen,
        accessibility_granted: bool,
    },
    EscapeTriggered,
    ScreenUnavailable,
    ScreenConfig {
        screen: Screen,
    },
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
        pointer: PointerSample,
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
            0xE3 => 0xE0, // Left Cmd / Ctrl
            0xE0 => 0xE3,
            0xE7 => 0xE4, // Right Cmd / Ctrl
            0xE4 => 0xE7,
            other => other,
        },
    }
}
