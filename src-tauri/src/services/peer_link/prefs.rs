use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

use crate::contracts::KvmPreferencesUpdate;
use crate::error::{AppError, ErrorCode};

pub(super) const PREFS_FILE: &str = "peer_link_prefs.json";

pub(crate) fn peer_rt() -> Result<&'static tokio::runtime::Runtime, AppError> {
    static RT: OnceLock<Option<tokio::runtime::Runtime>> = OnceLock::new();
    RT.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(4)
            .thread_name("aiter-peer-rt")
            .enable_all()
            .build()
            .ok()
    })
    .as_ref()
    .ok_or_else(|| AppError::new(ErrorCode::InternalError, "Peer Link runtime init failed"))
}

fn default_edge_dwell_ms() -> u16 {
    40
}

fn default_true() -> bool {
    true
}

fn default_scroll_scale_percent() -> u16 {
    100
}

#[allow(clippy::struct_excessive_bools)]
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PeerLinkPrefs {
    #[serde(default)]
    pub(super) enabled: bool,
    #[serde(default)]
    pub(super) protected_corners: Vec<crate::contracts::KvmCorner>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) node_id: Option<String>,
    #[serde(default = "default_edge_dwell_ms")]
    pub(super) edge_dwell_ms: u16,
    #[serde(default)]
    pub(super) high_latency_mode: bool,
    #[serde(default = "default_true")]
    pub(super) auto_clipboard_sync: bool,
    #[serde(default = "default_true")]
    pub(super) clipboard_include_image: bool,
    #[serde(default)]
    pub(super) scroll_reverse: bool,
    #[serde(default = "default_scroll_scale_percent")]
    pub(super) scroll_scale_percent: u16,
}

impl Default for PeerLinkPrefs {
    fn default() -> Self {
        Self {
            enabled: false,
            protected_corners: Vec::new(),
            node_id: None,
            edge_dwell_ms: default_edge_dwell_ms(),
            high_latency_mode: false,
            auto_clipboard_sync: true,
            clipboard_include_image: true,
            scroll_reverse: false,
            scroll_scale_percent: default_scroll_scale_percent(),
        }
    }
}

#[allow(clippy::struct_excessive_bools)]
#[derive(Clone, Copy)]
pub(super) struct KvmPreferences {
    pub(super) revision: u32,
    pub(super) edge_dwell_ms: u16,
    pub(super) high_latency_mode: bool,
    pub(super) auto_clipboard_sync: bool,
    pub(super) clipboard_include_image: bool,
    pub(super) scroll_reverse: bool,
    pub(super) scroll_scale_percent: u16,
}

impl Default for KvmPreferences {
    fn default() -> Self {
        let prefs = PeerLinkPrefs::default();
        Self {
            revision: 0,
            edge_dwell_ms: prefs.edge_dwell_ms,
            high_latency_mode: prefs.high_latency_mode,
            auto_clipboard_sync: prefs.auto_clipboard_sync,
            clipboard_include_image: prefs.clipboard_include_image,
            scroll_reverse: prefs.scroll_reverse,
            scroll_scale_percent: prefs.scroll_scale_percent,
        }
    }
}

impl KvmPreferences {
    pub(super) fn apply(&mut self, patch: &KvmPreferencesUpdate) {
        self.edge_dwell_ms = patch
            .edge_dwell_ms
            .map_or(self.edge_dwell_ms, |ms| ms.min(500));
        self.high_latency_mode = patch.high_latency_mode.unwrap_or(self.high_latency_mode);
        self.auto_clipboard_sync = patch
            .auto_clipboard_sync
            .unwrap_or(self.auto_clipboard_sync);
        self.clipboard_include_image = patch
            .clipboard_include_image
            .unwrap_or(self.clipboard_include_image);
        self.scroll_reverse = patch.scroll_reverse.unwrap_or(self.scroll_reverse);
        self.scroll_scale_percent = patch
            .scroll_scale_percent
            .map_or(self.scroll_scale_percent, |pct| pct.clamp(25, 300));
        self.revision = self.revision.saturating_add(1);
    }
}
