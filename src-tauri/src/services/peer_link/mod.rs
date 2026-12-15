pub mod beam;
mod clipboard_sync;
pub mod discovery;
pub mod identity;
pub mod kvm_bridge;
mod kvm_channel;
pub mod kvm_coordinator;
pub mod kvm_pointer;
mod kvm_sink;
pub mod kvm_wire;
mod link_health;
mod link_runtime;
mod net_watch;
pub mod pairing;
mod prefs;
pub mod session_loops;
pub mod transport;
pub mod trust_store;

use std::collections::{HashMap, VecDeque};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock, Weak};
use std::time::Duration;

use chrono::Utc;
use quinn::{Connection, Endpoint};
use tokio::sync::{oneshot, watch};

use crate::contracts::{
    PairingSessionView, PeerBeamItem, PeerCapabilityScope, PeerGrantUpdateRequest,
    PeerLinkStatusSnapshot, PeerPairingDirection, PeerPairingPhase,
};
use crate::error::{AppError, ErrorCode};
use crate::services::config_io::{read_json_or_default, write_json_atomic};
use crate::services::history::HistoryService;
use crate::services::platform::secret_store::SecretStore;

use self::beam::{BeamRuntime, StoredBeam};
use self::discovery::{
    encode_quick_connect_uri, enumerate_local_ipv4s, run_discovery_loop, DiscoveryTable,
};
use self::identity::{format_short_node_id, LocalIdentity, PeerAdmissionGate};
use self::kvm_coordinator::{KvmCoordinator, KvmOutboundSink};
use self::kvm_sink::resolve_machine_name;
use self::pairing::{
    finish_spake2_and_sas, format_pin_display, normalize_pin_digits, sign_pairing_proof,
    start_spake2_symmetric, verify_pairing_proof, PairDecisionWire, PairFinishWire, PairHelloWire,
    PairReplyWire, PairingManager, DIRECT_KNOCK_PIN,
};
use self::prefs::{peer_rt, PeerLinkPrefs, PREFS_FILE};

use self::session_loops::{activate_trusted_session, spawn_inbound_connection_router};
use self::transport::{
    bind_quic_endpoint, build_quic_client_config, build_quic_server_config, canonical_remote,
    dial_first_reachable, extract_peer_node_id, open_tagged_bi, read_json_frame, write_json_frame,
    STREAM_TAG_PAIRING,
};
use self::trust_store::TrustedPeerStore;

pub(crate) const MAX_RECENT_BEAMS: usize = 24;
pub(crate) type ResolvedPairTarget = (Vec<SocketAddr>, Option<String>, Option<String>);

pub(crate) type PairAcceptance = Option<(String, PeerCapabilityScope)>;
pub(crate) struct PairApproval {
    window: String,
    scope: PeerCapabilityScope,
    receipt: oneshot::Sender<Result<(), AppError>>,
}
pub(crate) struct PendingConfirmation {
    id: String,
    decision: oneshot::Sender<Option<PairApproval>>,
}

pub trait PeerLinkEventSink: Send + Sync {
    fn on_snapshot(&self, snapshot: PeerLinkStatusSnapshot);
    fn on_beam_received(&self, item: PeerBeamItem);
    fn on_latency(&self, node_id: &str, rtt_ms: u32);
    fn on_paired(&self, window: &str, scope: PeerCapabilityScope);
    /// Throttled Beam transfer progress (`peer-beam-progress`).
    fn on_beam_progress(&self, _progress: &crate::contracts::PeerBeamProgress) {}
}

struct AdmissionBridge {
    trust_store: Arc<TrustedPeerStore>,
    pairing: Arc<PairingManager>,
}

impl std::fmt::Debug for AdmissionBridge {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AdmissionBridge").finish_non_exhaustive()
    }
}

impl PeerAdmissionGate for AdmissionBridge {
    fn is_peer_admitted(&self, node_id: &str) -> bool {
        self.trust_store.verified_scope(node_id).is_some()
            || self.pairing.is_pairing_gate_open()
            || self.pairing.can_accept_direct_knock()
    }
}

struct PairedWindow {
    window: String,
    scope: PeerCapabilityScope,
    expires: std::time::Instant,
}

