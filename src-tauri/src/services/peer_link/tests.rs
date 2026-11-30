use std::fs;
use std::net::{IpAddr, Ipv4Addr};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

use crate::contracts::{
    KvmEdgeSide, KvmModifierProfile, PeerBeamItem, PeerCapabilityScope, PeerLinkStatusSnapshot,
};
use crate::error::{AppError, ErrorCode};
use crate::services::history::HistoryService;
use crate::services::platform::secret_store::{InMemorySecretStore, SecretStore};

use super::discovery::{decode_quick_connect_target, encode_quick_connect_uri};
use super::identity::{extract_node_id_from_cert, LocalIdentity, NodeIdentity};
use super::kvm_wire::{
    map_hid_for_profile, map_modifiers_for_profile, read_sidecar_frame, write_sidecar_frame,
    KvmControlFrame, KvmDatagram, SidecarIpcFrame, MOD_LEFT_CTRL, MOD_LEFT_META, MOD_LEFT_SHIFT,
};
use super::pairing::{
    finish_spake2_and_sas, sign_pairing_proof, start_spake2_symmetric, verify_pairing_proof,
    PairingManager,
};
use super::trust_store::TrustedPeerStore;
use super::{PeerLinkEventSink, PeerLinkPrefs, PeerLinkService, PREFS_FILE};

#[derive(Default)]
struct MemSecretStore {
    secrets: InMemorySecretStore,
    denied: AtomicBool,
    reads: AtomicUsize,
    writes: AtomicUsize,
}

impl SecretStore for MemSecretStore {
    fn set_secret(&self, id: &str, val: &str) -> Result<(), AppError> {
        self.writes.fetch_add(1, Ordering::SeqCst);
        self.secrets.set_secret(id, val)
    }

    fn get_secret(&self, id: &str) -> Result<Option<String>, AppError> {
        self.reads.fetch_add(1, Ordering::SeqCst);
        if self.denied.load(Ordering::SeqCst) {
            return Err(AppError::new(ErrorCode::SecretStoreError, "Access denied"));
        }
        self.secrets.get_secret(id)
    }

    fn delete_secret(&self, id: &str) -> Result<(), AppError> {
        self.secrets.delete_secret(id)
    }
}

struct SilentSink;

impl PeerLinkEventSink for SilentSink {
    fn on_latency(&self, _: &str, _: u32) {}
    fn on_paired(&self, _: &str, _: PeerCapabilityScope) {}
    fn on_snapshot(&self, _: PeerLinkStatusSnapshot) {}
    fn on_beam_received(&self, _: PeerBeamItem) {}
}

#[tokio::test]
async fn disabled_startup_and_status_do_not_access_the_keychain(
) -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempfile::tempdir()?;
    let store = Arc::new(MemSecretStore::default());
    store.denied.store(true, Ordering::SeqCst);
    let history = HistoryService::new(dir.path().to_owned())?;
    let svc = PeerLinkService::new(dir.path(), store.clone(), history, Arc::new(SilentSink));
    assert_eq!(svc.snapshot().node_id, "");
    assert!(!svc.set_enabled(false).await?.enabled);
    svc.shutdown_runtime();
    assert_eq!(store.reads.load(Ordering::SeqCst), 0);
    assert_eq!(store.writes.load(Ordering::SeqCst), 0);
    assert!(matches!(svc.set_enabled(true).await, Err(e) if e.code == ErrorCode::SecretStoreError));
    assert!(
        matches!(svc.open_pairing_pin().await, Err(e) if e.code == ErrorCode::SecretStoreError)
    );
    assert!(!svc.snapshot().enabled);
    assert_eq!(store.reads.load(Ordering::SeqCst), 2);
    assert_eq!(store.writes.load(Ordering::SeqCst), 0);
    let prefs: PeerLinkPrefs = super::read_json_or_default(&dir.path().join(PREFS_FILE))?;
    assert!(!prefs.enabled);
    Ok(())
}

#[test]
fn denied_identity_read_preserves_original_key_for_retry() -> Result<(), AppError> {
    let store = MemSecretStore::default();
    let original = NodeIdentity::load_or_create(&store)?;
    let local = LocalIdentity::new(None);
    store.denied.store(true, Ordering::SeqCst);
    assert!(
        matches!(local.load_for_listener(&store), Err(e) if e.code == ErrorCode::SecretStoreError)
    );
    assert_eq!(store.writes.load(Ordering::SeqCst), 1);
    store.denied.store(false, Ordering::SeqCst);
    assert_eq!(local.load_for_listener(&store)?.node_id, original.node_id);
    assert_eq!(local.load_for_listener(&store)?.node_id, original.node_id);
    assert_eq!(store.reads.load(Ordering::SeqCst), 3);
    assert_eq!(store.writes.load(Ordering::SeqCst), 1);
    Ok(())
}

