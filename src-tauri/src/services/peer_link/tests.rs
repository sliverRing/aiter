use std::collections::HashMap;
use std::fs;
use std::net::{IpAddr, Ipv4Addr};
use std::sync::Mutex;

use crate::contracts::{KvmEdgeSide, KvmModifierProfile, PeerCapabilityScope};
use crate::error::AppError;
use crate::services::platform::secret_store::SecretStore;

use super::discovery::{decode_quick_connect_target, encode_quick_connect_uri};
use super::identity::{extract_node_id_from_cert, NodeIdentity};
use super::kvm_wire::{
    map_hid_for_profile, map_modifiers_for_profile, read_sidecar_frame, write_sidecar_frame,
    KvmControlFrame, KvmDatagram, SidecarIpcFrame, MOD_LEFT_CTRL, MOD_LEFT_META, MOD_LEFT_SHIFT,
};
use super::pairing::{
    finish_spake2_and_sas, sign_pairing_proof, start_spake2_symmetric, verify_pairing_proof,
    PairingManager,
};
use super::trust_store::TrustedPeerStore;

#[derive(Default)]
struct MemSecretStore(Mutex<HashMap<String, String>>);

impl SecretStore for MemSecretStore {
    fn set_secret(&self, id: &str, val: &str) -> Result<(), AppError> {
        if let Ok(mut g) = self.0.lock() {
            g.insert(id.to_string(), val.to_string());
        }
        Ok(())
    }

    fn get_secret(&self, id: &str) -> Result<Option<String>, AppError> {
        Ok(self.0.lock().ok().and_then(|g| g.get(id).cloned()))
    }

    fn delete_secret(&self, id: &str) -> Result<(), AppError> {
        if let Ok(mut g) = self.0.lock() {
            g.remove(id);
        }
        Ok(())
    }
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
    let identity = NodeIdentity::from_seed([7_u8; 32])?;
    let peer = NodeIdentity::from_seed([9_u8; 32])?;

    let store = TrustedPeerStore::new(&dir, identity.clone());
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