pub(crate) struct LivePeerEntry {
    pub(crate) conn: Connection,
    /// Smoothed RTT (`Connection::rtt()`, sampled every second) in whole ms; `0` means <1ms.
    pub(crate) rtt_ms: Option<u32>,
    /// Whether this node dialed the connection (used for duplicate arbitration).
    pub(crate) outbound: bool,
    /// RTT hysteresis gate for KVM eligibility.
    pub(crate) kvm_gate: link_health::KvmHysteresis,
    pub(crate) screen_size: Option<(u32, u32)>,
    pub(crate) pointer_screen: Option<kvm_pointer::Screen>,
    pub(crate) input: kvm_channel::KvmChannel,
    pub(crate) input_peer: Arc<kvm_coordinator::InputPeer>,
    clipboard: Arc<clipboard_sync::ClipboardSync>,
}

pub struct PeerLinkService {
    firewall_setup_failed: bool,
    prefs_path: PathBuf,
    secret_store: Arc<dyn SecretStore>,
    identity: Arc<LocalIdentity>,
    pending_restore: Mutex<bool>,
    pub(crate) display_name: String,
    pub(crate) platform: String,
    pub(crate) trust_store: Arc<TrustedPeerStore>,
    pub(crate) discovery: Arc<DiscoveryTable>,
    pub(crate) pairing: Arc<PairingManager>,
    pub(crate) kvm: Arc<KvmCoordinator>,
    pub(crate) history: HistoryService,
    pub(crate) sink: Arc<dyn PeerLinkEventSink>,
    self_weak: RwLock<Weak<Self>>,
    kvm_status_updates: OnceLock<tokio::sync::mpsc::Sender<()>>,
    /// Coalescing queue for the dedicated KVM reconcile thread (keeps spawn/probe/stop off tokio).
    kvm_refresh_tx: OnceLock<std::sync::mpsc::SyncSender<()>>,
    /// Per trusted peer dial backoff / in-flight bookkeeping.
    pub(crate) dial_states: Mutex<HashMap<String, link_health::DialState>>,
    /// Wakes the auto-reconnect loop immediately (wake, network change, manual connect).
    pub(crate) reconnect_now: tokio::sync::Notify,
    net_watch_stop: Mutex<Option<Arc<AtomicBool>>>,
    enabled: AtomicBool,
    quic_port: AtomicU16,
    pub(crate) endpoint: Mutex<Option<Endpoint>>,
    stop_tx: Mutex<Option<watch::Sender<bool>>>,
    pub(crate) live_peers: RwLock<HashMap<String, LivePeerEntry>>,
    paired_windows: Mutex<HashMap<String, PairedWindow>>,
    pub(crate) inbound_decision_tx: Mutex<Option<PendingConfirmation>>,
    pub(crate) recent_beams: Mutex<VecDeque<PeerBeamItem>>,
    pub(crate) held_beams: Mutex<HashMap<String, StoredBeam>>,
    pub(crate) full_texts: Mutex<HashMap<String, StoredBeam>>,
    pub(crate) beam_runtime: Arc<BeamRuntime>,
}

