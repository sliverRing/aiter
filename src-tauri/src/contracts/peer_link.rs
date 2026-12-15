use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum PeerCapabilityScope {
    DropOnly,
    SharedPane,
    OwnDevice,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum PeerRouteKind {
    LanDirect,
    VirtualMesh,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum KvmEdgeSide {
    Left,
    Right,
    Top,
    Bottom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum KvmCorner {
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum KvmModifierProfile {
    Native,
    MacIntuition,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum PeerPairingDirection {
    Incoming,
    Outgoing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum PeerPairingPhase {
    AwaitingPin,
    AwaitingConfirm,
    Completed,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum PeerBeamKind {
    Text,
    ImagePng,
    File,
}

/// Link health of a trusted peer as seen by this node.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum PeerConnectionState {
    /// Not connected and no dial in flight.
    Offline,
    /// First dial in flight.
    Connecting,
    /// Connected with a smoothed RTT good enough for KVM.
    Live,
    /// Connected, but smoothed RTT is above the KVM threshold.
    Degraded,
    /// Lost a previous live connection and is dialing again.
    Reconnecting,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum PeerBeamDirection {
    Outgoing,
    Incoming,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum PeerBeamTransferPhase {
    Transferring,
    Completed,
    Failed,
    Cancelled,
}

/// Throttled (100–200ms) progress event for one beam transfer.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PeerBeamProgress {
    pub beam_id: String,
    pub node_id: String,
    pub direction: PeerBeamDirection,
    pub title: String,
    #[ts(type = "number")]
    pub transferred_bytes: u64,
    #[ts(type = "number")]
    pub total_bytes: u64,
    pub phase: PeerBeamTransferPhase,
    /// Stable i18n reason key on failure (e.g. `beamTooLarge`, `peerOffline`).
    pub error_reason: Option<String>,
}

/// Why the native KVM helper cannot capture or inject input right now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum KvmCaptureIssue {
    EventTapUnavailable,
    InputHookUnavailable,
    SecureInputActive,
    ElevatedWindowBlocked,
    InputMonitoringMissing,
    PostEventMissing,
    DaemonCrashed,
    WaylandPortalUnavailable,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DiscoveredPeer {
    pub node_id: String,
    pub short_id: String,
    pub display_name: String,
    pub platform: String,
    pub addresses: Vec<String>,
    pub quic_port: u16,
    pub route_kind: PeerRouteKind,
    #[ts(type = "number")]
    pub last_seen_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TrustedPeerInfo {
    pub node_id: String,
    pub short_id: String,
    pub display_name: String,
    pub platform: String,
    pub scope: PeerCapabilityScope,
    pub last_addr: Option<String>,
    pub connected: bool,
    pub connection_state: PeerConnectionState,
    pub rtt_ms: Option<u32>,
    pub kvm_edge: Option<KvmEdgeSide>,
    pub kvm_offset: i16,
    pub kvm_modifier_profile: KvmModifierProfile,
    pub kvm_screen_available: bool,
    pub peer_screen_width: Option<u32>,
    pub peer_screen_height: Option<u32>,
    pub signature_valid: bool,
    pub trusted_at: String,
    pub expires_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PairingSessionView {
    pub session_id: String,
    pub requested_scope: Option<PeerCapabilityScope>,
    pub peer_node_id: String,
    pub peer_short_id: String,
    pub peer_name: String,
    pub peer_platform: String,
    pub peer_addr: String,
    pub direction: PeerPairingDirection,
    pub phase: PeerPairingPhase,
    pub pin_code: Option<String>,
    pub sas_code: Option<String>,
    #[ts(type = "number")]
    pub expires_at_ms: i64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PeerBeamItem {
    pub id: String,
    pub from_node_id: String,
    pub from_name: String,
    pub kind: PeerBeamKind,
    pub title: String,
    /// Preview only (≤ 4 KiB). Fetch the full text with `peer_link_get_beam_text`.
    pub text_content: Option<String>,
    pub text_truncated: bool,
    #[ts(type = "number")]
    pub byte_len: u64,
    pub saved_path: Option<String>,
    pub pending_accept: bool,
    #[ts(type = "number")]
    pub created_at_ms: i64,
}

#[allow(clippy::struct_excessive_bools)]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PeerKvmStatus {
    pub supported: bool,
    pub accessibility_granted: bool,
    pub listen_event_granted: bool,
    pub post_event_granted: bool,
    pub enabled: bool,
    pub daemon_running: bool,
    pub backend_kind: String,
    pub datagram_fallback_active: bool,
    pub active_target_node_id: Option<String>,
    pub active_target_name: Option<String>,
    pub cursor_locked: bool,
    pub protected_corners: Vec<KvmCorner>,
    pub local_screen_width: u32,
    pub local_screen_height: u32,
    pub capture_issue: Option<KvmCaptureIssue>,
    pub prefs_revision: u32,
    pub edge_dwell_ms: u16,
    pub high_latency_mode: bool,
    pub auto_clipboard_sync: bool,
    pub clipboard_include_image: bool,
    pub scroll_reverse: bool,
    pub scroll_scale_percent: u16,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KvmPreferencesUpdate {
    #[serde(default)]
    pub edge_dwell_ms: Option<u16>,
    #[serde(default)]
    pub high_latency_mode: Option<bool>,
    #[serde(default)]
    pub auto_clipboard_sync: Option<bool>,
    #[serde(default)]
    pub clipboard_include_image: Option<bool>,
    #[serde(default)]
    pub scroll_reverse: Option<bool>,
    #[serde(default)]
    pub scroll_scale_percent: Option<u16>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PeerLinkStatusSnapshot {
    // The installer could not register the inbound rule. Not a live reachability test.
    pub firewall_setup_failed: bool,
    pub enabled: bool,
    pub node_id: String,
    pub short_id: String,
    pub display_name: String,
    pub platform: String,
    pub quic_port: u16,
    pub local_ips: Vec<String>,
    pub quick_connect_code: Option<String>,
    pub discovered_peers: Vec<DiscoveredPeer>,
    pub trusted_peers: Vec<TrustedPeerInfo>,
    pub active_pairing: Option<PairingSessionView>,
    pub recent_beams: Vec<PeerBeamItem>,
    pub kvm: PeerKvmStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PeerGrantUpdateRequest {
    pub node_id: String,
    pub scope: PeerCapabilityScope,
    pub kvm_edge: Option<KvmEdgeSide>,
    #[serde(default)]
    pub kvm_offset: i16,
    pub kvm_modifier_profile: KvmModifierProfile,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PeerBeamSendRequest {
    pub target_node_id: String,
    pub text: Option<String>,
    pub file_path: Option<String>,
    pub from_clipboard: bool,
    /// Frontend-generated id so progress events can be matched before the call returns.
    #[serde(default)]
    pub client_beam_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PeerLatencyUpdate {
    pub node_id: String,
    pub rtt_ms: u32,
}
