use std::fmt::Write as _;
use std::sync::{Arc, OnceLock};

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use ed25519_dalek::pkcs8::EncodePrivateKey;
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use rcgen::{CertificateParams, DnType, KeyPair};
use ring::rand::{SecureRandom, SystemRandom};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{ring as rustls_ring, verify_tls12_signature, verify_tls13_signature};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName, UnixTime};
use rustls::server::danger::{ClientCertVerified, ClientCertVerifier};
use rustls::{DigitallySignedStruct, DistinguishedName, Error as TlsError, SignatureScheme};

use crate::error::{AppError, ErrorCode};
use crate::services::platform::secret_store::SecretStore;

const SECRET_KEY_ID: &str = "peer-link:ed25519-root-seed-v1";
const ED25519_SPKI_PREFIX: [u8; 12] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
];
pub const ALPN_AITER_LINK: &[u8] = b"aiter-link/1";

pub(super) struct LocalIdentity {
    signer: OnceLock<NodeIdentity>,
    cached_node_id: Option<String>,
}

impl LocalIdentity {
    pub(super) fn new(cached_node_id: Option<String>) -> Self {
        Self {
            signer: OnceLock::new(),
            cached_node_id: cached_node_id.filter(|id| hex_to_bytes_32(id).is_some()),
        }
    }

    // The listener transition lock serializes initialization across all windows.
    pub(super) fn load_for_listener(
        &self,
        secrets: &dyn SecretStore,
    ) -> Result<&NodeIdentity, AppError> {
        if let Some(identity) = self.signer.get() {
            return Ok(identity);
        }
        let identity = NodeIdentity::load_or_create(secrets)
            .map_err(|e| AppError::with_param(e.code, e.message, "reason", "peerIdentityAccess"))?;
        Ok(self.signer.get_or_init(|| identity))
    }

    pub(super) fn signer(&self) -> Result<&NodeIdentity, AppError> {
        self.signer.get().ok_or_else(|| {
            AppError::with_param(
                ErrorCode::PeerLinkError,
                "Peer identity is not loaded",
                "reason",
                "peerIdentityOffline",
            )
        })
    }

    // The public ID in preferences is for offline display only.
    pub(super) fn display_node_id(&self) -> Option<&str> {
        self.signer
            .get()
            .map(|identity| identity.node_id.as_str())
            .or(self.cached_node_id.as_deref())
    }
}

#[derive(Clone)]
pub struct NodeIdentity {
    signing_key: SigningKey,
    pub node_id: String,
    pub cert_der: CertificateDer<'static>,
    pkcs8_der: Vec<u8>,
}

impl NodeIdentity {
    pub fn load_or_create(secret_store: &dyn SecretStore) -> Result<Self, AppError> {
        let seed = if let Some(encoded) = secret_store.get_secret(SECRET_KEY_ID)? {
            decode_seed(&encoded)?
        } else {
            let mut fresh = [0_u8; 32];
            SystemRandom::new()
                .fill(&mut fresh)
                .map_err(|_| AppError::new(ErrorCode::PeerLinkError, "RNG failure"))?;
            let encoded = B64.encode(fresh);
            secret_store.set_secret(SECRET_KEY_ID, &encoded)?;
            fresh
        };
        Self::from_seed(seed)
    }

    pub fn from_seed(seed: [u8; 32]) -> Result<Self, AppError> {
        let signing_key = SigningKey::from_bytes(&seed);
        let pub_bytes = signing_key.verifying_key().to_bytes();
        let node_id = bytes_to_hex(&pub_bytes);

        let pkcs8_doc = signing_key
            .to_pkcs8_der()
            .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;
        let pkcs8_vec = pkcs8_doc.as_bytes().to_vec();
        let pkcs8_ref = PrivatePkcs8KeyDer::from(pkcs8_vec.clone());
        let key_pair = KeyPair::try_from(&pkcs8_ref)
            .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;

        let mut params = CertificateParams::new(vec![format!("{node_id}.aiter.peer")])
            .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;
        params
            .distinguished_name
            .push(DnType::CommonName, node_id.clone());
        let cert = params
            .self_signed(&key_pair)
            .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;

        Ok(Self {
            signing_key,
            node_id,
            cert_der: cert.der().clone(),
            pkcs8_der: pkcs8_vec,
        })
    }

    pub fn clone_private_key_der(&self) -> PrivateKeyDer<'static> {
        PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(self.pkcs8_der.clone()))
    }

    pub fn sign_bytes(&self, message: &[u8]) -> String {
        let sig: Signature = self.signing_key.sign(message);
        B64.encode(sig.to_bytes())
    }
}

