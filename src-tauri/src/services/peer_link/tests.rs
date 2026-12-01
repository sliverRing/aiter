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
    KvmControlFrame, PointerSample, SidecarIpcFrame, MOD_LEFT_CTRL, MOD_LEFT_META, MOD_LEFT_SHIFT,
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
            protected_corners: vec![],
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
            protected_corners: vec![],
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
    let orig = PointerSample {
        capture: 123_456_789,
        seq: 42,
        point: super::kvm_pointer::Point::new(1919, 540),
    };
    assert_eq!(PointerSample::decode(&orig.encode()), Some(orig));
    assert!(PointerSample::decode(&orig.encode()[..9]).is_none());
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
        pointer: orig,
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
    use super::kvm_wire::opposite_edge;
    use super::pairing::is_lan_or_mesh_ip;

    assert!(is_lan_or_mesh_ip(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 8))));
    assert!(is_lan_or_mesh_ip(IpAddr::V4(Ipv4Addr::new(100, 81, 4, 9))));
    assert!(!is_lan_or_mesh_ip(IpAddr::V4(Ipv4Addr::new(8, 8, 8, 8))));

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

#[test]
fn corner_preferences_survive_offline_restart_without_reading_secrets(
) -> Result<(), Box<dyn std::error::Error>> {
    use crate::contracts::KvmCorner::{BottomRight, TopLeft};
    let dir = tempfile::tempdir()?;
    let file = dir.path().join(PREFS_FILE);
    let public_id = NodeIdentity::from_seed([8; 32])?.node_id;
    super::write_json_atomic(
        &file,
        &PeerLinkPrefs {
            enabled: false,
            node_id: Some(public_id.clone()),
            protected_corners: vec![],
        },
    )?;
    let secrets = Arc::new(MemSecretStore::default());
    secrets.denied.store(true, Ordering::SeqCst);
    let load = || -> Result<_, AppError> {
        Ok(PeerLinkService::new(
            dir.path(),
            secrets.clone(),
            HistoryService::new(dir.path().to_owned())?,
            Arc::new(SilentSink),
        ))
    };
    let service = load()?;
    assert_eq!(service.snapshot().kvm.protected_corners, []);
    service.set_protected_corner(TopLeft, true)?;
    service.set_protected_corner(BottomRight, true)?;
    service.set_protected_corner(TopLeft, false)?;
    drop(service);
    assert_eq!(load()?.snapshot().kvm.protected_corners, [BottomRight]);
    let saved: PeerLinkPrefs = super::read_json_or_default(&file)?;
    assert!(!saved.enabled);
    assert_eq!(saved.node_id, Some(public_id));
    assert_eq!(secrets.reads.load(Ordering::SeqCst), 0);
    assert_eq!(secrets.writes.load(Ordering::SeqCst), 0);
    Ok(())
}

#[derive(Debug)]
pub(super) struct OnlyPeer(pub(super) String);
impl super::identity::PeerAdmissionGate for OnlyPeer {
    fn is_peer_admitted(&self, id: &str) -> bool {
        self.0 == id
    }
}

