use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::net::SocketAddr;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use quinn::Connection;
use tokio::io::AsyncReadExt;
use tokio::sync::oneshot;

use crate::contracts::{
    KvmEdgeSide, PairingSessionView, PeerBeamItem, PeerCapabilityScope, PeerPairingDirection,
    PeerPairingPhase,
};
use crate::error::{AppError, ErrorCode};

use super::beam::capture_edge_clipboard_beam;
use super::discovery::decode_quick_connect_target;
use super::identity::format_short_node_id;
use super::kvm_coordinator::KvmOutboundSink;
use super::kvm_wire::{
    map_hid_for_profile, map_modifiers_for_profile, shift_norm_pos_by_offset, KvmControlFrame,
    KvmEdgeTarget,
};
use super::session_loops::{activate_trusted_session, send_kvm_datagram_fast};
use super::transport::{
    build_quic_client_config, dial_first_reachable, open_tagged_bi, open_tagged_uni,
    write_json_frame, STREAM_TAG_BEAM, STREAM_TAG_KVM_CTRL,
};
use super::{peer_rt, LivePeerEntry, PeerLinkService, ResolvedPairTarget, MAX_RECENT_BEAMS};

impl PeerLinkService {
    pub(crate) fn register_inbound_confirm(
        &self,
        peer_id: &str,
        peer_name: &str,
        peer_platform: &str,
        peer_addr: &str,
        sas: &str,
        requested_scope: PeerCapabilityScope,
    ) -> Option<(String, oneshot::Receiver<Option<super::PairApproval>>)> {
        let (tx, rx) = oneshot::channel();
        let id = uuid::Uuid::new_v4().to_string();
        let mut pending = self.inbound_decision_tx.lock().ok()?;
        if pending.as_ref().is_some_and(|r| !r.decision.is_closed()) {
            return None;
        }
        *pending = Some(super::PendingConfirmation {
            id: id.clone(),
            decision: tx,
        });
        self.pairing.set_active_view(Some(PairingSessionView {
            session_id: id.clone(),
            requested_scope: Some(requested_scope),
            peer_node_id: peer_id.to_string(),
            peer_short_id: format_short_node_id(peer_id),
            peer_name: peer_name.to_string(),
            peer_platform: peer_platform.to_string(),
            peer_addr: peer_addr.to_string(),
            direction: PeerPairingDirection::Incoming,
            phase: PeerPairingPhase::AwaitingConfirm,
            pin_code: None,
            sas_code: Some(sas.to_string()),
            expires_at_ms: Utc::now().timestamp_millis() + 60_000,
            error: None,
        }));
        drop(pending);
        self.notify_state_changed();
        Some((id, rx))
    }

    pub(crate) fn insert_live_connection(&self, peer_id: &str, conn: Connection) {
        if let Ok(mut map) = self.live_peers.write() {
            if let Some(old) = map.insert(
                peer_id.to_string(),
                LivePeerEntry {
                    conn,
                    rtt_ms: None,
                    screen_size: None,
                },
            ) {
                old.conn.close(0_u32.into(), b"replaced");
            }
        }
    }

    pub(crate) fn update_peer_screen_size(&self, peer_id: &str, width: u32, height: u32) {
        if width == 0 || height == 0 {
            return;
        }
        let mut changed = false;
        if let Ok(mut map) = self.live_peers.write() {
            if let Some(entry) = map.get_mut(peer_id) {
                let next = Some((width, height));
                if entry.screen_size != next {
                    entry.screen_size = next;
                    changed = true;
                }
            }
        }
        if changed {
            self.notify_state_changed();
        }
    }

    pub(crate) fn remove_live_connection_if_matches(&self, peer_id: &str, stable_id: usize) {
        if let Ok(mut map) = self.live_peers.write() {
            if map
                .get(peer_id)
                .is_some_and(|e| e.conn.stable_id() == stable_id)
            {
                map.remove(peer_id);
            }
        }
    }