impl PeerLinkService {
    pub fn new(
        data_dir: &std::path::Path,
        secret_store: Arc<dyn SecretStore>,
        history: HistoryService,
        sink: Arc<dyn PeerLinkEventSink>,
    ) -> Arc<Self> {
        let prefs_path = data_dir.join(PREFS_FILE);
        let prefs: PeerLinkPrefs = read_json_or_default(&prefs_path).unwrap_or_default();
        let identity = Arc::new(LocalIdentity::new(prefs.node_id));
        let trust_store = Arc::new(TrustedPeerStore::new(data_dir, Arc::clone(&identity)));
        let discovery = Arc::new(DiscoveryTable::default());
        let pairing = Arc::new(PairingManager::new());
        let kvm = Arc::new(KvmCoordinator::new());
        kvm.set_corners(prefs.protected_corners.clone());
        kvm.apply_preferences(&crate::contracts::KvmPreferencesUpdate {
            edge_dwell_ms: Some(prefs.edge_dwell_ms),
            high_latency_mode: Some(prefs.high_latency_mode),
            auto_clipboard_sync: Some(prefs.auto_clipboard_sync),
            clipboard_include_image: Some(prefs.clipboard_include_image),
            scroll_reverse: Some(prefs.scroll_reverse),
            scroll_scale_percent: Some(prefs.scroll_scale_percent),
        });
        let _ = kvm.refresh_probe(false);

        let svc = Arc::new(Self {
            firewall_setup_failed: cfg!(windows)
                && std::env::current_exe()
                    .is_ok_and(|exe| exe.with_file_name("peer-link-firewall.failed").is_file()),
            prefs_path,
            secret_store,
            identity,
            pending_restore: Mutex::new(prefs.enabled),
            display_name: resolve_machine_name(),
            platform: std::env::consts::OS.to_string(),
            trust_store,
            discovery,
            pairing,
            kvm,
            history,
            sink,
            self_weak: RwLock::new(Weak::new()),
            kvm_status_updates: OnceLock::new(),
            kvm_refresh_tx: OnceLock::new(),
            dial_states: Mutex::new(HashMap::new()),
            reconnect_now: tokio::sync::Notify::new(),
            net_watch_stop: Mutex::new(None),
            enabled: AtomicBool::new(false),
            quic_port: AtomicU16::new(0),
            endpoint: Mutex::new(None),
            stop_tx: Mutex::new(None),
            live_peers: RwLock::new(HashMap::new()),
            paired_windows: Mutex::default(),
            inbound_decision_tx: Mutex::new(None),
            recent_beams: Mutex::new(VecDeque::new()),
            held_beams: Mutex::new(HashMap::new()),
            full_texts: Mutex::new(HashMap::new()),
            beam_runtime: Arc::new(BeamRuntime::default()),
        });
        if let Ok(mut w) = svc.self_weak.write() {
            *w = Arc::downgrade(&svc);
        }
        if prefs.enabled {
            let boot_svc = Arc::clone(&svc);
            if let Ok(rt) = peer_rt() {
                rt.spawn_blocking(move || {
                    let _ = boot_svc.change_enabled(None);
                });
            }
        }
        svc
    }

    pub(crate) fn as_kvm_weak_sink(&self) -> Weak<dyn KvmOutboundSink> {
        self.self_weak
            .read()
            .ok()
            .and_then(|w| w.upgrade())
            .map_or_else(
                || Weak::<Self>::new() as Weak<dyn KvmOutboundSink>,
                |arc| Arc::downgrade(&arc) as Weak<dyn KvmOutboundSink>,
            )
    }

    pub fn snapshot(&self) -> PeerLinkStatusSnapshot {
        let enabled = self.enabled.load(Ordering::Relaxed);
        let port = self.quic_port.load(Ordering::Relaxed);
        let local_ips: Vec<String> = enumerate_local_ipv4s()
            .into_iter()
            .map(|i| i.ip.to_string())
            .collect();
        let pin = self.pairing.current_pin();
        let quick_connect_code = (enabled && port > 0 && !local_ips.is_empty())
            .then(|| encode_quick_connect_uri(&local_ips, port, pin.as_deref()));

        let mut live_rtt = HashMap::new();
        let mut live_facts = HashMap::new();
        let mut peer_screens = HashMap::new();
        if let Ok(map) = self.live_peers.read() {
            for (k, v) in map.iter() {
                live_rtt.insert(k.clone(), v.rtt_ms);
                live_facts.insert(
                    k.clone(),
                    link_health::LiveLinkFacts {
                        has_rtt: v.rtt_ms.is_some(),
                        kvm_eligible: v.kvm_gate.eligible(),
                    },
                );
                if let Some(sz) = v.screen_size {
                    peer_screens.insert(
                        k.clone(),
                        trust_store::PeerScreen {
                            size: sz,
                            available: v.input_peer.allowed() && v.pointer_screen.is_some(),
                        },
                    );
                }
            }
        }
        let connection_states = self.connection_states(&live_facts);
        let recent_beams = self
            .recent_beams
            .lock()
            .ok()
            .map_or_else(Vec::new, |q| q.iter().cloned().collect());

        let node_id = self.identity.display_node_id().unwrap_or_default();
        PeerLinkStatusSnapshot {
            firewall_setup_failed: self.firewall_setup_failed,
            enabled,
            node_id: node_id.to_owned(),
            short_id: format_short_node_id(node_id),
            display_name: self.display_name.clone(),
            platform: self.platform.clone(),
            quic_port: port,
            local_ips,
            quick_connect_code,
            discovered_peers: if enabled {
                self.discovery.list_fresh()
            } else {
                Vec::new()
            },
            trusted_peers: self.trust_store.list_views(
                &live_rtt,
                &connection_states,
                &peer_screens,
            ),
            active_pairing: self.pairing.active_view(),
            recent_beams,
            kvm: self.kvm.status(),
        }
    }

