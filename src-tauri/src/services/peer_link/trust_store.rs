use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::contracts::{
    KvmEdgeSide, KvmModifierProfile, PeerCapabilityScope, PeerGrantUpdateRequest, TrustedPeerInfo,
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
}

const fn default_modifier_profile() -> KvmModifierProfile {
    KvmModifierProfile::MacIntuition
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrustedPeersFile {
    #[serde(default)]
    peers: Vec<TrustedPeerRecord>,
}

pub struct TrustedPeerStore {
    file_path: PathBuf,
    identity: Arc<LocalIdentity>,
    records: RwLock<HashMap<String, TrustedPeerRecord>>,
}

impl TrustedPeerStore {
    pub(super) fn new(data_dir: &std::path::Path, identity: Arc<LocalIdentity>) -> Self {
        let file_path = data_dir.join("trusted_peers.json");
        let loaded = Self::read_disk(&file_path);
        Self {
            file_path,
            identity,
            records: RwLock::new(loaded),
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
            .is_ok_and(|identity| Self::verifies(rec, &identity.node_id))
    }

    fn verifies(rec: &TrustedPeerRecord, local_node_id: &str) -> bool {
        if let Some(exp) = &rec.expires_at {
            if let Ok(dt) = DateTime::parse_from_rfc3339(exp) {
                if dt.with_timezone(&Utc) <= Utc::now() {
                    return false;
                }
            } else {
                return false;
            }
        }
        let payload = Self::canonical_grant_payload(
            &rec.node_id,
            rec.scope,
            rec.kvm_edge,
            rec.kvm_offset,
            rec.kvm_modifier_profile,
            &rec.trusted_at,
            rec.expires_at.as_deref(),
        );
        verify_node_signature(local_node_id, payload.as_bytes(), &rec.grant_signature)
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
        let default_mod = if cfg!(target_os = "macos") && !platform.eq_ignore_ascii_case("macos") {
            KvmModifierProfile::MacIntuition
        } else {
            KvmModifierProfile::Native
        };
        let mut guard = self
            .records
            .write()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Trust store lock poisoned"))?;
        let existing = guard.get(&norm_id);
        let chosen_edge = kvm_edge.or_else(|| existing.and_then(|r| r.kvm_edge)).or({
            if scope == PeerCapabilityScope::OwnDevice {
                Some(Self::first_free_edge_in(&guard, &norm_id))
            } else {
                None
            }
        });
        let chosen_offset = existing.map_or(0, |r| r.kvm_offset);
        let chosen_mod = existing.map_or(default_mod, |r| r.kvm_modifier_profile);
        let merged_addr = last_addr.or_else(|| existing.and_then(|r| r.last_addr.clone()));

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
        Self::first_free_edge_in(&guard, &norm)
    }

    fn first_free_edge_in(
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
        let existing = guard.get(&norm_id).cloned().ok_or_else(|| {
            AppError::new(ErrorCode::InvalidInput, "Trusted peer record not found")
        })?;
        let signer = self.identity.signer()?;

        // If another OwnDevice occupies the target edge, swap it to the vacated edge so edges stay unique.
        if req.scope == PeerCapabilityScope::OwnDevice {
            if let Some(target_edge) = req.kvm_edge {
                let collider_id = guard.values().find_map(|r| {
                    (r.node_id != norm_id
                        && r.scope == PeerCapabilityScope::OwnDevice
                        && r.kvm_edge == Some(target_edge))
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
                        guard.insert(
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
        guard.insert(norm_id, updated.clone());
        self.persist_locked(&guard)?;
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
        if existing.scope != PeerCapabilityScope::OwnDevice {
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
        guard.insert(
            norm_id,
            TrustedPeerRecord {
                kvm_edge: new_edge,
                kvm_offset: clamped_offset,
                grant_signature,
                ..existing
            },
        );
        self.persist_locked(&guard)?;
        Ok(true)
    }

    pub fn update_last_addr(&self, node_id: &str, addr: &str) {
        let norm_id = node_id.trim().to_ascii_lowercase();
        if let Ok(mut guard) = self.records.write() {
            if let Some(rec) = guard.get_mut(&norm_id) {
                if rec.last_addr.as_deref() != Some(addr) {
                    rec.last_addr = Some(addr.to_string());
                    let _ = self.persist_locked(&guard);
                }
            }
        }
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

    pub fn list_views(
        &self,
        live_rtt: &HashMap<String, Option<u32>>,
        peer_screens: &HashMap<String, (u32, u32)>,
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
                    .is_some_and(|id| Self::verifies(r, id));
                let conn_rtt = live_rtt.get(&r.node_id).copied();
                let screen = peer_screens.get(&r.node_id).copied();
                TrustedPeerInfo {
                    node_id: r.node_id.clone(),
                    short_id: format_short_node_id(&r.node_id),
                    display_name: r.display_name.clone(),
                    platform: r.platform.clone(),
                    scope: r.scope,
                    last_addr: r.last_addr.clone(),
                    connected: valid && conn_rtt.is_some(),
                    rtt_ms: conn_rtt.flatten(),
                    kvm_edge: r.kvm_edge,
                    kvm_offset: r.kvm_offset,
                    kvm_modifier_profile: r.kvm_modifier_profile,
                    peer_screen_width: screen.map(|(w, _)| w),
                    peer_screen_height: screen.map(|(_, h)| h),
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