    pub(crate) fn remember_paired_window(&self, peer_id: &str, pairing: super::PairAcceptance) {
        if let Some((window, scope)) = pairing {
            if let Ok(mut pending) = self.paired_windows.lock() {
                let now = std::time::Instant::now();
                pending.retain(|_, p| p.expires > now);
                pending.insert(
                    peer_id.to_owned(),
                    super::PairedWindow {
                        window,
                        scope,
                        expires: now + Duration::from_secs(60),
                    },
                );
            }
        }
    }

    pub(crate) fn update_live_rtt(&self, peer_id: &str, connection_id: usize, rtt_ms: u32) {
        let previous = {
            let Ok(mut map) = self.live_peers.write() else {
                return;
            };
            let Some(peer) = map.get_mut(peer_id) else {
                return;
            };
            if peer.conn.stable_id() != connection_id {
                return;
            }
            peer.rtt_ms.replace(rtt_ms)
        };
        if let Some(intent) = self
            .paired_windows
            .lock()
            .ok()
            .and_then(|mut m| m.remove(peer_id))
        {
            if intent.expires > std::time::Instant::now()
                && self.trust_store.verified_scope(peer_id) == Some(intent.scope)
            {
                self.sink.on_paired(&intent.window, intent.scope);
            }
        }
        if previous == Some(rtt_ms) {
            return;
        }
        if previous.is_none_or(|last| (last < 50) != (rtt_ms < 50)) {
            self.refresh_kvm_targets();
            self.notify_state_changed();
        } else {
            self.sink.on_latency(peer_id, rtt_ms);
        }
    }

    pub(crate) fn record_inbound_beam(
        &self,
        item: PeerBeamItem,
        held: Option<Vec<u8>>,
        is_auto_clipboard: bool,
    ) {
        if let Some(raw) = held {
            if let Ok(mut m) = self.held_beams.lock() {
                m.insert(item.id.clone(), raw);
            }
        }
        if !is_auto_clipboard {
            if let Ok(mut q) = self.recent_beams.lock() {
                q.push_front(item.clone());
                while q.len() > MAX_RECENT_BEAMS {
                    q.pop_back();
                }
            }
            self.sink.on_beam_received(item);
        }
        self.notify_state_changed();
    }

    pub(crate) fn refresh_kvm_targets(&self) {
        let targets = self.compute_eligible_kvm_targets();
        let should_run = self.enabled.load(Ordering::Relaxed) && self.has_live_own_device();
        let weak_sink = self.as_kvm_weak_sink();
        self.kvm.reconcile_auto(should_run, targets, &weak_sink);
    }

    pub(crate) fn has_live_own_device(&self) -> bool {
        let live_low_rtt: HashMap<String, bool> =
            self.live_peers.read().ok().map_or_else(HashMap::new, |m| {
                m.iter()
                    .map(|(k, v)| (k.clone(), v.rtt_ms.is_some_and(|ms| ms < 50)))
                    .collect()
            });
        self.trust_store.all_valid_records().into_iter().any(|rec| {
            rec.scope == PeerCapabilityScope::OwnDevice
                && live_low_rtt.get(&rec.node_id).copied().unwrap_or(false)
        })
    }

    pub(crate) fn compute_eligible_kvm_targets(&self) -> Vec<KvmEdgeTarget> {
        let rtts: HashMap<String, Option<u32>> =
            self.live_peers.read().ok().map_or_else(HashMap::new, |m| {
                m.iter().map(|(k, v)| (k.clone(), v.rtt_ms)).collect()
            });
        self.trust_store
            .all_valid_records()
            .into_iter()
            .filter_map(|rec| {
                if rec.scope != PeerCapabilityScope::OwnDevice {
                    return None;
                }
                let edge = rec.kvm_edge?;
                let rtt = rtts.get(&rec.node_id).copied().flatten()?;
                (rtt < 50).then_some(KvmEdgeTarget {
                    node_id: rec.node_id,
                    display_name: rec.display_name,
                    platform: rec.platform,
                    edge,
                    offset: rec.kvm_offset,
                    modifier_profile: rec.kvm_modifier_profile,
                })
            })
            .collect()
    }