#[tokio::test]
async fn ordered_handoffs_and_final_position_cross_real_quic(
) -> Result<(), Box<dyn std::error::Error>> {
    use super::kvm_channel::KvmChannel;
    use super::kvm_pointer::Point;
    use super::transport::{
        build_quic_client_config, build_quic_server_config, read_json_frame, STREAM_TAG_KVM_CTRL,
    };
    use tokio::io::AsyncReadExt;
    let exchange = async {
        let a = NodeIdentity::from_seed([5; 32])?;
        let b = NodeIdentity::from_seed([6; 32])?;
        let address = "127.0.0.1:0".parse()?;
        let config = build_quic_server_config(&b, Arc::new(OnlyPeer(a.node_id.clone())))?;
        let server = quinn::Endpoint::server(config, address)?;
        let client = quinn::Endpoint::client(address)?;
        let dial = client.connect_with(
            build_quic_client_config(&a, Some(b.node_id.clone()))?,
            server.local_addr()?,
            "peer.aiter.local",
        )?;
        let (out, incoming) = tokio::join!(dial, async {
            server
                .accept()
                .await
                .ok_or("closed")?
                .await
                .map_err(Box::<dyn std::error::Error>::from)
        });
        let (out, incoming) = (out?, incoming?);
        let channel = KvmChannel::new(out.clone());
        let first = PointerSample {
            capture: 23,
            seq: 0,
            point: Point::new(0, 540),
        };
        let enter = |pointer| KvmControlFrame::ScreenEnter {
            target_node_id: b.node_id.clone(),
            pointer,
            modifiers: 0,
        };
        channel.control(&out, enter(first));
        let mut wire = incoming.accept_uni().await?;
        assert_eq!(wire.read_u8().await?, STREAM_TAG_KVM_CTRL);
        assert!(
            matches!(read_json_frame(&mut wire).await?, KvmControlFrame::ScreenEnter { pointer, .. } if pointer == first)
        );
        let first_move = PointerSample {
            seq: 1,
            point: Point::new(7, 545),
            ..first
        };
        let last = PointerSample {
            seq: 2,
            point: Point::new(17, 550),
            ..first
        };
        channel.motion(&out, first_move);
        channel.motion(&out, last);
        // The first move and the stationary tail must both survive loss of all motion datagrams.
        for expected in [first_move, last] {
            assert!(
                matches!(read_json_frame(&mut wire).await?, KvmControlFrame::Pointer { pointer } if pointer == expected)
            );
        }
        let mut datagrams = Vec::new();
        for _ in 0..2 {
            datagrams.push(PointerSample::decode(&incoming.read_datagram().await?));
        }
        assert!(datagrams.contains(&Some(first_move)) && datagrams.contains(&Some(last)));
        assert_immediate_returns(&channel, &out, &mut wire, first, enter).await
    };
    tokio::time::timeout(std::time::Duration::from_secs(5), exchange).await?
}

async fn assert_immediate_returns(
    channel: &super::kvm_channel::KvmChannel,
    sender: &quinn::Connection,
    receiver: &mut quinn::RecvStream,
    first: PointerSample,
    enter: impl Fn(PointerSample) -> KvmControlFrame,
) -> Result<(), Box<dyn std::error::Error>> {
    use super::kvm_pointer::Point;
    use super::transport::read_json_frame;

    let next = PointerSample {
        capture: 24,
        ..first
    };
    channel.control(
        sender,
        KvmControlFrame::ScreenLeave {
            returned_capture: Some(first.capture),
        },
    );
    channel.control(sender, enter(next));
    assert!(matches!(
        read_json_frame(receiver).await?,
        KvmControlFrame::ScreenLeave { returned_capture: Some(id) } if id == first.capture
    ));
    assert!(
        matches!(read_json_frame(receiver).await?, KvmControlFrame::ScreenEnter { pointer, .. } if pointer == next)
    );
    // Ignore the motion datagram, as if it arrived before the receiver accepted entry.
    // Even a quick move and return must deliver its first step before leaving.
    let step = PointerSample {
        seq: 1,
        point: Point::new(12, 540),
        ..next
    };
    channel.motion(sender, step);
    channel.control(
        sender,
        KvmControlFrame::ScreenLeave {
            returned_capture: Some(next.capture),
        },
    );
    assert!(
        matches!(read_json_frame(receiver).await?, KvmControlFrame::Pointer { pointer } if pointer == step)
    );
    assert!(matches!(
        read_json_frame(receiver).await?,
        KvmControlFrame::ScreenLeave { returned_capture: Some(id) } if id == next.capture
    ));
    // Both captures finish before the 24 ms tail timer. Neither tail may cross its leave.
    for capture in [25, 26] {
        let entry = PointerSample { capture, ..first };
        channel.control(sender, enter(entry));
        for seq in 1..=3 {
            channel.motion(sender, PointerSample { seq, ..entry });
        }
        channel.control(
            sender,
            KvmControlFrame::ScreenLeave {
                returned_capture: Some(capture),
            },
        );
    }
    for capture in [25, 26] {
        assert!(matches!(
            read_json_frame(receiver).await?,
            KvmControlFrame::ScreenEnter { pointer, .. } if pointer.capture == capture
        ));
        for seq in [1, 3] {
            let frame = read_json_frame(receiver).await?;
            assert!(
                matches!(frame, KvmControlFrame::Pointer { pointer } if pointer.capture == capture && pointer.seq == seq),
                "expected capture {capture} position {seq} before leave, received {frame:?}"
            );
        }
        assert!(matches!(
            read_json_frame(receiver).await?,
            KvmControlFrame::ScreenLeave { returned_capture: Some(id) } if id == capture
        ));
    }
    Ok(())
}
