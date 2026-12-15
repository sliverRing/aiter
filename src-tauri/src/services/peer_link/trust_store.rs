use std::collections::HashMap;
use std::fs;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::contracts::{
    KvmEdgeSide, KvmModifierProfile, PeerCapabilityScope, PeerConnectionState,
    PeerGrantUpdateRequest, TrustedPeerInfo,
};
use crate::error::{AppError, ErrorCode};
use crate::services::config_io::write_json_atomic;

use super::identity::{format_short_node_id, verify_node_signature, LocalIdentity};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustedPeerRecord {
    pub node_id: String,
    pub display_name: String,
    pub platform: String,
    pub scope: PeerCapabilityScope,
    #[serde(default)]
    pub last_addr: Option<String>,
    #[serde(default)]
    pub kvm_edge: Option<KvmEdgeSide>,
    #[serde(default)]
    pub kvm_offset: i16,
    #[serde(default = "default_modifier_profile")]
    pub kvm_modifier_profile: KvmModifierProfile,
    pub trusted_at: String,
    #[serde(default)]
    pub expires_at: Option<String>,
    pub grant_signature: String,
    /// Most-recent-first history of addresses this peer was reached at (not signed; hint only).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub recent_addrs: Vec<String>,
}

const MAX_RECENT_ADDRS: usize = 4;
const MAX_VERIFY_CACHE: usize = 256;

