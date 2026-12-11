use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Mutex;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use chrono::Utc;
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use spake2::{Ed25519Group, Identity, Password, Spake2};

use crate::contracts::{PairingSessionView, PeerPairingDirection, PeerPairingPhase};
use crate::error::{AppError, ErrorCode};

use super::identity::{bytes_to_hex, verify_node_signature, NodeIdentity};

const PIN_TTL_MS: i64 = 90_000;
const MAX_PIN_ATTEMPTS: u32 = 3;
const IP_LOCKOUT_MS: i64 = 60_000;
const SPAKE2_ID: &[u8] = b"aiter-spake2-sym-v1";

pub const DIRECT_KNOCK_PIN: &str = "000000";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairHelloWire {
    pub node_id: String,
    pub display_name: String,
    pub platform: String,
    pub spake_msg_b64: String,
    #[serde(default)]
    pub requested_scope: Option<crate::contracts::PeerCapabilityScope>,
    pub proposed_edge: Option<crate::contracts::KvmEdgeSide>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairReplyWire {
    pub accepted_hello: bool,
    pub node_id: String,
    pub display_name: String,
    pub platform: String,
    pub spake_msg_b64: String,
    pub proof_sig_b64: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairFinishWire {
    pub proof_sig_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairDecisionWire {
    #[serde(default)]
    pub failed: bool,
    pub approved: bool,
    pub granted_scope: Option<crate::contracts::PeerCapabilityScope>,
}

struct IpAttemptRecord {
    failures: u32,
    locked_until_ms: i64,
}

pub struct PairingManager {
    active: Mutex<Option<PairingSessionView>>,
    inbound_pin: Mutex<Option<(String, i64, u32)>>,
    ip_limits: Mutex<HashMap<IpAddr, IpAttemptRecord>>,
}

impl Default for PairingManager {
    fn default() -> Self {
        Self::new()
    }
}

impl PairingManager {
    pub fn new() -> Self {
        Self {
            active: Mutex::new(None),
            inbound_pin: Mutex::new(None),
            ip_limits: Mutex::new(HashMap::new()),
        }
    }

    pub fn current_pin(&self) -> Option<String> {
        let now_ms = Utc::now().timestamp_millis();
        let mut guard = self.inbound_pin.lock().ok()?;
        if let Some((pin, exp, _)) = guard.as_ref() {
            if *exp > now_ms {
                return Some(format_pin_display(pin));
            }
        }
        *guard = None;
        None
    }

    pub fn open_inbound_pin_window(&self) -> Result<PairingSessionView, AppError> {
        let mut rnd = [0_u8; 4];
        SystemRandom::new()
            .fill(&mut rnd)
            .map_err(|_| AppError::new(ErrorCode::PeerLinkError, "RNG failure"))?;
        let num = u32::from_le_bytes(rnd) % 1_000_000;
        let raw_pin = format!("{num:06}");
        let exp = Utc::now().timestamp_millis() + PIN_TTL_MS;

        if let Ok(mut g) = self.inbound_pin.lock() {
            *g = Some((raw_pin.clone(), exp, 0));
        }
        let view = PairingSessionView {
            requested_scope: None,
            session_id: uuid::Uuid::new_v4().to_string(),
            peer_node_id: String::new(),
            peer_short_id: String::new(),
            peer_name: String::new(),
            peer_platform: String::new(),
            peer_addr: String::new(),
            direction: PeerPairingDirection::Incoming,
            phase: PeerPairingPhase::AwaitingPin,
            pin_code: Some(format_pin_display(&raw_pin)),
            sas_code: None,
            expires_at_ms: exp,
            error: None,
        };
        if let Ok(mut act) = self.active.lock() {
            *act = Some(view.clone());
        }
        Ok(view)
    }

    pub fn is_pairing_gate_open(&self) -> bool {
        let now_ms = Utc::now().timestamp_millis();
        self.inbound_pin
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|(_, exp, _)| *exp > now_ms))
            .unwrap_or(false)
    }

    pub fn can_accept_direct_knock(&self) -> bool {
        let now_ms = Utc::now().timestamp_millis();
        self.active.lock().ok().is_none_or(|g| match g.as_ref() {
            None => true,
            Some(v) => {
                v.phase == PeerPairingPhase::AwaitingPin
                    || v.expires_at_ms <= now_ms
                    || matches!(
                        v.phase,
                        PeerPairingPhase::Completed | PeerPairingPhase::Failed
                    )
            }
        })
    }

    pub fn peek_valid_inbound_pin(&self) -> Option<String> {
        let now_ms = Utc::now().timestamp_millis();
        let mut guard = self.inbound_pin.lock().ok()?;
        if let Some((pin, exp, _)) = guard.as_ref() {
            if *exp > now_ms {
                return Some(pin.clone());
            }
        }
        *guard = None;
        None
    }

    pub fn check_ip_rate_limit(&self, ip: IpAddr) -> Result<(), AppError> {
        let now_ms = Utc::now().timestamp_millis();
        let Ok(guard) = self.ip_limits.lock() else {
            return Ok(());
        };
        if let Some(rec) = guard.get(&ip) {
            if rec.locked_until_ms > now_ms {
                return Err(AppError::new(
                    ErrorCode::PeerRateLimited,
                    "Too many failed pairing attempts from this address",
                ));
            }
        }
        Ok(())
    }

    pub fn record_pin_failure(&self, ip: IpAddr) {
        let now_ms = Utc::now().timestamp_millis();
        if let Ok(mut guard) = self.ip_limits.lock() {
            let entry = guard.entry(ip).or_insert(IpAttemptRecord {
                failures: 0,
                locked_until_ms: 0,
            });
            entry.failures += 1;
            if entry.failures >= MAX_PIN_ATTEMPTS {
                entry.locked_until_ms = now_ms + IP_LOCKOUT_MS;
                entry.failures = 0;
            }
        }
        if let Ok(mut pin_guard) = self.inbound_pin.lock() {
            if let Some((_, _, tries)) = pin_guard.as_mut() {
                *tries += 1;
                if *tries >= MAX_PIN_ATTEMPTS {
                    *pin_guard = None;
                }
            }
        }
    }

    pub fn consume_valid_inbound_pin(&self) -> Result<String, AppError> {
        let now_ms = Utc::now().timestamp_millis();
        let mut guard = self
            .inbound_pin
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Pairing lock poisoned"))?;
        let Some((pin, exp, _)) = guard.as_ref() else {
            return Err(AppError::new(
                ErrorCode::PeerAuthFailed,
                "No active pairing code window",
            ));
        };
        if *exp <= now_ms {
            *guard = None;
            return Err(AppError::new(
                ErrorCode::PeerAuthFailed,
                "Pairing code expired",
            ));
        }
        Ok(pin.clone())
    }

    pub fn clear_session(&self) {
        if let Ok(mut g) = self.inbound_pin.lock() {
            *g = None;
        }
        if let Ok(mut a) = self.active.lock() {
            *a = None;
        }
    }

    pub fn finish_session(&self, id: &str) {
        if let Ok(mut active) = self.active.lock() {
            if active.as_ref().is_some_and(|v| v.session_id == id) {
                *active = None;
                if let Ok(mut pin) = self.inbound_pin.lock() {
                    *pin = None;
                }
            }
        }
    }

    pub fn set_active_view(&self, view: Option<PairingSessionView>) {
        if let Ok(mut guard) = self.active.lock() {
            *guard = view;
        }
    }

    pub fn active_view(&self) -> Option<PairingSessionView> {
        let now_ms = Utc::now().timestamp_millis();
        let mut guard = self.active.lock().ok()?;
        if let Some(v) = guard.as_ref() {
            if v.phase == PeerPairingPhase::AwaitingPin && v.expires_at_ms <= now_ms {
                *guard = None;
                return None;
            }
        }
        guard.clone()
    }
}

pub fn normalize_pin_digits(raw: &str) -> Result<String, AppError> {
    let digits: String = raw.chars().filter(char::is_ascii_digit).collect();
    if digits.len() != 6 {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Pairing code must be 6 digits",
        ));
    }
    Ok(digits)
}

