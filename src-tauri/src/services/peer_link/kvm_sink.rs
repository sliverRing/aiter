use std::sync::Arc;

use crate::contracts::PeerCapabilityScope;

use super::beam::capture_edge_clipboard;
use super::kvm_coordinator::{InputPeer, KvmOutboundSink};
use super::kvm_wire::{
    map_hid_for_profile, map_modifiers_for_profile, KvmControlFrame, PointerSample,
};
use super::{peer_rt, PeerLinkService};

impl KvmOutboundSink for PeerLinkService {
    fn input_peer(&self, node_id: &str) -> Option<Arc<InputPeer>> {
        self.live_peers
            .read()
            .ok()?
            .get(node_id)
            .map(|p| p.input_peer.clone())
    }

    fn on_master_datagram(&self, peer: &InputPeer, pointer: PointerSample) {
        if let Ok(live) = self.live_peers.read() {
            if let Some(p) = live.get(&peer.node_id) {
                if std::ptr::eq(p.input_peer.as_ref(), peer) && peer.allowed() {
                    p.input.motion(&p.conn, pointer);
                }
            }
        }
    }

    fn on_master_control(&self, peer: &InputPeer, frame: KvmControlFrame) {
        if let KvmControlFrame::CaptureRejected { .. } = frame {
            if let Ok(live) = self.live_peers.read() {
                if let Some(p) = live.get(&peer.node_id) {
                    if std::ptr::eq(p.input_peer.as_ref(), peer) {
                        p.input.control(&p.conn, frame);
                    }
                }
            }
            return;
        }
        let Some(rec) = self.trust_store.verified_record(&peer.node_id) else {
            return;
        };
        if rec.scope != PeerCapabilityScope::OwnDevice {
            return;
        }
        let mapped_frame = match frame {
            KvmControlFrame::KeyHid {
                hid_usage,
                down,
                modifiers,
            } => KvmControlFrame::KeyHid {
                hid_usage: map_hid_for_profile(hid_usage, rec.kvm_modifier_profile),
                down,
                modifiers: map_modifiers_for_profile(modifiers, rec.kvm_modifier_profile),
            },
            KvmControlFrame::MouseButton {
                button,
                down,
                modifiers,
                pointer,
            } => KvmControlFrame::MouseButton {
                button,
                down,
                pointer,
                modifiers: map_modifiers_for_profile(modifiers, rec.kvm_modifier_profile),
            },
            KvmControlFrame::ScreenEnter {
                target_node_id,
                pointer,
                modifiers,
            } => KvmControlFrame::ScreenEnter {
                target_node_id,
                pointer,
                modifiers: map_modifiers_for_profile(modifiers, rec.kvm_modifier_profile),
            },
            KvmControlFrame::Wheel {
                pointer,
                dx,
                dy,
                px,
                py,
                phase,
                momentum,
            } => {
                let (reverse, scale_pct) = self.kvm.scroll_settings();
                let sign = if reverse { -1.0_f64 } else { 1.0_f64 };
                let scale = (f64::from(scale_pct.clamp(25, 300)) / 100.0) * sign;
                #[allow(clippy::cast_possible_truncation)]
                let scale_i = |v: i32| -> i32 {
                    let scaled = (f64::from(v) * scale).round();
                    i32::try_from(scaled as i64).unwrap_or(if scaled < 0.0 {
                        i32::MIN
                    } else {
                        i32::MAX
                    })
                };
                #[allow(clippy::cast_possible_truncation)]
                let scale_f = |v: f32| -> f32 { (f64::from(v) * scale) as f32 };
                KvmControlFrame::Wheel {
                    pointer,
                    dx: scale_i(dx),
                    dy: scale_i(dy),
                    px: scale_f(px),
                    py: scale_f(py),
                    phase,
                    momentum,
                }
            }
            other => other,
        };

        if let Ok(live) = self.live_peers.read() {
            if let Some(p) = live.get(&peer.node_id) {
                if std::ptr::eq(p.input_peer.as_ref(), peer) && peer.allowed() {
                    p.input.control(&p.conn, mapped_frame);
                }
            }
        }
    }

    fn on_clipboard_departure(&self, peer: &InputPeer) {
        let Ok(live) = self.live_peers.read() else {
            return;
        };
        let Some(p) = live
            .get(&peer.node_id)
            .filter(|p| std::ptr::eq(p.input_peer.as_ref(), peer) && peer.allowed())
        else {
            return;
        };
        let clipboard = p.clipboard.clone();
        let grant = p.input_peer.clone();
        let conn = p.conn.clone();
        let kvm = Arc::clone(&self.kvm);
        drop(live);
        let revision = clipboard.departure();
        if let Ok(rt) = peer_rt() {
            rt.spawn(async move {
                let _ = clipboard
                    .send(&conn, &grant, revision, move |last_token| {
                        capture_edge_clipboard(last_token, kvm.clipboard_options())
                    })
                    .await;
            });
        }
    }

    fn on_screen_changed(&self) {
        self.broadcast_kvm_screen();
    }

    fn on_state_changed(&self) {
        // The input reader must drain the next movement even while a UI snapshot is being built.
        self.schedule_snapshot();
    }
}

pub(crate) fn resolve_machine_name() -> String {
    for var in ["COMPUTERNAME", "HOSTNAME"] {
        if let Ok(val) = std::env::var(var) {
            if !val.trim().is_empty() {
                return val.trim().to_string();
            }
        }
    }
    let mut cmd = std::process::Command::new("hostname");
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    if let Ok(out) = cmd.output() {
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !s.is_empty() {
            return s.trim_end_matches(".local").to_string();
        }
    }
    format!("Aiter-{}", std::env::consts::OS)
}