    pub(crate) fn notify_state_changed(&self) {
        self.sink.on_snapshot(self.snapshot());
    }

    pub async fn set_enabled(
        self: &Arc<Self>,
        enable: bool,
    ) -> Result<PeerLinkStatusSnapshot, AppError> {
        let svc = Arc::clone(self);
        tokio::task::spawn_blocking(move || svc.change_enabled(Some(enable)))
            .await
            .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?
    }

    // None restores the saved preference unless a window has already issued an explicit request.
    fn change_enabled(
        self: &Arc<Self>,
        request: Option<bool>,
    ) -> Result<PeerLinkStatusSnapshot, AppError> {
        let mut pending = self.pending_restore.lock().map_err(|_| {
            AppError::new(
                ErrorCode::InternalError,
                "Peer Link transition lock poisoned",
            )
        })?;
        let restore = std::mem::take(&mut *pending);
        match request {
            None if !restore => return Ok(self.snapshot()),
            Some(false) => {
                self.stop_runtime();
                self.save_prefs(false)?;
            }
            _ if self.enabled.load(Ordering::SeqCst) => return Ok(self.snapshot()),
            _ => self.start_runtime()?,
        }
        drop(pending);
        let snapshot = self.snapshot();
        self.sink.on_snapshot(snapshot.clone());
        Ok(snapshot)
    }

    fn build_prefs_snapshot(&self, enabled: bool) -> PeerLinkPrefs {
        let status = self.kvm.status();
        PeerLinkPrefs {
            enabled,
            protected_corners: status.protected_corners,
            node_id: self.identity.display_node_id().map(str::to_owned),
            edge_dwell_ms: status.edge_dwell_ms,
            high_latency_mode: status.high_latency_mode,
            auto_clipboard_sync: status.auto_clipboard_sync,
            clipboard_include_image: status.clipboard_include_image,
            scroll_reverse: status.scroll_reverse,
            scroll_scale_percent: status.scroll_scale_percent,
        }
    }

    fn save_prefs(&self, enabled: bool) -> Result<(), AppError> {
        write_json_atomic(&self.prefs_path, &self.build_prefs_snapshot(enabled))
    }

    fn start_runtime(self: &Arc<Self>) -> Result<(), AppError> {
        let identity = self
            .identity
            .load_for_listener(self.secret_store.as_ref())?;
        let rt = peer_rt()?;
        let _enter = rt.enter();
        let gate = Arc::new(AdmissionBridge {
            trust_store: Arc::clone(&self.trust_store),
            pairing: Arc::clone(&self.pairing),
        });
        let server_cfg = build_quic_server_config(identity, gate)?;
        let (endpoint, port) = bind_quic_endpoint(&server_cfg)?;
        let (tx, rx) = watch::channel(false);
        self.save_prefs(true)?;

        if let Ok(mut ep_guard) = self.endpoint.lock() {
            *ep_guard = Some(endpoint.clone());
        }
        if let Ok(mut st_guard) = self.stop_tx.lock() {
            *st_guard = Some(tx);
        }
        self.quic_port.store(port, Ordering::SeqCst);
        self.enabled.store(true, Ordering::SeqCst);

        let disc_id = identity.clone();
        let disc_name = self.display_name.clone();
        let disc_plat = self.platform.clone();
        let disc_table = Arc::clone(&self.discovery);
        let disc_rx = rx.clone();
        rt.spawn(async move {
            run_discovery_loop(disc_id, disc_name, disc_plat, port, disc_table, disc_rx).await;
        });

        let accept_svc = Arc::clone(self);
        let accept_ep = endpoint;
        let mut accept_rx = rx.clone();
        rt.spawn(async move {
            loop {
                tokio::select! {
                    changed = accept_rx.changed() => {
                        if changed.is_err() || *accept_rx.borrow() { break; }
                    }
                    incoming = accept_ep.accept() => {
                        let Some(inc) = incoming else { break; };
                        let s = Arc::clone(&accept_svc);
                        tokio::spawn(async move {
                            if let Ok(conn) = inc.await {
                                spawn_inbound_connection_router(s, conn);
                            }
                        });
                    }
                }
            }
        });

        self.spawn_reconnect_loop(rt, rx);
        self.start_net_watch();

        Ok(())
    }