#[test]
fn offline_peer_list_and_revocation_use_no_secrets() -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempfile::tempdir()?;
    let local = Arc::new(LocalIdentity::new(None));
    let secrets = Arc::new(MemSecretStore::default());
    let public_id = local.load_for_listener(secrets.as_ref())?.node_id.clone();
    let peer_id = NodeIdentity::from_seed([8; 32])?.node_id;
    TrustedPeerStore::new(dir.path(), local).upsert_signed_grant(
        &peer_id,
        "Laptop",
        "macos",
        PeerCapabilityScope::OwnDevice,
        None,
        None,
    )?;
    super::write_json_atomic(
        &dir.path().join(PREFS_FILE),
        &PeerLinkPrefs {
            enabled: false,
            node_id: Some(public_id.clone()),
        },
    )?;
    secrets.denied.store(true, Ordering::SeqCst);
    let history = HistoryService::new(dir.path().to_owned())?;
    let svc = PeerLinkService::new(dir.path(), secrets.clone(), history, Arc::new(SilentSink));
    let snapshot = svc.snapshot();
    assert_eq!(snapshot.node_id, public_id);
    assert!(snapshot
        .trusted_peers
        .iter()
        .any(|p| p.node_id == peer_id && p.signature_valid));
    assert!(svc.trust_store.verified_scope(&peer_id).is_none());
    assert!(svc.revoke_peer(&peer_id)?.trusted_peers.is_empty());
    assert_eq!(secrets.reads.load(Ordering::SeqCst), 1);
    assert_eq!(secrets.writes.load(Ordering::SeqCst), 1);
    Ok(())
}

#[tokio::test]
async fn saved_enabled_listener_retries_only_on_request_after_access_denied(
) -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join(PREFS_FILE);
    super::write_json_atomic(
        &path,
        &PeerLinkPrefs {
            enabled: true,
            node_id: None,
        },
    )?;
    let secrets = Arc::new(MemSecretStore::default());
    secrets.denied.store(true, Ordering::SeqCst);
    let history = HistoryService::new(dir.path().to_owned())?;
    let svc = PeerLinkService::new(dir.path(), secrets.clone(), history, Arc::new(SilentSink));
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while secrets.reads.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
    })
    .await?;
    assert!(!svc.snapshot().enabled);
    assert_eq!(secrets.reads.load(Ordering::SeqCst), 1);
    svc.set_enabled(false).await?;
    assert!(!svc.change_enabled(None)?.enabled);
    assert_eq!(secrets.reads.load(Ordering::SeqCst), 1);
    assert!(svc.set_enabled(true).await.is_err());
    assert_eq!(secrets.reads.load(Ordering::SeqCst), 2);
    assert_eq!(secrets.writes.load(Ordering::SeqCst), 0);
    Ok(())
}

#[test]
fn identity_roundtrips_and_extracts_spki_node_id() -> Result<(), AppError> {
    let store = MemSecretStore::default();
    let id1 = NodeIdentity::load_or_create(&store)?;
    let id2 = NodeIdentity::load_or_create(&store)?;
    assert_eq!(id1.node_id, id2.node_id);
    assert_eq!(id1.node_id.len(), 64);
    assert_eq!(extract_node_id_from_cert(&id1.cert_der), Some(id1.node_id));
    Ok(())
}

#[test]
fn trust_store_rejects_disk_tampered_scope_elevation() -> Result<(), AppError> {
    let dir = std::env::temp_dir().join(format!("aiter-peer-test-{}", uuid::Uuid::new_v4()));
    let _ = fs::create_dir_all(&dir);
    let identity = Arc::new(LocalIdentity::new(None));
    identity.load_for_listener(&MemSecretStore::default())?;
    let peer = NodeIdentity::from_seed([9_u8; 32])?;

    let store = TrustedPeerStore::new(&dir, Arc::clone(&identity));
    store.upsert_signed_grant(
        &peer.node_id,
        "Win11-Box",
        "windows",
        PeerCapabilityScope::DropOnly,
        Some("192.168.1.20:47501".to_string()),
        None,
    )?;
    assert_eq!(
        store.verified_scope(&peer.node_id),
        Some(PeerCapabilityScope::DropOnly)
    );

    // Simulate attacker editing trusted_peers.json on disk from drop-only -> own-device.
    let json_path = dir.join("trusted_peers.json");
    let raw = fs::read_to_string(&json_path).unwrap_or_default();
    let tampered = raw.replace("drop-only", "own-device");
    let _ = fs::write(&json_path, tampered);

    let reloaded = TrustedPeerStore::new(&dir, identity);
    assert_eq!(reloaded.verified_scope(&peer.node_id), None);
    let _ = fs::remove_dir_all(&dir);
    Ok(())
}