pub const fn is_lan_or_mesh_ip(ip: IpAddr) -> bool {
    let ip = match ip {
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => IpAddr::V4(v4),
            None => IpAddr::V6(v6),
        },
        v4 @ IpAddr::V4(_) => v4,
    };
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || (o[0] == 100 && (o[1] & 0b1100_0000) == 0b0100_0000)
        }
        IpAddr::V6(v6) => v6.is_loopback() || v6.is_unique_local() || v6.is_unicast_link_local(),
    }
}

pub fn format_pin_display(six_digits: &str) -> String {
    if six_digits.len() == 6 {
        format!("{}-{}", &six_digits[..3], &six_digits[3..])
    } else {
        six_digits.to_string()
    }
}

pub fn start_spake2_symmetric(six_digit_pin: &str) -> (Spake2<Ed25519Group>, String) {
    let (state, outbound) = Spake2::<Ed25519Group>::start_symmetric(
        &Password::new(six_digit_pin.as_bytes()),
        &Identity::new(SPAKE2_ID),
    );
    (state, B64.encode(outbound))
}

pub fn finish_spake2_and_sas(
    state: Spake2<Ed25519Group>,
    peer_msg_b64: &str,
    initiator_id: &str,
    responder_id: &str,
) -> Result<([u8; 32], String), AppError> {
    let peer_bytes = B64
        .decode(peer_msg_b64.trim())
        .map_err(|_| AppError::new(ErrorCode::PeerAuthFailed, "Invalid SPAKE2 message"))?;
    let shared = state
        .finish(&peer_bytes)
        .map_err(|_| AppError::new(ErrorCode::PeerAuthFailed, "SPAKE2 key agreement failed"))?;
    let mut hasher = Sha256::new();
    hasher.update(b"aiter-spake2-transcript-v1|");
    hasher.update(&shared);
    hasher.update(b"|");
    hasher.update(initiator_id.to_ascii_lowercase().as_bytes());
    hasher.update(b"|");
    hasher.update(responder_id.to_ascii_lowercase().as_bytes());
    let digest: [u8; 32] = hasher.finalize().into();
    let sas = format!(
        "{:02X}{:02X}-{:02X}{:02X}",
        digest[0], digest[1], digest[2], digest[3]
    );
    Ok((digest, sas))
}

pub fn sign_pairing_proof(
    identity: &NodeIdentity,
    transcript_key: &[u8; 32],
    role: &str,
) -> String {
    let msg = format!(
        "aiter-pair-proof-v1|{role}|{}|{}",
        identity.node_id,
        bytes_to_hex(transcript_key)
    );
    identity.sign_bytes(msg.as_bytes())
}

pub fn verify_pairing_proof(
    peer_node_id: &str,
    transcript_key: &[u8; 32],
    role: &str,
    sig_b64: &str,
) -> bool {
    let msg = format!(
        "aiter-pair-proof-v1|{role}|{}|{}",
        peer_node_id.to_ascii_lowercase(),
        bytes_to_hex(transcript_key)
    );
    verify_node_signature(peer_node_id, msg.as_bytes(), sig_b64)
}
