//! Connection lifecycle runtime: state derivation, non-blocking KVM/snapshot coalescing,
//! per-peer staggered reconnect with exponential backoff, wake/network-change hooks, and
//! explicit trusted-peer dial.

use std::collections::{BTreeSet, HashMap};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use quinn::Connection;
use tokio::sync::watch;
use tokio::time::MissedTickBehavior;

use crate::contracts::{PeerConnectionState, PeerLinkStatusSnapshot};
use crate::error::{AppError, ErrorCode};

use super::link_health::{
    derive_connection_state, is_preferred_dialer, LiveLinkFacts, CLOSE_STALE,
};
use super::net_watch::{self, NetEvent};
use super::session_loops::{activate_trusted_session, probe_ping_once};
use super::transport::{build_quic_client_config, canonical_remote, dial_first_reachable};
use super::{peer_rt, PeerLinkService};

const STALE_PROBE_TIMEOUT: Duration = Duration::from_millis(700);

impl PeerLinkService {
    pub(crate) fn upgrade_self(&self) -> Option<Arc<Self>> {
        self.self_weak.read().ok().and_then(|w| w.upgrade())
    }

    pub(crate) fn connection_states(
        &self,
        live_facts: &HashMap<String, LiveLinkFacts>,
    ) -> HashMap<String, PeerConnectionState> {
        let now = Instant::now();
        let dials = self.dial_states.lock().ok();
        let mut ids: BTreeSet<String> = live_facts.keys().cloned().collect();
        if let Some(ref map) = dials {
            ids.extend(map.keys().cloned());
        }
        ids.into_iter()
            .map(|id| {
                let live = live_facts.get(&id).copied();
                let dial = dials.as_ref().and_then(|m| m.get(&id));
                (id, derive_connection_state(live, dial, now))
            })
            .collect()
    }

    pub(crate) fn is_peer_live(&self, node_id: &str) -> bool {
        self.live_peers.read().is_ok_and(|m| {
            m.get(node_id)
                .is_some_and(|e| e.conn.close_reason().is_none())
        })
    }

    pub(crate) fn collect_dial_addrs(&self, node_id: &str) -> Vec<SocketAddr> {
        let mut addrs = self.discovery.lookup_addrs(node_id);
        for known in self.trust_store.known_addrs(node_id) {
            if !addrs.contains(&known) {
                addrs.push(known);
            }
        }
        addrs
    }

    fn is_passive_dialer(&self, peer_id: &str) -> bool {
        self.identity
            .display_node_id()
            .is_some_and(|local| !is_preferred_dialer(local, peer_id))
    }

    pub(crate) fn reset_backoff_for(&self, peer_id: &str) {
        if let Ok(mut dials) = self.dial_states.lock() {
            if let Some(state) = dials.get_mut(peer_id) {
                state.reset();
            }
        }
    }

    pub(crate) fn mark_peer_connected(&self, peer_id: &str) {
        if let Ok(mut dials) = self.dial_states.lock() {
            dials.entry(peer_id.to_owned()).or_default().on_success();
        }
    }

    pub(crate) fn mark_peer_lost(&self, peer_id: &str) {
        let passive = self.is_passive_dialer(peer_id);
        let now = Instant::now();
        if let Ok(mut dials) = self.dial_states.lock() {
            dials
                .entry(peer_id.to_owned())
                .or_default()
                .on_lost(now, passive);
        }
        self.reconnect_now.notify_one();
    }

    pub(crate) fn mark_peer_duplicate_closed(&self, peer_id: &str) {
        let now = Instant::now();
        if let Ok(mut dials) = self.dial_states.lock() {
            dials
                .entry(peer_id.to_owned())
                .or_default()
                .defer_passive(now);
        }
    }

    /// Coalesces snapshot builds/emissions on a blocking worker so async tasks never stall.
    pub(crate) fn schedule_snapshot(&self) {
        let Ok(rt) = peer_rt() else { return };
        let sender = self.kvm_status_updates.get_or_init(|| {
            let (tx, mut rx) = tokio::sync::mpsc::channel(1);
            let service = self
                .self_weak
                .read()
                .as_deref()
                .cloned()
                .unwrap_or_default();
            rt.spawn(async move {
                while rx.recv().await.is_some() {
                    let Some(svc) = service.upgrade() else {
                        break;
                    };
                    let _ = tokio::task::spawn_blocking(move || svc.notify_state_changed()).await;
                }
            });
            tx
        });
        let _ = sender.try_send(());
    }

