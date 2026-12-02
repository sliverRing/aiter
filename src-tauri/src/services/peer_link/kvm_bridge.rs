use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use quinn::Connection;
use tokio::sync::oneshot;

use crate::contracts::{
    KvmEdgeSide, PairingSessionView, PeerBeamItem, PeerCapabilityScope, PeerKvmStatus,
    PeerPairingDirection, PeerPairingPhase,
};
use crate::error::{AppError, ErrorCode};

use super::beam::{capture_edge_clipboard, CaptureOptions, StoredBeam};
use super::clipboard_sync::ClipboardSync;
use super::discovery::decode_quick_connect_target;
use super::identity::format_short_node_id;
use super::kvm_coordinator::{InputPeer, KvmOutboundSink};
use super::kvm_wire::{
    map_hid_for_profile, map_modifiers_for_profile, KvmControlFrame, KvmEdgeTarget, PointerSample,
};
use super::link_health::{new_connection_wins, KvmHysteresis, CLOSE_DUPLICATE};
use super::session_loops::activate_trusted_session;
use super::{
    peer_rt, read_json_or_default, write_json_atomic, LivePeerEntry, PeerLinkPrefs,
    PeerLinkService, ResolvedPairTarget, MAX_RECENT_BEAMS,
};

impl PeerLinkService {
    pub fn set_protected_corner(
        &self,
        corner: crate::contracts::KvmCorner,
        enabled: bool,
    ) -> Result<PeerKvmStatus, AppError> {
        let guard = self
            .pending_restore
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "peer preferences lock"))?;
        let mut prefs: PeerLinkPrefs = read_json_or_default(&self.prefs_path)?;
        prefs.protected_corners.retain(|c| *c != corner);
        if enabled {
            prefs.protected_corners.push(corner);
        }
        write_json_atomic(&self.prefs_path, &prefs)?;
        self.kvm.set_corners(prefs.protected_corners);
        drop(guard);
        self.request_kvm_refresh();
        self.broadcast_kvm_screen();
        self.notify_state_changed();
        Ok(self.kvm.status())
    }

    pub(super) fn change_input_grant(&self, id: &str, allowed: bool) {
        let Ok(mut live) = self.live_peers.write() else {
            return;
        };
        let Some(p) = live.get_mut(id) else {
            return;
        };
        p.input_peer.revoke();
        let old = std::mem::replace(
            &mut p.input_peer,
            Arc::new(InputPeer::new(id, p.conn.stable_id(), allowed)),
        );
        p.clipboard = Arc::default();
        p.pointer_screen = None;
        if !allowed {
            p.input.control(&p.conn, KvmControlFrame::ScreenUnavailable);
        }
        drop(live);
        self.kvm.peer_disconnected(&old);
        if allowed {
            self.send_kvm_screen(id);
        }
    }

    pub fn check_accessibility(
        self: &Arc<Self>,
        prompt: bool,
        open_settings: bool,
    ) -> Result<PeerKvmStatus, AppError> {
        let previous = self.kvm.status().accessibility_granted;
        let granted = self.kvm.refresh_probe(prompt && !open_settings)?;
        #[cfg(target_os = "macos")]
        if open_settings && !granted {
            let status = std::process::Command::new("/usr/bin/open")
                .arg(
                    "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
                )
                .status()
                .map_err(|e| AppError::new(ErrorCode::KvmAccessCheckFailed, e.to_string()))?;
            if !status.success() {
                return Err(AppError::new(
                    ErrorCode::KvmAccessCheckFailed,
                    "Cannot open Accessibility settings",
                ));
            }
        }
        if granted != previous {
            if granted {
                self.request_kvm_refresh();
            } else {
                self.kvm.stop_all(&self.as_kvm_weak_sink());
            }
            self.notify_state_changed();
        }
        Ok(self.kvm.status())
    }

    pub fn toggle_kvm_cursor_lock(&self) -> PeerKvmStatus {
        let st = self.kvm.toggle_cursor_lock();
        self.notify_state_changed();
        st
    }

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

    /// Registers a session connection. Returns `false` (and closes `conn` with the duplicate
    /// code) when an existing live connection wins the deterministic arbitration (LINK-03).
    pub(crate) fn insert_live_connection(
        &self,
        peer_id: &str,
        conn: Connection,
        outbound: bool,
    ) -> bool {
        let local_id = self
            .identity
            .display_node_id()
            .unwrap_or_default()
            .to_owned();
        let Ok(mut map) = self.live_peers.write() else {
            return false;
        };
        if let Some(existing) = map.get(peer_id) {
            if existing.conn.stable_id() == conn.stable_id() {
                return true;
            }
            let keep_new = new_connection_wins(
                &local_id,
                peer_id,
                existing.outbound,
                existing.conn.close_reason().is_none(),
                outbound,
            );
            if !keep_new {
                drop(map);
                conn.close(CLOSE_DUPLICATE.into(), b"duplicate");
                return false;
            }
        }
        let granted =
            self.trust_store.verified_scope(peer_id) == Some(PeerCapabilityScope::OwnDevice);
        let next = LivePeerEntry {
            input_peer: Arc::new(InputPeer::new(peer_id, conn.stable_id(), granted)),
            input: super::kvm_channel::KvmChannel::new(conn.clone()),
            clipboard: Arc::default(),
            pointer_screen: None,
            conn,
            rtt_ms: None,
            outbound,
            kvm_gate: KvmHysteresis::default(),
            screen_size: None,
        };
        if let Some(old) = map.insert(peer_id.into(), next) {
            old.input_peer.revoke();
            drop(map);
            self.kvm.peer_disconnected(&old.input_peer);
            old.conn.close(CLOSE_DUPLICATE.into(), b"duplicate");
        }
        true
    }

    pub(crate) fn update_peer_screen_size(
        &self,
        peer_id: &str,
        connection_id: usize,
        width: u32,
        height: u32,
    ) {
        if width == 0 || height == 0 {
            return;
        }
        let mut changed = false;
        if let Ok(mut map) = self.live_peers.write() {
            if let Some(entry) = map.get_mut(peer_id) {
                if entry.conn.stable_id() != connection_id || entry.pointer_screen.is_some() {
                    return;
                }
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

    pub(crate) fn remove_live_connection_if_matches(
        &self,
        peer_id: &str,
        stable_id: usize,
    ) -> bool {
        if let Ok(mut map) = self.live_peers.write() {
            if map
                .get(peer_id)
                .is_some_and(|e| e.conn.stable_id() == stable_id)
            {
                if let Some(old) = map.remove(peer_id) {
                    old.input_peer.revoke();
                    drop(map);
                    self.kvm.peer_disconnected(&old.input_peer);
                    return true;
                }
            }
        }
        false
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

    /// Feeds one smoothed RTT sample (`0` = <1ms). KVM eligibility uses hysteresis and is never
    /// withdrawn while a KVM session with this peer is active (LINK-01 / KVM-01).
    pub(crate) fn update_live_rtt(&self, peer_id: &str, connection_id: usize, rtt_ms: u32) {
        let kvm_active = self.kvm.is_active_with(peer_id);
        let (previous, flipped) = {
            let Ok(mut map) = self.live_peers.write() else {
                return;
            };
            let Some(peer) = map.get_mut(peer_id) else {
                return;
            };
            if peer.conn.stable_id() != connection_id {
                return;
            }
            let flipped = peer.kvm_gate.observe(rtt_ms, kvm_active);
            (peer.rtt_ms.replace(rtt_ms), flipped)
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
        if flipped || previous.is_none() {
            self.request_kvm_refresh();
            self.schedule_snapshot();
        } else if previous != Some(rtt_ms) {
            self.sink.on_latency(peer_id, rtt_ms);
        }
    }

    pub(crate) fn record_inbound_beam(
        &self,
        item: &PeerBeamItem,
        held: Option<StoredBeam>,
        full_text: Option<StoredBeam>,
    ) {
        if let Some(raw) = held {
            if let Ok(mut m) = self.held_beams.lock() {
                m.insert(item.id.clone(), raw);
            }
        }
        if let Some(full) = full_text {
            if let Ok(mut m) = self.full_texts.lock() {
                m.insert(item.id.clone(), full);
            }
        }
        let mut evicted_ids = Vec::new();
        if let Ok(mut q) = self.recent_beams.lock() {
            q.push_front(item.clone());
            while q.len() > MAX_RECENT_BEAMS {
                if let Some(evicted) = q.pop_back() {
                    evicted_ids.push(evicted.id);
                }
            }
        }
        if !evicted_ids.is_empty() {
            let mut to_clean = Vec::new();
            if let Ok(mut m) = self.held_beams.lock() {
                for id in &evicted_ids {
                    if let Some(s) = m.remove(id) {
                        to_clean.push(s);
                    }
                }
            }
            if let Ok(mut m) = self.full_texts.lock() {
                for id in &evicted_ids {
                    if let Some(s) = m.remove(id) {
                        to_clean.push(s);
                    }
                }
            }
            for s in to_clean {
                s.cleanup();
            }
        }
    }

    /// Blocking reconcile (probe/spawn/stop). Only the dedicated refresh thread calls this;
    /// everything else uses `request_kvm_refresh`.
    pub(crate) fn refresh_kvm_targets(&self) {
        let targets = self.compute_eligible_kvm_targets();
        // Keep the daemon alive while any own device is connected; RTT degradation only
        // empties the target list (LINK-01: never kill the sidecar on a latency spike).
        let should_run = self.enabled.load(Ordering::Relaxed) && self.has_live_own_device();
        let weak_sink = self.as_kvm_weak_sink();
        self.kvm.reconcile_auto(should_run, targets, &weak_sink);
    }

    /// Whether any trusted own device currently has a live session (regardless of RTT).
    pub(crate) fn has_live_own_device(&self) -> bool {
        let live: Vec<String> = self
            .live_peers
            .read()
            .ok()
            .map_or_else(Vec::new, |m| m.keys().cloned().collect());
        !live.is_empty()
            && self.trust_store.all_valid_records().into_iter().any(|rec| {
                rec.scope == PeerCapabilityScope::OwnDevice && live.contains(&rec.node_id)
            })
    }

    /// RTT gate after hysteresis; an active KVM session always stays eligible.
    #[cfg(test)]
    pub(crate) fn kvm_eligible(&self, peer_id: &str) -> bool {
        let gate = self
            .live_peers
            .read()
            .ok()
            .and_then(|m| m.get(peer_id).map(|p| p.kvm_gate.eligible()));
        match gate {
            Some(true) => true,
            Some(false) => self.kvm.is_active_with(peer_id),
            None => false,
        }
    }

    pub(crate) fn compute_eligible_kvm_targets(&self) -> Vec<KvmEdgeTarget> {
        let records = self.trust_store.all_valid_records();
        let Ok(live) = self.live_peers.read() else {
            return Vec::new();
        };
        records
            .into_iter()
            .filter_map(|rec| {
                let peer = live.get(&rec.node_id)?;
                if rec.scope != PeerCapabilityScope::OwnDevice || !peer.kvm_gate.eligible() {
                    return None;
                }
                Some(KvmEdgeTarget {
                    edge: rec.kvm_edge?,
                    screen: peer.pointer_screen.clone()?,
                    node_id: rec.node_id,
                    display_name: rec.display_name,
                    platform: rec.platform,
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
        self.send_peer_control(
            peer_id,
            KvmControlFrame::SyncTopology {
                sender_places_receiver_at: my_edge_of_peer,
                sender_offset: my_offset,
            },
        );
    }
    fn send_peer_control(&self, peer_id: &str, frame: KvmControlFrame) {
        if self.trust_store.verified_scope(peer_id) != Some(PeerCapabilityScope::OwnDevice) {
            return;
        }
        if let Ok(live) = self.live_peers.read() {
            if let Some(peer) = live.get(peer_id) {
                peer.input.control(&peer.conn, frame);
            }
        }
    }
    pub(crate) fn send_kvm_screen(&self, peer_id: &str) {
        let screen = self.kvm.local_screen();
        if screen.valid() {
            self.send_peer_control(peer_id, KvmControlFrame::ScreenConfig { screen });
        }
    }
    pub(crate) fn broadcast_kvm_screen(&self) {
        let peers = self
            .live_peers
            .read()
            .map_or_else(|_| Vec::new(), |m| m.keys().cloned().collect::<Vec<_>>());
        for id in peers {
            self.send_kvm_screen(&id);
        }
    }
    pub(crate) fn receive_kvm_screen(
        &self,
        id: &str,
        connection_id: usize,
        screen: super::kvm_pointer::Screen,
    ) {
        if !screen.valid() {
            return;
        }
        let Ok(mut live) = self.live_peers.write() else {
            return;
        };
        let Some(peer) = live.get_mut(id) else {
            return;
        };
        if peer.conn.stable_id() != connection_id
            || !peer.input_peer.allowed()
            || peer.pointer_screen.as_ref() == Some(&screen)
        {
            return;
        }
        peer.screen_size = Some((screen.width.unsigned_abs(), screen.height.unsigned_abs()));
        let initial = peer.pointer_screen.replace(screen).is_none();
        drop(live);
        if initial {
            self.send_kvm_screen(id);
        }
        self.request_kvm_refresh();
        self.notify_state_changed();
    }
    pub(crate) fn accepts_input_from(&self, input: &InputPeer) -> bool {
        let kvm_active = self.kvm.is_active_with(&input.node_id);
        self.live_peers.read().is_ok_and(|live| {
            live.get(&input.node_id).is_some_and(|p| {
                std::ptr::eq(p.input_peer.as_ref(), input)
                    && input.allowed()
                    && (p.kvm_gate.eligible() || kvm_active)
                    && p.pointer_screen.is_some()
            })
        })
    }
    pub(crate) fn remote_input_unavailable(&self, input: &Arc<InputPeer>) {
        if let Ok(mut live) = self.live_peers.write() {
            if let Some(p) = live.get_mut(&input.node_id) {
                if !Arc::ptr_eq(&p.input_peer, input) {
                    return;
                }
                p.pointer_screen = None;
            }
        }
        self.kvm.peer_disconnected(input);
        self.request_kvm_refresh();
        self.notify_state_changed();
    }
    pub(super) fn clipboard_session(
        &self,
        id: &str,
        connection: usize,
    ) -> Option<(Arc<InputPeer>, Arc<ClipboardSync>)> {
        let live = self.live_peers.read().ok()?;
        let p = live.get(id)?;
        (p.input_peer.connection == connection && p.input_peer.allowed())
            .then(|| (p.input_peer.clone(), p.clipboard.clone()))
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
        let addrs = self.collect_dial_addrs(node_id);
        let conn = self.dial_peer_addrs(node_id, &addrs).await?;
        if !self.insert_live_connection(node_id, conn.clone(), true) {
            if let Some(winner) = self
                .live_peers
                .read()
                .ok()
                .and_then(|m| m.get(node_id).map(|e| e.conn.clone()))
                .filter(|c| c.close_reason().is_none())
            {
                return Ok(winner);
            }
            return Err(AppError::new(
                ErrorCode::PeerLinkError,
                "Peer connection lost during arbitration",
            ));
        }
        self.mark_peer_connected(node_id);
        let s = Arc::clone(self);
        let id_owned = node_id.to_string();
        let conn_clone = conn.clone();
        peer_rt()?.spawn(async move {
            activate_trusted_session(s, id_owned, conn_clone, None, true).await;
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
        drop(live);
        let revision = clipboard.departure();
        if let Ok(rt) = peer_rt() {
            rt.spawn(async move {
                let _ = clipboard
                    .send(&conn, &grant, revision, move |last_token| {
                        capture_edge_clipboard(last_token, CaptureOptions::default())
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
