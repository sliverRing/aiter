//! Active Beam transfer registry (cancellation) and throttled progress reporting.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::sync::watch;

use crate::contracts::{PeerBeamDirection, PeerBeamProgress, PeerBeamTransferPhase};
use crate::error::AppError;
use crate::services::peer_link::PeerLinkEventSink;

use super::wire::reason_of;

const PROGRESS_INTERVAL: Duration = Duration::from_millis(150);

/// Tracks in-flight outbound Beam transfers so `cancel_beam` can reset their QUIC stream.
#[derive(Default)]
pub(crate) struct BeamRuntime {
    active: Mutex<HashMap<String, watch::Sender<bool>>>,
}

impl BeamRuntime {
    pub(crate) fn register(
        self: &Arc<Self>,
        beam_id: &str,
    ) -> (TransferGuard, watch::Receiver<bool>) {
        let (tx, rx) = watch::channel(false);
        if let Ok(mut map) = self.active.lock() {
            map.insert(beam_id.to_owned(), tx);
        }
        (
            TransferGuard {
                runtime: Arc::clone(self),
                beam_id: beam_id.to_owned(),
            },
            rx,
        )
    }

    pub(crate) fn cancel(&self, beam_id: &str) -> bool {
        let Ok(map) = self.active.lock() else {
            return false;
        };
        if let Some(tx) = map.get(beam_id) {
            let _ = tx.send(true);
            return true;
        }
        false
    }

    fn remove(&self, beam_id: &str) {
        if let Ok(mut map) = self.active.lock() {
            map.remove(beam_id);
        }
    }
}

pub(crate) struct TransferGuard {
    runtime: Arc<BeamRuntime>,
    beam_id: String,
}

impl Drop for TransferGuard {
    fn drop(&mut self) {
        self.runtime.remove(&self.beam_id);
    }
}

/// Emits throttled `PeerBeamProgress` snapshots (100–200ms) plus terminal phases.
pub(crate) struct ProgressReporter {
    sink: Arc<dyn PeerLinkEventSink>,
    beam_id: String,
    node_id: String,
    direction: PeerBeamDirection,
    title: String,
    total_bytes: u64,
    last_emit: Option<Instant>,
    last_bytes: u64,
}

impl ProgressReporter {
    pub(crate) fn new(
        sink: Arc<dyn PeerLinkEventSink>,
        beam_id: String,
        node_id: String,
        direction: PeerBeamDirection,
        title: String,
        total_bytes: u64,
    ) -> Self {
        Self {
            sink,
            beam_id,
            node_id,
            direction,
            title,
            total_bytes,
            last_emit: None,
            last_bytes: 0,
        }
    }

    pub(crate) fn on_bytes(&mut self, transferred: u64) {
        let clamped = transferred.min(self.total_bytes);
        let now = Instant::now();
        let should_emit = match self.last_emit {
            None => true,
            Some(prev) => {
                clamped != self.last_bytes
                    && now.saturating_duration_since(prev) >= PROGRESS_INTERVAL
            }
        };
        if !should_emit {
            return;
        }
        self.last_emit = Some(now);
        self.last_bytes = clamped;
        self.sink.on_beam_progress(&PeerBeamProgress {
            beam_id: self.beam_id.clone(),
            node_id: self.node_id.clone(),
            direction: self.direction,
            title: self.title.clone(),
            transferred_bytes: clamped,
            total_bytes: self.total_bytes,
            phase: PeerBeamTransferPhase::Transferring,
            error_reason: None,
        });
    }

    pub(crate) fn finish(&mut self, result: Result<(), &AppError>) {
        let (phase, transferred_bytes, error_reason) = match result {
            Ok(()) => (PeerBeamTransferPhase::Completed, self.total_bytes, None),
            Err(err) => {
                let reason = reason_of(err).map(str::to_owned);
                let phase = if reason.as_deref() == Some("beamCancelled") {
                    PeerBeamTransferPhase::Cancelled
                } else {
                    PeerBeamTransferPhase::Failed
                };
                (phase, self.last_bytes, reason)
            }
        };
        self.sink.on_beam_progress(&PeerBeamProgress {
            beam_id: self.beam_id.clone(),
            node_id: self.node_id.clone(),
            direction: self.direction,
            title: self.title.clone(),
            transferred_bytes,
            total_bytes: self.total_bytes,
            phase,
            error_reason,
        });
    }
}