#[test]
fn spake2_six_digit_pin_agrees_on_sas_and_rejects_wrong_pin() -> Result<(), AppError> {
    let mac = NodeIdentity::from_seed([11_u8; 32])?;
    let win = NodeIdentity::from_seed([22_u8; 32])?;

    let (s_mac, msg_mac) = start_spake2_symmetric("482915");
    let (s_win, msg_win) = start_spake2_symmetric("482915");

    let (k_mac, sas_mac) = finish_spake2_and_sas(s_mac, &msg_win, &mac.node_id, &win.node_id)?;
    let (k_win, sas_win) = finish_spake2_and_sas(s_win, &msg_mac, &mac.node_id, &win.node_id)?;
    assert_eq!(k_mac, k_win);
    assert_eq!(sas_mac, sas_win);

    let proof = sign_pairing_proof(&win, &k_win, "responder");
    assert!(verify_pairing_proof(
        &win.node_id,
        &k_mac,
        "responder",
        &proof
    ));

    // Wrong PIN derives a completely different transcript key and fails proof verification.
    let (s_bad, msg_bad) = start_spake2_symmetric("999999");
    let (s_win2, msg_win2) = start_spake2_symmetric("482915");
    let (k_bad, _) = finish_spake2_and_sas(s_bad, &msg_win2, &mac.node_id, &win.node_id)?;
    let (k_win2, _) = finish_spake2_and_sas(s_win2, &msg_bad, &mac.node_id, &win.node_id)?;
    let proof2 = sign_pairing_proof(&win, &k_win2, "responder");
    assert!(!verify_pairing_proof(
        &win.node_id,
        &k_bad,
        "responder",
        &proof2
    ));

    // 3 failed attempts lock out the source IP.
    let mgr = PairingManager::new();
    let _ = mgr.open_inbound_pin_window()?;
    let attacker = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 99));
    assert!(mgr.check_ip_rate_limit(attacker).is_ok());
    mgr.record_pin_failure(attacker);
    mgr.record_pin_failure(attacker);
    mgr.record_pin_failure(attacker);
    assert!(mgr.check_ip_rate_limit(attacker).is_err());
    Ok(())
}

#[test]
fn kvm_wire_datagram_and_mac_intuition_mapping_work() {
    let orig = KvmDatagram::MouseDelta {
        seq: 42,
        dx: -18,
        dy: 7,
    };
    assert_eq!(KvmDatagram::decode(&orig.encode()), Some(orig));

    let wheel = KvmDatagram::Wheel {
        dx: 0,
        dy: -120,
        pixel: true,
    };
    assert_eq!(KvmDatagram::decode(&wheel.encode()), Some(wheel));

    // Mac Cmd+Shift -> Windows Ctrl+Shift under MacIntuition
    let mac_mods = MOD_LEFT_META | MOD_LEFT_SHIFT;
    assert_eq!(
        map_modifiers_for_profile(mac_mods, KvmModifierProfile::MacIntuition),
        MOD_LEFT_CTRL | MOD_LEFT_SHIFT
    );
    assert_eq!(
        map_hid_for_profile(0xE3, KvmModifierProfile::MacIntuition),
        0xE0
    );

    let mut pipe = Vec::new();
    let frame = SidecarIpcFrame::Control(KvmControlFrame::ScreenEnter {
        target_node_id: "abcd".to_string(),
        entry_edge: KvmEdgeSide::Right,
        norm_pos: 32768,
        modifiers: 0,
    });
    assert!(write_sidecar_frame(&mut pipe, &frame).is_ok());
    let mut cursor = std::io::Cursor::new(pipe);
    assert!(read_sidecar_frame(&mut cursor).is_ok());
}

#[test]
fn quick_connect_uri_roundtrips_multi_ip_and_pin() {
    let ips = vec!["100.81.2.4".to_string(), "192.168.1.15".to_string()];
    let uri = encode_quick_connect_uri(&ips, 47501, Some("482-915"));
    let parsed = decode_quick_connect_target(&uri);
    assert!(parsed.is_some());
    if let Some((addrs, pin)) = parsed {
        assert_eq!(addrs.len(), 2);
        assert_eq!(pin.as_deref(), Some("482915"));
    }
}