    pub async fn open_pairing_pin(self: &Arc<Self>) -> Result<PairingSessionView, AppError> {
        if !self.enabled.load(Ordering::Relaxed) {
            self.set_enabled(true).await?;
        }
        let view = self.pairing.open_inbound_pin_window()?;
        self.notify_state_changed();
        Ok(view)
    }

    #[allow(clippy::too_many_lines)]
    pub async fn connect_and_pair(
        self: &Arc<Self>,
        target: String,
        pin_input: String,
        desired_scope: PeerCapabilityScope,
        window: String,
    ) -> Result<PeerLinkStatusSnapshot, AppError> {
        if !self.enabled.load(Ordering::Relaxed) {
            self.set_enabled(true).await?;
        }
        let (addrs, uri_pin, expected_node) = self.resolve_pair_target(&target)?;
        let effective_pin = if pin_input.trim().is_empty() {
            uri_pin.unwrap_or_default()
        } else {
            pin_input
        };
        let is_direct_knock = effective_pin.trim().is_empty();
        let six_pin = if is_direct_knock {
            DIRECT_KNOCK_PIN.to_string()
        } else {
            normalize_pin_digits(&effective_pin)?
        };

        let ep = self
            .endpoint
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .ok_or_else(|| AppError::new(ErrorCode::PeerLinkError, "Peer Link endpoint offline"))?;
        let identity = self.identity.signer()?;
        let client_cfg = build_quic_client_config(identity, expected_node)?;
        let conn = dial_first_reachable(&ep, client_cfg, &addrs).await?;
        let peer_id = extract_peer_node_id(&conn)
            .ok_or_else(|| AppError::new(ErrorCode::PeerAuthFailed, "Missing peer NodeId"))?
            .to_ascii_lowercase();

        let proposed_edge = (desired_scope == PeerCapabilityScope::OwnDevice)
            .then(|| self.trust_store.pick_first_free_edge(&peer_id));
        let (mut send, mut recv) = open_tagged_bi(&conn, STREAM_TAG_PAIRING).await?;
        let (spake_state, spake_msg_b64) = start_spake2_symmetric(&six_pin);
        write_json_frame(
            &mut send,
            &PairHelloWire {
                requested_scope: Some(desired_scope),
                node_id: identity.node_id.clone(),
                display_name: self.display_name.clone(),
                platform: self.platform.clone(),
                spake_msg_b64,
                proposed_edge,
            },
        )
        .await?;

        let reply: PairReplyWire = read_json_frame(&mut recv).await?;
        if !reply.accepted_hello {
            return Err(AppError::new(
                ErrorCode::PeerRateLimited,
                reply
                    .error
                    .unwrap_or_else(|| "Pairing rejected".to_string()),
            ));
        }
        let (transcript, sas) = finish_spake2_and_sas(
            spake_state,
            &reply.spake_msg_b64,
            &identity.node_id,
            &peer_id,
        )?;
        if !verify_pairing_proof(&peer_id, &transcript, "responder", &reply.proof_sig_b64) {
            conn.close(10_u32.into(), b"bad-pin");
            return Err(AppError::new(
                ErrorCode::PeerAuthFailed,
                "Incorrect 6-digit pairing code",
            ));
        }

        let session_id = uuid::Uuid::new_v4().to_string();
        self.pairing.set_active_view(Some(PairingSessionView {
            session_id: session_id.clone(),
            requested_scope: Some(desired_scope),
            peer_node_id: peer_id.clone(),
            peer_short_id: format_short_node_id(&peer_id),
            peer_name: reply.display_name.clone(),
            peer_platform: reply.platform.clone(),
            peer_addr: canonical_remote(&conn).to_string(),
            direction: PeerPairingDirection::Outgoing,
            phase: PeerPairingPhase::AwaitingConfirm,
            pin_code: (!is_direct_knock).then(|| format_pin_display(&six_pin)),
            sas_code: Some(sas.clone()),
            expires_at_ms: Utc::now().timestamp_millis() + 60_000,
            error: None,
        }));
        self.notify_state_changed();

        write_json_frame(
            &mut send,
            &PairFinishWire {
                proof_sig_b64: sign_pairing_proof(identity, &transcript, "initiator"),
            },
        )
        .await?;
        let _ = send.finish();

        let decision = tokio::time::timeout(
            Duration::from_secs(62),
            read_json_frame::<PairDecisionWire>(&mut recv),
        )
        .await
        .map_err(|_| AppError::new(ErrorCode::PeerAuthFailed, "Confirmation timed out"));
        self.pairing.finish_session(&session_id);
        let decision = decision??;

        if !decision.approved {
            self.notify_state_changed();
            return Err(AppError::new(
                if decision.failed {
                    ErrorCode::PeerPairingIncomplete
                } else {
                    ErrorCode::PeerAuthFailed
                },
                "Peer could not confirm pairing",
            ));
        }

        let final_scope = decision
            .granted_scope
            .unwrap_or(PeerCapabilityScope::DropOnly)
            .min(desired_scope);
        let initial_edge = (final_scope == PeerCapabilityScope::OwnDevice)
            .then_some(proposed_edge)
            .flatten();
        self.trust_store.upsert_signed_grant(
            &peer_id,
            &reply.display_name,
            &reply.platform,
            final_scope,
            Some(canonical_remote(&conn).to_string()),
            initial_edge,
        )?;
        let _ = self.history.record_peer_audit(
            &peer_id,
            &reply.display_name,
            "peer_paired_outbound",
            &format!("SAS {sas}"),
            Some(&canonical_remote(&conn).to_string()),
        );
        let sess_svc = Arc::clone(self);
        peer_rt()?.spawn(async move {
            activate_trusted_session(sess_svc, peer_id, conn, Some((window, final_scope)), true)
                .await;
        });
        Ok(self.snapshot())
    }