    /// Coalesces KVM daemon reconcile onto a dedicated std thread off the tokio pool.
    pub(crate) fn request_kvm_refresh(&self) {
        let tx = self.kvm_refresh_tx.get_or_init(|| {
            let (tx, rx) = std::sync::mpsc::sync_channel::<()>(1);
            let service = self
                .self_weak
                .read()
                .as_deref()
                .cloned()
                .unwrap_or_default();
            let _ = std::thread::Builder::new()
                .name("aiter-kvm-refresh".into())
                .spawn(move || {
                    while rx.recv().is_ok() {
                        let Some(svc) = service.upgrade() else {
                            break;
                        };
                        svc.refresh_kvm_targets();
                    }
                });
            tx
        });
        let _ = tx.try_send(());
    }

    pub(crate) fn start_net_watch(&self) {
        self.stop_net_watch();
        let stop = Arc::new(AtomicBool::new(false));
        if let Ok(mut slot) = self.net_watch_stop.lock() {
            *slot = Some(Arc::clone(&stop));
        }
        let service = self
            .self_weak
            .read()
            .as_deref()
            .cloned()
            .unwrap_or_default();
        net_watch::spawn_net_watch(stop, move |event| {
            let Some(svc) = service.upgrade() else {
                return;
            };
            svc.handle_net_event(event);
        });
    }

    pub(crate) fn stop_net_watch(&self) {
        if let Ok(mut slot) = self.net_watch_stop.lock() {
            if let Some(flag) = slot.take() {
                flag.store(true, Ordering::SeqCst);
            }
        }
    }

    pub(crate) fn handle_net_event(&self, event: NetEvent) {
        self.discovery.beacon_now.notify_one();
        if let Ok(mut dials) = self.dial_states.lock() {
            for state in dials.values_mut() {
                state.reset();
            }
        }
        self.reconnect_now.notify_one();
        if matches!(event, NetEvent::NetworkChanged | NetEvent::Wake) {
            self.schedule_snapshot();
        }
        let live_conns: Vec<(String, Connection)> =
            self.live_peers.read().ok().map_or_else(Vec::new, |m| {
                m.iter()
                    .map(|(id, entry)| (id.clone(), entry.conn.clone()))
                    .collect()
            });
        if live_conns.is_empty() {
            return;
        }
        if let Ok(rt) = peer_rt() {
            let svc = self.upgrade_self();
            for (peer_id, conn) in live_conns {
                let svc_clone = svc.clone();
                rt.spawn(async move {
                    if !probe_ping_once(&conn, STALE_PROBE_TIMEOUT).await
                        && conn.close_reason().is_none()
                    {
                        conn.close(CLOSE_STALE.into(), b"stale");
                        if let Some(s) = svc_clone {
                            if s.remove_live_connection_if_matches(&peer_id, conn.stable_id()) {
                                s.mark_peer_lost(&peer_id);
                            }
                            s.schedule_snapshot();
                        }
                    }
                });
            }
        }
    }

    pub(crate) fn spawn_reconnect_loop(
        self: &Arc<Self>,
        rt: &tokio::runtime::Runtime,
        mut stop_rx: watch::Receiver<bool>,
    ) {
        let svc = Arc::clone(self);
        rt.spawn(async move {
            let mut fresh_rx = svc.discovery.subscribe_fresh();
            let mut fresh_open = true;
            let mut tick = tokio::time::interval(Duration::from_secs(1));
            tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
            loop {
                tokio::select! {
                    changed = stop_rx.changed() => {
                        if changed.is_err() || *stop_rx.borrow() {
                            break;
                        }
                    }
                    maybe_id = fresh_rx.recv(), if fresh_open => {
                        if let Some(id) = maybe_id {
                            svc.reset_backoff_for(&id);
                            while let Ok(more) = fresh_rx.try_recv() {
                                svc.reset_backoff_for(&more);
                            }
                            svc.spawn_ready_dials();
                        } else {
                            fresh_open = false;
                        }
                    }
                    () = svc.reconnect_now.notified() => {
                        svc.spawn_ready_dials();
                    }
                    _ = tick.tick() => {
                        svc.spawn_ready_dials();
                    }
                }
            }
        });
    }

    pub(crate) fn spawn_ready_dials(self: &Arc<Self>) {
        if !self.enabled.load(Ordering::Relaxed) {
            return;
        }
        let now = Instant::now();
        let mut scheduled_any = false;
        for rec in self.trust_store.all_valid_records() {
            if self.is_peer_live(&rec.node_id) {
                continue;
            }
            let addrs = self.collect_dial_addrs(&rec.node_id);
            if addrs.is_empty() {
                continue;
            }
            let should_dial = {
                let Ok(mut dials) = self.dial_states.lock() else {
                    continue;
                };
                let state = dials.entry(rec.node_id.clone()).or_default();
                if state.ready(now) {
                    state.in_flight = true;
                    true
                } else {
                    false
                }
            };
            if !should_dial {
                continue;
            }
            scheduled_any = true;
            let svc = Arc::clone(self);
            let peer_id = rec.node_id;
            tokio::spawn(async move {
                svc.run_background_dial(peer_id, addrs).await;
            });
        }
        if scheduled_any {
            self.schedule_snapshot();
        }
    }