pub fn format_short_node_id(node_id: &str) -> String {
    let upper = node_id.to_ascii_uppercase();
    if upper.len() >= 8 {
        format!("{}-{}", &upper[..4], &upper[4..8])
    } else {
        upper
    }
}

pub fn bytes_to_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(out, "{b:02x}");
    }
    out
}

pub fn hex_to_bytes_32(hex: &str) -> Option<[u8; 32]> {
    if hex.len() != 64 {
        return None;
    }
    let mut out = [0_u8; 32];
    for (idx, slot) in out.iter_mut().enumerate() {
        let sub = hex.get(idx * 2..idx * 2 + 2)?;
        *slot = u8::from_str_radix(sub, 16).ok()?;
    }
    Some(out)
}

pub fn verify_node_signature(node_id_hex: &str, message: &[u8], sig_b64: &str) -> bool {
    let Some(pub_bytes) = hex_to_bytes_32(node_id_hex) else {
        return false;
    };
    let Ok(verifying_key) = VerifyingKey::from_bytes(&pub_bytes) else {
        return false;
    };
    let Ok(sig_raw) = B64.decode(sig_b64.trim()) else {
        return false;
    };
    let Ok(sig) = Signature::from_slice(&sig_raw) else {
        return false;
    };
    verifying_key.verify(message, &sig).is_ok()
}

pub fn extract_node_id_from_cert(cert: &CertificateDer<'_>) -> Option<String> {
    let raw = cert.as_ref();
    for idx in 0..raw.len().saturating_sub(ED25519_SPKI_PREFIX.len() + 32) {
        if raw.get(idx..idx + 12) == Some(&ED25519_SPKI_PREFIX) {
            let key_slice = raw.get(idx + 12..idx + 44)?;
            let mut arr = [0_u8; 32];
            arr.copy_from_slice(key_slice);
            if VerifyingKey::from_bytes(&arr).is_ok() {
                return Some(bytes_to_hex(&arr));
            }
        }
    }
    None
}

fn decode_seed(encoded: &str) -> Result<[u8; 32], AppError> {
    let raw = B64
        .decode(encoded.trim())
        .map_err(|e| AppError::new(ErrorCode::PeerLinkError, format!("Invalid seed: {e}")))?;
    raw.try_into()
        .map_err(|_| AppError::new(ErrorCode::PeerLinkError, "Invalid Ed25519 seed length"))
}

pub trait PeerAdmissionGate: Send + Sync + std::fmt::Debug {
    fn is_peer_admitted(&self, node_id: &str) -> bool;
}

#[derive(Debug)]
pub struct PeerServerCertVerifier {
    pub expected_node_id: Option<String>,
    provider: Arc<rustls::crypto::CryptoProvider>,
}

impl PeerServerCertVerifier {
    pub fn new(expected_node_id: Option<String>) -> Self {
        Self {
            expected_node_id,
            provider: Arc::new(rustls_ring::default_provider()),
        }
    }
}

impl ServerCertVerifier for PeerServerCertVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, TlsError> {
        let extracted = extract_node_id_from_cert(end_entity)
            .ok_or_else(|| TlsError::General("Missing Ed25519 SPKI in peer cert".into()))?;
        if let Some(expected) = &self.expected_node_id {
            if !expected.eq_ignore_ascii_case(&extracted) {
                return Err(TlsError::General("Peer NodeId mismatch".into()));
            }
        }
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

#[derive(Debug)]
pub struct PeerClientCertVerifier {
    gate: Arc<dyn PeerAdmissionGate>,
    provider: Arc<rustls::crypto::CryptoProvider>,
}

impl PeerClientCertVerifier {
    pub fn new(gate: Arc<dyn PeerAdmissionGate>) -> Self {
        Self {
            gate,
            provider: Arc::new(rustls_ring::default_provider()),
        }
    }
}

impl ClientCertVerifier for PeerClientCertVerifier {
    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        &[]
    }

    fn verify_client_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _now: UnixTime,
    ) -> Result<ClientCertVerified, TlsError> {
        let node_id = extract_node_id_from_cert(end_entity)
            .ok_or_else(|| TlsError::General("Missing Ed25519 SPKI in client cert".into()))?;
        if !self.gate.is_peer_admitted(&node_id) {
            return Err(TlsError::General("Silent drop: unadmitted NodeId".into()));
        }
        Ok(ClientCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}