    pub async fn respond_inbound_pairing(
        &self,
        session_id: &str,
        approve: bool,
        scope: PeerCapabilityScope,
        window: String,
    ) -> Result<PeerLinkStatusSnapshot, AppError> {
        let request = {
            let mut pending = self.inbound_decision_tx.lock().map_err(|_| {
                AppError::new(ErrorCode::PeerPairingIncomplete, "Cannot read confirmation")
            })?;
            let current = self.pairing.active_view().is_some_and(|v| {
                v.session_id == session_id && v.expires_at_ms > Utc::now().timestamp_millis()
            });
            if current {
                pending.take_if(|r| r.id == session_id)
            } else {
                None
            }
        };
        if approve {
            let request = request.ok_or_else(|| {
                AppError::new(ErrorCode::PeerPairingIncomplete, "Confirmation expired")
            })?;
            let (receipt, result) = oneshot::channel();
            request
                .decision
                .send(Some(PairApproval {
                    window,
                    scope,
                    receipt,
                }))
                .map_err(|_| {
                    AppError::new(ErrorCode::PeerPairingIncomplete, "Connection closed")
                })?;
            result.await.map_err(|_| {
                AppError::new(ErrorCode::PeerPairingIncomplete, "Pairing interrupted")
            })??;
        } else {
            if let Some(request) = request {
                let _ = request.decision.send(None);
            }
            self.pairing.finish_session(session_id);
            self.notify_state_changed();
        }
        Ok(self.snapshot())
    }