    async fn run_background_dial(self: &Arc<Self>, peer_id: String, addrs: Vec<SocketAddr>) {
        if !self.enabled.load(Ordering::Relaxed)
            || self.is_peer_live(&peer_id)
            || self.trust_store.verified_scope(&peer_id).is_none()
        {
            if let Ok(mut dials) = self.dial_states.lock() {
                if let Some(d) = dials.get_mut(&peer_id) {
                    d.in_flight = false;
                }
            }
            return;
        }
        if let Ok(conn) = self.dial_peer_addrs(&peer_id, &addrs).await {
            self.mark_peer_connected(&peer_id);
            let remote = canonical_remote(&conn).to_string();
            let store = Arc::clone(&self.trust_store);
            let id_for_addr = peer_id.clone();
            let _ = tokio::task::spawn_blocking(move || {
                store.update_last_addr(&id_for_addr, &remote);
            })
            .await;
            let svc = Arc::clone(self);
            tokio::spawn(async move {
                activate_trusted_session(svc, peer_id, conn, None, true).await;
            });
        } else {
            let passive = self.is_passive_dialer(&peer_id);
            if let Ok(mut dials) = self.dial_states.lock() {
                dials
                    .entry(peer_id)
                    .or_default()
                    .on_failure(Instant::now(), passive);
            }
            self.schedule_snapshot();
        }
    }

    pub(crate) async fn dial_peer_addrs(
        &self,
        peer_id: &str,
        addrs: &[SocketAddr],
    ) -> Result<Connection, AppError> {
        let ep = self
            .endpoint
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .ok_or_else(|| {
                AppError::with_param(
                    ErrorCode::PeerLinkError,
                    "Peer Link endpoint offline",
                    "reason",
                    "peerOffline",
                )
            })?;
        let identity = self.identity.signer()?;
        let cfg = build_quic_client_config(identity, Some(peer_id.to_owned()))?;
        dial_first_reachable(&ep, cfg, addrs).await
    }

    /// Resets dial backoff for a trusted peer and immediately attempts a direct QUIC connection.
    pub async fn connect_trusted_peer(
        &self,
        node_id: &str,
    ) -> Result<PeerLinkStatusSnapshot, AppError> {
        let target_id = node_id.trim().to_ascii_lowercase();
        if target_id.is_empty() || self.trust_store.verified_scope(&target_id).is_none() {
            return Err(AppError::with_param(
                ErrorCode::PeerLinkError,
                "Target peer is not trusted",
                "reason",
                "peerOffline",
            ));
        }
        if !self.enabled.load(Ordering::Relaxed) {
            return Err(AppError::with_param(
                ErrorCode::PeerLinkError,
                "Peer Link is offline",
                "reason",
                "peerOffline",
            ));
        }
        if self.is_peer_live(&target_id) {
            return Ok(self.snapshot());
        }
        let addrs = self.collect_dial_addrs(&target_id);
        if addrs.is_empty() {
            return Err(AppError::with_param(
                ErrorCode::PeerLinkError,
                "No reachable address for trusted peer",
                "reason",
                "peerOffline",
            ));
        }
        if let Ok(mut dials) = self.dial_states.lock() {
            let entry = dials.entry(target_id.clone()).or_default();
            entry.reset();
            entry.in_flight = true;
        }
        self.schedule_snapshot();

        match self.dial_peer_addrs(&target_id, &addrs).await {
            Ok(conn) => {
                self.mark_peer_connected(&target_id);
                let remote = canonical_remote(&conn).to_string();
                let store = Arc::clone(&self.trust_store);
                let id_for_addr = target_id.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    store.update_last_addr(&id_for_addr, &remote);
                })
                .await;
                if let Some(svc) = self.upgrade_self() {
                    if svc.insert_live_connection(&target_id, conn.clone(), true) {
                        let peer_id = target_id.clone();
                        peer_rt()?.spawn(async move {
                            activate_trusted_session(svc, peer_id, conn, None, true).await;
                        });
                    }
                }
                self.schedule_snapshot();
                Ok(self.snapshot())
            }
            Err(err) => {
                let passive = self.is_passive_dialer(&target_id);
                if let Ok(mut dials) = self.dial_states.lock() {
                    dials
                        .entry(target_id)
                        .or_default()
                        .on_failure(Instant::now(), passive);
                }
                self.schedule_snapshot();
                Err(AppError::with_param(
                    ErrorCode::PeerLinkError,
                    err.message,
                    "reason",
                    "peerOffline",
                ))
            }
        }
    }
}