    pub(crate) fn push_topology_to_peer(
        &self,
        peer_id: &str,
        my_edge_of_peer: Option<KvmEdgeSide>,
        my_offset: i16,
    ) {
        let Some(conn) = self
            .live_peers
            .read()
            .ok()
            .and_then(|m| m.get(peer_id).map(|e| e.conn.clone()))
        else {
            return;
        };
        let frame = KvmControlFrame::SyncTopology {
            sender_places_receiver_at: my_edge_of_peer,
            sender_offset: my_offset,
        };
        if let Ok(rt) = peer_rt() {
            rt.spawn(async move {
                if let Ok(mut send) = open_tagged_uni(&conn, STREAM_TAG_KVM_CTRL).await {
                    let _ = write_json_frame(&mut send, &frame).await;
                    let _ = send.finish();
                }
            });
        }
    }

    pub(crate) fn spawn_edge_clipboard_sync(self: &Arc<Self>, conn: Connection) {
        let svc = Arc::clone(self);
        if let Ok(rt) = peer_rt() {
            rt.spawn(async move {
                let Ok(Some(clip_pkt)) =
                    tokio::task::spawn_blocking(capture_edge_clipboard_beam).await
                else {
                    return;
                };
                let hash = hash_bytes(&clip_pkt.payload);
                if svc.last_edge_clip_hash.swap(hash, Ordering::Relaxed) == hash {
                    return;
                }
                if let Ok((mut send, mut recv)) = open_tagged_bi(&conn, STREAM_TAG_BEAM).await {
                    let _ = write_json_frame(&mut send, &clip_pkt).await;
                    let _ = send.finish();
                    let _ = tokio::time::timeout(Duration::from_secs(3), recv.read_u8()).await;
                }
            });
        }
    }

    pub(crate) async fn try_autoconnect_trusted_peers(self: &Arc<Self>) {
        for rec in self.trust_store.all_valid_records() {
            let already = self
                .live_peers
                .read()
                .is_ok_and(|m| m.contains_key(&rec.node_id));
            if already {
                continue;
            }
            let _ = self.ensure_peer_connected(&rec.node_id).await;
        }
    }

    pub(crate) async fn ensure_peer_connected(
        self: &Arc<Self>,
        node_id: &str,
    ) -> Result<Connection, AppError> {
        if let Some(conn) = self
            .live_peers
            .read()
            .ok()
            .and_then(|m| m.get(node_id).map(|e| e.conn.clone()))
        {
            if conn.close_reason().is_none() {
                return Ok(conn);
            }
        }
        let mut addrs = self.discovery.lookup_addrs(node_id);
        if let Some(rec) = self.trust_store.verified_record(node_id) {
            if let Some(last) = rec.last_addr.and_then(|s| s.parse::<SocketAddr>().ok()) {
                if !addrs.contains(&last) {
                    addrs.push(last);
                }
            }
        }
        let ep = self
            .endpoint
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .ok_or_else(|| AppError::new(ErrorCode::PeerLinkError, "Peer Link offline"))?;
        let cfg = build_quic_client_config(self.identity.signer()?, Some(node_id.to_string()))?;
        let conn = dial_first_reachable(&ep, cfg, &addrs).await?;
        let s = Arc::clone(self);
        let id_owned = node_id.to_string();
        let conn_clone = conn.clone();
        peer_rt()?.spawn(async move {
            activate_trusted_session(s, id_owned, conn_clone, None).await;
        });
        Ok(conn)
    }

    pub(crate) fn resolve_pair_target(&self, raw: &str) -> Result<ResolvedPairTarget, AppError> {
        let trimmed = raw.trim();
        let disc = self.discovery.lookup_addrs(trimmed);
        if !disc.is_empty() {
            return Ok((disc, None, Some(trimmed.to_ascii_lowercase())));
        }
        if let Some((addrs, pin)) = decode_quick_connect_target(trimmed) {
            return Ok((addrs, pin, None));
        }
        Err(AppError::new(
            ErrorCode::InvalidInput,
            "Enter a valid IP:Port, Quick-Connect code, or select a discovered peer",
        ))
    }
}

