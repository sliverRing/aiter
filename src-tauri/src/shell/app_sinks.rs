use std::sync::Arc;

use tauri::{Emitter, Manager};

use crate::contracts::{IdeBridgeActionEvent, PeerBeamItem, PeerLinkStatusSnapshot};
use crate::services::ide_bridge::IdeBridgeEventSink;
use crate::services::peer_link::PeerLinkEventSink;

pub(crate) struct TauriIdeBridgeSink {
    pub(crate) app: tauri::AppHandle,
}

impl IdeBridgeEventSink for TauriIdeBridgeSink {
    fn emit_action(&self, target_window_label: Option<&str>, event: IdeBridgeActionEvent) {
        let resolved = target_window_label
            .and_then(|lbl| {
                self.app
                    .get_webview_window(lbl)
                    .map(|w| w.label().to_string())
            })
            .or_else(|| {
                self.app
                    .webview_windows()
                    .values()
                    .find(|w| w.is_focused().unwrap_or(false) && !w.label().starts_with("peek-"))
                    .map(|w| w.label().to_string())
            })
            .or_else(|| {
                self.app
                    .get_webview_window("main")
                    .map(|w| w.label().to_string())
            });
        if let Some(lbl) = resolved {
            let _ = self.app.emit_to(&lbl, "ide-bridge-action", event);
        }
    }
}

pub(crate) struct TauriPeerLinkSink {
    pub(crate) app: tauri::AppHandle,
}

impl PeerLinkEventSink for TauriPeerLinkSink {
    fn on_snapshot(&self, snapshot: PeerLinkStatusSnapshot) {
        let _ = self.app.emit("peer-link-updated", snapshot);
    }

    fn on_latency(&self, node_id: &str, rtt_ms: u32) {
        let _ = self.app.emit(
            "peer-link-latency",
            crate::contracts::PeerLatencyUpdate {
                node_id: node_id.to_owned(),
                rtt_ms,
            },
        );
    }

    fn on_paired(&self, window: &str, scope: crate::contracts::PeerCapabilityScope) {
        let _ = self.app.emit_to(window, "peer-link-paired", scope);
    }

    fn on_beam_received(&self, item: PeerBeamItem) {
        let _ = self.app.emit("peer-beam-received", item);
    }

    fn on_beam_progress(&self, progress: &crate::contracts::PeerBeamProgress) {
        let _ = self.app.emit("peer-beam-progress", progress);
    }
}

pub(crate) fn make_ide_bridge_sink(app: &tauri::AppHandle) -> Arc<TauriIdeBridgeSink> {
    Arc::new(TauriIdeBridgeSink { app: app.clone() })
}

pub(crate) fn make_peer_link_sink(app: &tauri::AppHandle) -> Arc<TauriPeerLinkSink> {
    Arc::new(TauriPeerLinkSink { app: app.clone() })
}