#[test]
fn symmetric_topology_offset_and_lan_knock_gate_hold() -> Result<(), AppError> {
    use super::kvm_wire::{opposite_edge, shift_norm_pos_by_offset};
    use super::pairing::is_lan_or_mesh_ip;

    assert!(is_lan_or_mesh_ip(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 8))));
    assert!(is_lan_or_mesh_ip(IpAddr::V4(Ipv4Addr::new(100, 81, 4, 9))));
    assert!(!is_lan_or_mesh_ip(IpAddr::V4(Ipv4Addr::new(8, 8, 8, 8))));

    let start_pos: u16 = 32768;
    let entered = shift_norm_pos_by_offset(start_pos, 200);
    let returned = shift_norm_pos_by_offset(entered, -200);
    assert!(start_pos.abs_diff(returned) <= 1);

    let dir = std::env::temp_dir().join(format!("aiter-topo-test-{}", uuid::Uuid::new_v4()));
    let _ = fs::create_dir_all(&dir);
    let identity = Arc::new(LocalIdentity::new(None));
    identity.load_for_listener(&MemSecretStore::default())?;
    let peer = NodeIdentity::from_seed([33_u8; 32])?;

    let store = TrustedPeerStore::new(&dir, identity);
    let rec = store.upsert_signed_grant(
        &peer.node_id,
        "Studio",
        "macos",
        PeerCapabilityScope::OwnDevice,
        None,
        Some(KvmEdgeSide::Right),
    )?;
    assert_eq!(rec.kvm_edge, Some(KvmEdgeSide::Right));

    let changed = store.apply_remote_topology(
        &peer.node_id,
        Some(opposite_edge(KvmEdgeSide::Right)),
        -180,
    )?;
    assert!(changed);
    let updated = store.verified_record(&peer.node_id);
    assert!(updated.is_some());
    if let Some(u) = updated {
        assert_eq!(u.kvm_edge, Some(KvmEdgeSide::Left));
        assert_eq!(u.kvm_offset, -180);
    }
    let _ = fs::remove_dir_all(&dir);
    Ok(())
}

#[tokio::test]
async fn confirmation_is_bound_to_the_displayed_session_and_disconnect_cancels_it(
) -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempfile::tempdir()?;
    let svc = PeerLinkService::new(
        dir.path(),
        Arc::new(MemSecretStore::default()),
        HistoryService::new(dir.path().into())?,
        Arc::new(SilentSink),
    );
    let register = || {
        svc.register_inbound_confirm(
            "peer",
            "Test",
            "macos",
            "localhost",
            "1234",
            PeerCapabilityScope::DropOnly,
        )
    };
    let (id, mut decision) = register().ok_or("missing first confirmation")?;
    assert!(register().is_none());
    assert!(svc
        .respond_inbound_pairing(
            "old-window-session",
            true,
            PeerCapabilityScope::OwnDevice,
            "main".into(),
        )
        .await
        .is_err());
    assert!(matches!(
        decision.try_recv(),
        Err(tokio::sync::oneshot::error::TryRecvError::Empty)
    ));
    svc.panic_disconnect();
    assert!(decision.await.is_err());
    let (_, mut next) = register().ok_or("new confirmation should start immediately")?;
    assert!(svc
        .respond_inbound_pairing(&id, true, PeerCapabilityScope::OwnDevice, "main".into())
        .await
        .is_err());
    assert!(matches!(
        next.try_recv(),
        Err(tokio::sync::oneshot::error::TryRecvError::Empty)
    ));
    Ok(())
}

#[test]
fn inbound_beam_preserves_unicode_text_titles_and_filenames(
) -> Result<(), Box<dyn std::error::Error>> {
    let pkt = super::beam::BeamWirePacket {
        id: "t-1".to_string(),
        kind: crate::contracts::PeerBeamKind::Text,
        title: "你好".to_string(),
        auto_clipboard: false,
        payload: "你好".as_bytes().to_vec(),
    };
    let (item, held) = super::beam::materialize_inbound_beam(
        "peer-1",
        "DESKTOP-WIN",
        PeerCapabilityScope::DropOnly,
        pkt,
    )?;
    assert_eq!(item.title, "你好");
    assert_eq!(item.text_content.as_deref(), Some("你好"));
    assert!(held.is_some());

    let file_pkt = super::beam::BeamWirePacket {
        id: "f-1".to_string(),
        kind: crate::contracts::PeerBeamKind::File,
        title: "安装包 v2.exe".to_string(),
        auto_clipboard: false,
        payload: vec![1, 2, 3, 4],
    };
    let (file_item, _) = super::beam::materialize_inbound_beam(
        "peer-1",
        "DESKTOP-WIN",
        PeerCapabilityScope::DropOnly,
        file_pkt,
    )?;
    assert_eq!(file_item.title, "安装包 v2.exe");
    Ok(())
}