    pub fn update_grant(
        &self,
        req: &PeerGrantUpdateRequest,
    ) -> Result<PeerLinkStatusSnapshot, AppError> {
        let previous = self.trust_store.verified_scope(&req.node_id);
        let updated = self.trust_store.update_grant(req)?;
        if previous != Some(updated.scope) {
            self.change_input_grant(
                &updated.node_id,
                updated.scope == PeerCapabilityScope::OwnDevice,
            );
        }
        if let Ok(mut pending) = self.paired_windows.lock() {
            pending.remove(&updated.node_id);
        }
        let _ = self.history.record_peer_audit(
            &updated.node_id,
            &updated.display_name,
            "grant_updated",
            &format!("{:?}", updated.scope),
            updated.last_addr.as_deref(),
        );
        for rec in self.trust_store.all_valid_records() {
            if rec.scope == PeerCapabilityScope::OwnDevice {
                self.push_topology_to_peer(&rec.node_id, rec.kvm_edge, rec.kvm_offset);
            }
        }
        self.request_kvm_refresh();
        self.notify_state_changed();
        Ok(self.snapshot())
    }

    pub fn revoke_peer(&self, node_id: &str) -> Result<PeerLinkStatusSnapshot, AppError> {
        let norm = node_id.trim().to_ascii_lowercase();
        let _ = self.trust_store.revoke(&norm)?;
        if let Ok(mut live) = self.live_peers.write() {
            if let Some(peer) = live.remove(&norm) {
                peer.input_peer.revoke();
                drop(live);
                self.kvm.peer_disconnected(&peer.input_peer);
                peer.conn.close(20u32.into(), b"grant-revoked");
            }
        }
        let _ = self
            .history
            .record_peer_audit(&norm, "", "peer_revoked", "Revoked by user", None);
        if let Ok(mut pending) = self.paired_windows.lock() {
            pending.remove(node_id);
        }
        self.request_kvm_refresh();
        self.notify_state_changed();
        Ok(self.snapshot())
    }

    fn cancel_pairings(&self) {
        if let Ok(mut decision) = self.inbound_decision_tx.lock() {
            decision.take();
        }
        if let Ok(mut pending) = self.paired_windows.lock() {
            pending.clear();
        }
        self.pairing.clear_session();
    }

    pub fn panic_disconnect(&self) -> PeerLinkStatusSnapshot {
        // Cut live transport grants and streams first so no further remote input can cross.
        if let Ok(mut map) = self.live_peers.write() {
            for (_, entry) in map.drain() {
                entry.input_peer.revoke();
                entry.conn.close(99_u32.into(), b"panic");
            }
        }
        self.cancel_pairings();
        self.kvm.stop_all(&self.as_kvm_weak_sink());
        let _ = self.history.record_peer_audit(
            "all",
            "All Peers",
            "panic_disconnect",
            "User triggered emergency disconnect",
            None,
        );
        self.notify_state_changed();
        self.snapshot()
    }

    pub fn shutdown_runtime(&self) {
        if let Ok(mut pending) = self.pending_restore.lock() {
            *pending = false;
            self.stop_runtime();
        }
    }

    fn stop_runtime(&self) {
        if self.enabled.load(Ordering::SeqCst) {
            if let Ok(identity) = self.identity.signer() {
                discovery::send_bye_beacon(
                    identity,
                    &self.display_name,
                    &self.platform,
                    self.quic_port.load(Ordering::SeqCst),
                );
            }
        }
        self.stop_net_watch();
        if let Ok(mut dials) = self.dial_states.lock() {
            dials.clear();
        }
        self.enabled.store(false, Ordering::SeqCst);
        self.quic_port.store(0, Ordering::SeqCst);
        self.kvm.stop_all(&self.as_kvm_weak_sink());
        if let Ok(mut st) = self.stop_tx.lock() {
            if let Some(tx) = st.take() {
                let _ = tx.send(true);
            }
        }
        if let Ok(mut map) = self.live_peers.write() {
            for (_, entry) in map.drain() {
                entry.input_peer.revoke();
                entry.conn.close(0_u32.into(), b"shutdown");
            }
        }
        if let Ok(mut ep) = self.endpoint.lock() {
            if let Some(e) = ep.take() {
                e.close(0_u32.into(), b"shutdown");
            }
        }
        self.discovery.clear();
        self.cancel_pairings();
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod kvm_pointer_tests;