const fn default_modifier_profile() -> KvmModifierProfile {
    KvmModifierProfile::MacIntuition
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrustedPeersFile {
    #[serde(default)]
    peers: Vec<TrustedPeerRecord>,
}

// Cached dimensions can survive a lock or a desktop switch.
pub(super) struct PeerScreen {
    pub size: (u32, u32),
    pub available: bool,
}

pub struct TrustedPeerStore {
    file_path: PathBuf,
    identity: Arc<LocalIdentity>,
    records: RwLock<HashMap<String, TrustedPeerRecord>>,
    /// Ed25519 verification results keyed by (local id, canonical payload, signature).
    /// Expiry is still checked on every call; any grant mutation clears the cache.
    verify_cache: Mutex<HashMap<String, bool>>,
}

impl TrustedPeerStore {
    pub(super) fn new(data_dir: &std::path::Path, identity: Arc<LocalIdentity>) -> Self {
        let file_path = data_dir.join("trusted_peers.json");
        let loaded = Self::read_disk(&file_path);
        Self {
            file_path,
            identity,
            records: RwLock::new(loaded),
            verify_cache: Mutex::new(HashMap::new()),
        }
    }

    fn invalidate_verify_cache(&self) {
        if let Ok(mut cache) = self.verify_cache.lock() {
            cache.clear();
        }
    }

    fn read_disk(path: &std::path::Path) -> HashMap<String, TrustedPeerRecord> {
        let Ok(raw) = fs::read_to_string(path) else {
            return HashMap::new();
        };
        let Ok(parsed) = serde_json::from_str::<TrustedPeersFile>(&raw) else {
            return HashMap::new();
        };
        parsed
            .peers
            .into_iter()
            .map(|r| (r.node_id.to_ascii_lowercase(), r))
            .collect()
    }

    fn persist_locked(&self, map: &HashMap<String, TrustedPeerRecord>) -> Result<(), AppError> {
        self.invalidate_verify_cache();
        let mut peers: Vec<TrustedPeerRecord> = map.values().cloned().collect();
        peers.sort_by(|a, b| a.trusted_at.cmp(&b.trusted_at));
        write_json_atomic(&self.file_path, &TrustedPeersFile { peers })
    }

    fn canonical_grant_payload(
        node_id: &str,
        scope: PeerCapabilityScope,
        kvm_edge: Option<KvmEdgeSide>,
        kvm_offset: i16,
        kvm_modifier_profile: KvmModifierProfile,
        trusted_at: &str,
        expires_at: Option<&str>,
    ) -> String {
        let scope_str = match scope {
            PeerCapabilityScope::DropOnly => "drop-only",
            PeerCapabilityScope::SharedPane => "shared-pane",
            PeerCapabilityScope::OwnDevice => "own-device",
        };
        let edge_str = match kvm_edge {
            Some(KvmEdgeSide::Left) => "left",
            Some(KvmEdgeSide::Right) => "right",
            Some(KvmEdgeSide::Top) => "top",
            Some(KvmEdgeSide::Bottom) => "bottom",
            None => "none",
        };
        let mod_str = match kvm_modifier_profile {
            KvmModifierProfile::Native => "native",
            KvmModifierProfile::MacIntuition => "mac-intuition",
        };
        format!(
            "aiter-trust-v1|{node_id}|{scope_str}|{edge_str}|{kvm_offset}|{mod_str}|{trusted_at}|{}",
            expires_at.unwrap_or("")
        )
    }

    fn is_record_valid(&self, rec: &TrustedPeerRecord) -> bool {
        self.identity
            .signer()
            .is_ok_and(|identity| self.verifies_cached(rec, &identity.node_id))
    }

    fn expiry_ok(rec: &TrustedPeerRecord) -> bool {
        match &rec.expires_at {
            None => true,
            Some(exp) => DateTime::parse_from_rfc3339(exp)
                .is_ok_and(|dt| dt.with_timezone(&Utc) > Utc::now()),
        }
    }

    fn payload_of(rec: &TrustedPeerRecord) -> String {
        Self::canonical_grant_payload(
            &rec.node_id,
            rec.scope,
            rec.kvm_edge,
            rec.kvm_offset,
            rec.kvm_modifier_profile,
            &rec.trusted_at,
            rec.expires_at.as_deref(),
        )
    }

    #[cfg(test)]
    #[allow(dead_code)]
    fn verifies(rec: &TrustedPeerRecord, local_node_id: &str) -> bool {
        Self::expiry_ok(rec)
            && verify_node_signature(
                local_node_id,
                Self::payload_of(rec).as_bytes(),
                &rec.grant_signature,
            )
    }

    fn verifies_cached(&self, rec: &TrustedPeerRecord, local_node_id: &str) -> bool {
        if !Self::expiry_ok(rec) {
            return false;
        }
        let payload = Self::payload_of(rec);
        let key = format!(
            "{local_node_id}\u{1f}{payload}\u{1f}{}",
            rec.grant_signature
        );
        if let Some(hit) = self
            .verify_cache
            .lock()
            .ok()
            .and_then(|c| c.get(&key).copied())
        {
            return hit;
        }
        let ok = verify_node_signature(local_node_id, payload.as_bytes(), &rec.grant_signature);
        if let Ok(mut cache) = self.verify_cache.lock() {
            if cache.len() >= MAX_VERIFY_CACHE {
                cache.clear();
            }
            cache.insert(key, ok);
        }
        ok
    }

    pub fn verified_scope(&self, node_id: &str) -> Option<PeerCapabilityScope> {
        let key = node_id.to_ascii_lowercase();
        let guard = self.records.read().ok()?;
        let rec = guard.get(&key)?;
        self.is_record_valid(rec).then_some(rec.scope)
    }

    pub fn verified_record(&self, node_id: &str) -> Option<TrustedPeerRecord> {
        let key = node_id.to_ascii_lowercase();
        let guard = self.records.read().ok()?;
        let rec = guard.get(&key)?;
        self.is_record_valid(rec).then(|| rec.clone())
    }

    pub fn upsert_signed_grant(
        &self,
        node_id: &str,
        display_name: &str,
        platform: &str,
        scope: PeerCapabilityScope,
        last_addr: Option<String>,
        kvm_edge: Option<KvmEdgeSide>,
    ) -> Result<TrustedPeerRecord, AppError> {
        let norm_id = node_id.trim().to_ascii_lowercase();
        let now = Utc::now();
        let trusted_at = now.to_rfc3339();
        let expires_at = match scope {
            PeerCapabilityScope::OwnDevice => None,
            PeerCapabilityScope::DropOnly | PeerCapabilityScope::SharedPane => {
                Some((now + chrono::Duration::hours(2)).to_rfc3339())
            }
        };
        let default_mod = if cfg!(target_os = "macos") == platform.eq_ignore_ascii_case("macos") {
            KvmModifierProfile::Native
        } else {
            KvmModifierProfile::MacIntuition
        };
        let mut guard = self
            .records
            .write()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Trust store lock poisoned"))?;
        let existing = guard.get(&norm_id).filter(|r| self.is_record_valid(r));
        let chosen_edge = kvm_edge.or_else(|| existing.and_then(|r| r.kvm_edge)).or({
            if scope == PeerCapabilityScope::OwnDevice {
                Some(self.first_free_edge_in(&guard, &norm_id))
            } else {
                None
            }
        });
        let chosen_offset = existing.map_or(0, |r| r.kvm_offset);
        let chosen_mod = existing.map_or(default_mod, |r| r.kvm_modifier_profile);
        let merged_addr = last_addr.or_else(|| existing.and_then(|r| r.last_addr.clone()));
        let mut recent_addrs = existing.map_or_else(Vec::new, |r| r.recent_addrs.clone());
        if let Some(addr) = merged_addr.as_deref() {
            push_recent_addr(&mut recent_addrs, addr);
        }
        let payload = Self::canonical_grant_payload(
            &norm_id,
            scope,
            chosen_edge,
            chosen_offset,
            chosen_mod,
            &trusted_at,
            expires_at.as_deref(),
        );
        let grant_signature = self.identity.signer()?.sign_bytes(payload.as_bytes());
        let record = TrustedPeerRecord {
            node_id: norm_id.clone(),
            display_name: display_name.trim().to_string(),
            platform: platform.trim().to_string(),
            scope,
            last_addr: merged_addr,
            kvm_edge: chosen_edge,
            kvm_offset: chosen_offset,
            kvm_modifier_profile: chosen_mod,
            trusted_at,
            expires_at,
            grant_signature,
            recent_addrs,
        };
        let mut next = guard.clone();
        next.insert(norm_id, record.clone());
        self.persist_locked(&next)?;
        *guard = next;
        Ok(record)
    }

    pub fn pick_first_free_edge(&self, exclude_node_id: &str) -> KvmEdgeSide {
        let norm = exclude_node_id.trim().to_ascii_lowercase();
        let Ok(guard) = self.records.read() else {
            return KvmEdgeSide::Right;
        };
        self.first_free_edge_in(&guard, &norm)
    }

    fn first_free_edge_in(
        &self,
        map: &HashMap<String, TrustedPeerRecord>,
        exclude_id: &str,
    ) -> KvmEdgeSide {
        for candidate in [
            KvmEdgeSide::Right,
            KvmEdgeSide::Left,
            KvmEdgeSide::Top,
            KvmEdgeSide::Bottom,
        ] {
            let taken = map.values().any(|r| {
                r.node_id != exclude_id
                    && r.scope == PeerCapabilityScope::OwnDevice
                    && r.kvm_edge == Some(candidate)
                    && self.is_record_valid(r)
            });
            if !taken {
                return candidate;
            }
        }
        KvmEdgeSide::Right
    }

    pub fn update_grant(
        &self,
        req: &PeerGrantUpdateRequest,
    ) -> Result<TrustedPeerRecord, AppError> {
        let norm_id = req.node_id.trim().to_ascii_lowercase();
        let clamped_offset = req.kvm_offset.clamp(-500, 500);
        let mut guard = self
            .records
            .write()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Trust store lock poisoned"))?;
        let existing = guard
            .get(&norm_id)
            .filter(|r| self.is_record_valid(r))
            .cloned()
            .ok_or_else(|| {
                AppError::new(ErrorCode::InvalidInput, "Trusted peer record not found")
            })?;
        let signer = self.identity.signer()?;

        let mut next = guard.clone();
        // If another OwnDevice occupies the target edge, swap it to the vacated edge so edges stay unique.
        if req.scope == PeerCapabilityScope::OwnDevice {
            if let Some(target_edge) = req.kvm_edge {
                let collider_id = guard.values().find_map(|r| {
                    (r.node_id != norm_id
                        && r.scope == PeerCapabilityScope::OwnDevice
                        && r.kvm_edge == Some(target_edge)
                        && self.is_record_valid(r))
                    .then(|| r.node_id.clone())
                });
                if let Some(cid) = collider_id {
                    if let Some(col) = guard.get(&cid).cloned() {
                        let fallback_edge = existing.kvm_edge;
                        let col_payload = Self::canonical_grant_payload(
                            &cid,
                            col.scope,
                            fallback_edge,
                            0,
                            col.kvm_modifier_profile,
                            &col.trusted_at,
                            col.expires_at.as_deref(),
                        );
                        let col_sig = signer.sign_bytes(col_payload.as_bytes());
                        next.insert(
                            cid,
                            TrustedPeerRecord {
                                kvm_edge: fallback_edge,
                                kvm_offset: 0,
                                grant_signature: col_sig,
                                ..col
                            },
                        );
                    }
                }
            }
        }

        let now = Utc::now();
        let expires_at = match req.scope {
            PeerCapabilityScope::OwnDevice => None,
            PeerCapabilityScope::DropOnly | PeerCapabilityScope::SharedPane => {
                Some((now + chrono::Duration::hours(2)).to_rfc3339())
            }
        };
        let payload = Self::canonical_grant_payload(
            &norm_id,
            req.scope,
            req.kvm_edge,
            clamped_offset,
            req.kvm_modifier_profile,
            &existing.trusted_at,
            expires_at.as_deref(),
        );
        let grant_signature = signer.sign_bytes(payload.as_bytes());
        let updated = TrustedPeerRecord {
            scope: req.scope,
            kvm_edge: req.kvm_edge,
            kvm_offset: clamped_offset,
            kvm_modifier_profile: req.kvm_modifier_profile,
            expires_at,
            grant_signature,
            ..existing
        };
        next.insert(norm_id, updated.clone());
        self.persist_locked(&next)?;
        *guard = next;
        Ok(updated)
    }

    pub fn apply_remote_topology(
        &self,
        node_id: &str,
        new_edge: Option<KvmEdgeSide>,
        new_offset: i16,
    ) -> Result<bool, AppError> {
        let norm_id = node_id.trim().to_ascii_lowercase();
        let clamped_offset = new_offset.clamp(-500, 500);
        let mut guard = self
            .records
            .write()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Trust store lock poisoned"))?;
        let Some(existing) = guard.get(&norm_id).cloned() else {
            return Ok(false);
        };
        if existing.scope != PeerCapabilityScope::OwnDevice || !self.is_record_valid(&existing) {
            return Ok(false);
        }
        if existing.kvm_edge == new_edge && existing.kvm_offset == clamped_offset {
            return Ok(false);
        }
        let signer = self.identity.signer()?;
        let payload = Self::canonical_grant_payload(
            &norm_id,
            existing.scope,
            new_edge,
            clamped_offset,
            existing.kvm_modifier_profile,
            &existing.trusted_at,
            existing.expires_at.as_deref(),
        );
        let grant_signature = signer.sign_bytes(payload.as_bytes());
        let mut next = guard.clone();
        next.insert(
            norm_id,
            TrustedPeerRecord {
                kvm_edge: new_edge,
                kvm_offset: clamped_offset,
                grant_signature,
                ..existing
            },
        );
        self.persist_locked(&next)?;
        *guard = next;
        Ok(true)
    }

    /// Records a reachable address (blocking disk write: call from a blocking context).
    pub fn update_last_addr(&self, node_id: &str, addr: &str) {
        let norm_id = node_id.trim().to_ascii_lowercase();
        if let Ok(mut guard) = self.records.write() {
            if let Some(rec) = guard.get_mut(&norm_id) {
                let changed_last = rec.last_addr.as_deref() != Some(addr);
                let changed_recent = rec.recent_addrs.first().map(String::as_str) != Some(addr);
                if changed_last || changed_recent {
                    rec.last_addr = Some(addr.to_string());
                    push_recent_addr(&mut rec.recent_addrs, addr);
                    let _ = self.persist_locked(&guard);
                }
            }
        }
    }

    /// Every remembered address for a trusted peer, most recent first.
    pub fn known_addrs(&self, node_id: &str) -> Vec<SocketAddr> {
        let key = node_id.trim().to_ascii_lowercase();
        let Ok(guard) = self.records.read() else {
            return Vec::new();
        };
        let Some(rec) = guard.get(&key) else {
            return Vec::new();
        };
        let mut out: Vec<SocketAddr> = Vec::new();
        for raw in rec.last_addr.iter().chain(rec.recent_addrs.iter()) {
            if let Ok(addr) = raw.parse::<SocketAddr>() {
                if !out.contains(&addr) {
                    out.push(addr);
                }
            }
        }
        out
    }

    pub fn discard_undelivered_grant(&self, record: &TrustedPeerRecord) -> Result<(), AppError> {
        let mut guard = self
            .records
            .write()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Trust store lock poisoned"))?;
        if guard
            .get(&record.node_id)
            .is_some_and(|r| r.grant_signature == record.grant_signature)
        {
            let mut next = guard.clone();
            next.remove(&record.node_id);
            self.persist_locked(&next)?;
            *guard = next;
        }
        Ok(())
    }

    pub fn revoke(&self, node_id: &str) -> Result<bool, AppError> {
        let norm_id = node_id.trim().to_ascii_lowercase();
        let mut guard = self
            .records
            .write()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Trust store lock poisoned"))?;
        let existed = guard.remove(&norm_id).is_some();
        if existed {
            self.persist_locked(&guard)?;
        }
        Ok(existed)
    }

    pub(super) fn list_views(
        &self,
        live_rtt: &HashMap<String, Option<u32>>,
        states: &HashMap<String, PeerConnectionState>,
        peer_screens: &HashMap<String, PeerScreen>,
    ) -> Vec<TrustedPeerInfo> {
        let Ok(guard) = self.records.read() else {
            return Vec::new();
        };
        let mut out: Vec<TrustedPeerInfo> = guard
            .values()
            .map(|r| {
                let valid = self
                    .identity
                    .display_node_id()
                    .is_some_and(|id| self.verifies_cached(r, id));
                let conn_rtt = live_rtt.get(&r.node_id).copied();
                let screen = peer_screens.get(&r.node_id);
                let connection_state = if valid {
                    states
                        .get(&r.node_id)
                        .copied()
                        .unwrap_or(PeerConnectionState::Offline)
                } else {
                    PeerConnectionState::Offline
                };
                TrustedPeerInfo {
                    node_id: r.node_id.clone(),
                    short_id: format_short_node_id(&r.node_id),
                    display_name: r.display_name.clone(),
                    platform: r.platform.clone(),
                    scope: r.scope,
                    last_addr: r.last_addr.clone(),
                    connected: valid && conn_rtt.is_some(),
                    connection_state,
                    rtt_ms: conn_rtt.flatten(),
                    kvm_edge: r.kvm_edge,
                    kvm_offset: r.kvm_offset,
                    kvm_modifier_profile: r.kvm_modifier_profile,
                    kvm_screen_available: valid && screen.is_some_and(|s| s.available),
                    peer_screen_width: screen.map(|s| s.size.0),
                    peer_screen_height: screen.map(|s| s.size.1),
                    signature_valid: valid,
                    trusted_at: r.trusted_at.clone(),
                    expires_at: r.expires_at.clone(),
                }
            })
            .collect();
        out.sort_by(|a, b| {
            b.connected
                .cmp(&a.connected)
                .then_with(|| a.display_name.cmp(&b.display_name))
        });
        out
    }

    pub fn all_valid_records(&self) -> Vec<TrustedPeerRecord> {
        let Ok(guard) = self.records.read() else {
            return Vec::new();
        };
        guard
            .values()
            .filter(|r| self.is_record_valid(r))
            .cloned()
            .collect()
    }
}

fn push_recent_addr(list: &mut Vec<String>, addr: &str) {
    list.retain(|a| a != addr);
    list.insert(0, addr.to_string());
    list.truncate(MAX_RECENT_ADDRS);
}

#[cfg(test)]
mod addr_tests {
    use super::push_recent_addr;

    #[test]
    fn recent_addresses_are_deduplicated_most_recent_first_and_bounded() {
        let mut list = Vec::new();
        for a in ["a:1", "b:1", "a:1", "c:1", "d:1", "e:1"] {
            push_recent_addr(&mut list, a);
        }
        assert_eq!(list, vec!["e:1", "d:1", "c:1", "a:1"]);
    }

    #[test]
    fn verify_cache_and_known_addrs_work_across_updates() -> Result<(), Box<dyn std::error::Error>>
    {
        use super::super::identity::{LocalIdentity, NodeIdentity};
        use super::TrustedPeerStore;
        use crate::contracts::{KvmModifierProfile, PeerCapabilityScope, PeerGrantUpdateRequest};
        use crate::services::platform::secret_store::InMemorySecretStore;
        use std::sync::Arc;

        let dir = tempfile::tempdir()?;
        let secrets = InMemorySecretStore::default();
        let local = Arc::new(LocalIdentity::new(None));
        local.load_for_listener(&secrets)?;
        let peer = NodeIdentity::from_seed([77_u8; 32])?;

        let store = TrustedPeerStore::new(dir.path(), Arc::clone(&local));
        store.upsert_signed_grant(
            &peer.node_id,
            "Studio",
            "macos",
            PeerCapabilityScope::DropOnly,
            Some("192.168.1.10:47501".into()),
            None,
        )?;
        assert_eq!(
            store.verified_scope(&peer.node_id),
            Some(PeerCapabilityScope::DropOnly)
        );
        // Second check hits verify_cache.
        assert_eq!(
            store.verified_scope(&peer.node_id),
            Some(PeerCapabilityScope::DropOnly)
        );

        store.update_last_addr(&peer.node_id, "100.81.2.4:47501");
        store.update_last_addr(&peer.node_id, "192.168.1.11:47501");
        let addrs: Vec<String> = store
            .known_addrs(&peer.node_id)
            .into_iter()
            .map(|a| a.to_string())
            .collect();
        assert_eq!(
            addrs,
            vec![
                "192.168.1.11:47501",
                "100.81.2.4:47501",
                "192.168.1.10:47501"
            ]
        );

        // Cache invalidates when grant is updated or revoked.
        store.update_grant(&PeerGrantUpdateRequest {
            node_id: peer.node_id.clone(),
            scope: PeerCapabilityScope::OwnDevice,
            kvm_edge: None,
            kvm_offset: 0,
            kvm_modifier_profile: KvmModifierProfile::Native,
        })?;
        assert_eq!(
            store.verified_scope(&peer.node_id),
            Some(PeerCapabilityScope::OwnDevice)
        );
        store.revoke(&peer.node_id)?;
        assert_eq!(store.verified_scope(&peer.node_id), None);
        Ok(())
    }
}
