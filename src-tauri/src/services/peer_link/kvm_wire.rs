use serde::{Deserialize, Serialize};

use super::kvm_pointer::{Point, Screen};
use crate::contracts::{KvmCaptureIssue, KvmCorner, KvmEdgeSide, KvmModifierProfile};

mod codec;
mod outbox;
#[cfg(test)]
mod tests;

pub use codec::{
    decode_control_payload, decode_sidecar_payload, encode_control_payload, encode_sidecar_frame,
    read_sidecar_frame, write_sidecar_frame, write_sidecar_frame_buf,
};
pub use outbox::{FrameOutbox, Outgoing, CONTROL_QUEUE_CAPACITY};

/// macOS `kCGScrollPhaseChanged`.
pub const SCROLL_PHASE_CHANGED: u8 = 2;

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
        #[serde(default)]
        edge_dwell_ms: u16,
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
    /// Wire semantics are OS-neutral: `dy > 0` scrolls up (wheel away from the user) and
    /// `dx > 0` scrolls right.
    Wheel {
        pointer: PointerSample,
        /// Wheel distance in `WHEEL_DELTA` units: 120 is one notch.
        dx: i32,
        dy: i32,
        /// Precise pixel distance from a continuous device such as a trackpad, else 0.
        #[serde(default)]
        px: f32,
        #[serde(default)]
        py: f32,
        /// macOS `kCGScrollWheelEventScrollPhase` (0 when the device has no phases).
        #[serde(default)]
        phase: u8,
        /// macOS `kCGScrollWheelEventMomentumPhase` (0 when there is no inertia).
        #[serde(default)]
        momentum: u8,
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
        #[serde(default = "default_true")]
        listen_event_granted: bool,
        #[serde(default = "default_true")]
        post_event_granted: bool,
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
    /// Periodic proof of life from the receiving side of an active capture.
    Ack {
        capture: u64,
    },
    /// Helper to main process: capture or injection is degraded (`None` clears it).
    CaptureIssue {
        issue: Option<KvmCaptureIssue>,
    },
}

const fn default_true() -> bool {
    true
}

/// One frame on the pipe between the main process and the native helper. The helper has at most
/// one active capture, so motion carries no target id.
#[derive(Debug, Clone)]
pub enum SidecarIpcFrame {
    Control(KvmControlFrame),
    Datagram { pointer: PointerSample },
}

impl From<Outgoing<KvmControlFrame, PointerSample>> for SidecarIpcFrame {
    fn from(item: Outgoing<KvmControlFrame, PointerSample>) -> Self {
        match item {
            Outgoing::Control(frame) => Self::Control(frame),
            Outgoing::Pointer(pointer) => Self::Datagram { pointer },
        }
    }
}

pub type SidecarOutbox = FrameOutbox<KvmControlFrame, PointerSample>;

/// Queues a frame for the pipe writer without blocking. Motion only keeps its latest value and
/// consecutive wheel frames are summed. Returns `false` when the frame was dropped.
pub fn queue_sidecar_frame(outbox: &SidecarOutbox, frame: SidecarIpcFrame) -> bool {
    match frame {
        SidecarIpcFrame::Datagram { pointer } => outbox.set_pointer(pointer),
        SidecarIpcFrame::Control(frame @ KvmControlFrame::Wheel { .. }) => {
            outbox.push_control_merging(frame, merge_wheel)
        }
        SidecarIpcFrame::Control(frame) => outbox.push_control(frame),
    }
}

/// Folds `next` into `queued` when both are plain wheel steps of the same capture and phase.
pub fn merge_wheel(queued: &mut KvmControlFrame, next: &KvmControlFrame) -> bool {
    let (
        KvmControlFrame::Wheel {
            pointer,
            dx,
            dy,
            px,
            py,
            phase,
            momentum,
        },
        KvmControlFrame::Wheel {
            pointer: incoming,
            dx: delta_x,
            dy: delta_y,
            px: pixel_x,
            py: pixel_y,
            phase: next_phase,
            momentum: next_momentum,
        },
    ) = (queued, next)
    else {
        return false;
    };
    // Began / ended / momentum edges must stay separate events for the receiver.
    let steady = |p: u8, m: u8| matches!(p, 0 | SCROLL_PHASE_CHANGED) && matches!(m, 0 | 2);
    if pointer.capture != incoming.capture
        || *phase != *next_phase
        || *momentum != *next_momentum
        || !steady(*phase, *momentum)
    {
        return false;
    }
    if incoming.is_newer_than(*pointer) {
        *pointer = *incoming;
    }
    *dx = dx.saturating_add(*delta_x);
    *dy = dy.saturating_add(*delta_y);
    *px += *pixel_x;
    *py += *pixel_y;
    true
}

/// Adds `amount` to a fractional carry and returns the whole steps that are now due.
pub fn accumulate_steps(carry: &mut f64, amount: f64) -> i32 {
    if !amount.is_finite() {
        return 0;
    }
    *carry += amount;
    let whole = carry
        .trunc()
        .clamp(f64::from(i32::MIN), f64::from(i32::MAX));
    *carry -= whole;
    #[allow(clippy::cast_possible_truncation)]
    let steps = whole as i32;
    steps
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