impl KvmOutboundSink for PeerLinkService {
    fn on_master_datagram(&self, target_node_id: &str, raw: [u8; 9]) {
        if self.trust_store.verified_scope(target_node_id) != Some(PeerCapabilityScope::OwnDevice) {
            return;
        }
        if let Ok(map) = self.live_peers.read() {
            if let Some(entry) = map.get(target_node_id) {
                if entry.rtt_ms.is_some_and(|ms| ms < 50) {
                    send_kvm_datagram_fast(&entry.conn, raw);
                }
            }
        }
    }

    fn on_master_control(&self, target_node_id: &str, frame: KvmControlFrame) {
        let Some(rec) = self.trust_store.verified_record(target_node_id) else {
            return;
        };
        if rec.scope != PeerCapabilityScope::OwnDevice {
            return;
        }
        let Some(conn) = self.live_peers.read().ok().and_then(|m| {
            let e = m.get(target_node_id)?;
            e.rtt_ms.is_some_and(|ms| ms < 50).then(|| e.conn.clone())
        }) else {
            return;
        };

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
            } => KvmControlFrame::MouseButton {
                button,
                down,
                modifiers: map_modifiers_for_profile(modifiers, rec.kvm_modifier_profile),
            },
            KvmControlFrame::ScreenEnter {
                target_node_id: ref tid,
                entry_edge,
                norm_pos,
                modifiers,
            } => KvmControlFrame::ScreenEnter {
                target_node_id: tid.clone(),
                entry_edge,
                norm_pos: shift_norm_pos_by_offset(norm_pos, rec.kvm_offset),
                modifiers: map_modifiers_for_profile(modifiers, rec.kvm_modifier_profile),
            },
            other => other,
        };

        let is_enter = matches!(mapped_frame, KvmControlFrame::ScreenEnter { .. });
        let ctrl_conn = conn.clone();
        if let Ok(rt) = peer_rt() {
            rt.spawn(async move {
                if let Ok(mut send) = open_tagged_uni(&ctrl_conn, STREAM_TAG_KVM_CTRL).await {
                    let _ = write_json_frame(&mut send, &mapped_frame).await;
                    let _ = send.finish();
                }
            });
        }

        if is_enter {
            if let Some(arc_self) = self.self_weak.read().ok().and_then(|w| w.upgrade()) {
                arc_self.spawn_edge_clipboard_sync(conn);
            }
        }
    }

    fn on_slave_edge_return(&self, master_node_id: &str, return_edge: KvmEdgeSide, norm_pos: u16) {
        let Some(conn) = self
            .live_peers
            .read()
            .ok()
            .and_then(|m| m.get(master_node_id).map(|e| e.conn.clone()))
        else {
            return;
        };
        let clip_conn = conn.clone();
        if let Ok(rt) = peer_rt() {
            rt.spawn(async move {
                if let Ok(mut send) = open_tagged_uni(&conn, STREAM_TAG_KVM_CTRL).await {
                    let _ = write_json_frame(
                        &mut send,
                        &KvmControlFrame::EdgeReturn {
                            return_edge,
                            norm_pos,
                        },
                    )
                    .await;
                    let _ = send.finish();
                }
            });
        }
        if let Some(arc_self) = self.self_weak.read().ok().and_then(|w| w.upgrade()) {
            arc_self.spawn_edge_clipboard_sync(clip_conn);
        }
    }

    fn resolve_target_offset(&self, peer_node_id: &str) -> i16 {
        self.trust_store
            .verified_record(peer_node_id)
            .map_or(0, |r| r.kvm_offset)
    }

    fn on_state_changed(&self) {
        self.notify_state_changed();
    }
}

pub(crate) fn hash_bytes(bytes: &[u8]) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    bytes.hash(&mut h);
    h.finish()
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
