use std::sync::{Arc, Mutex, MutexGuard};

use quinn::Connection;
use tokio::sync::{watch, Mutex as AsyncMutex};

use super::beam::stream::{send_outbound, BeamBody, Outbound};
use super::beam::{CaptureResult, ClipBundle};
use super::kvm_coordinator::InputPeer;
use crate::contracts::PeerBeamKind;
use crate::error::{AppError, ErrorCode};

#[derive(Clone, Copy, PartialEq, Eq)]
struct Content {
    kind: PeerBeamKind,
    digest: [u8; 32],
}

impl From<&ClipBundle> for Content {
    fn from(bundle: &ClipBundle) -> Self {
        Self {
            kind: bundle.kind(),
            digest: bundle.digest,
        }
    }
}

#[derive(Default)]
struct State {
    // An incoming write also invalidates an older, still outstanding outbound acknowledgement.
    revision: u64,
    last_departure: u64,
    confirmed: Option<Content>,
    last_token: Option<u64>,
}

fn superseded() -> AppError {
    AppError::new(ErrorCode::ClipboardError, "Clipboard handoff superseded")
}

/// A new connection or input grant starts with no knowledge of the other clipboard.
#[derive(Default)]
pub(super) struct ClipboardSync {
    state: Mutex<State>,
    native: Mutex<()>,
    outgoing: AsyncMutex<()>,
    incoming: AsyncMutex<Option<u64>>,
}

impl ClipboardSync {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn native_clipboard(&self) -> MutexGuard<'_, ()> {
        self.native
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub(super) fn invalidate_preferences(&self) {
        let mut state = self.state();
        state.revision = state.revision.wrapping_add(1);
        state.last_departure = state.revision;
        state.last_token = None;
        state.confirmed = None;
    }

    pub(super) fn departure(&self) -> u64 {
        let mut state = self.state();
        state.revision = state.revision.wrapping_add(1);
        state.last_departure = state.revision;
        state.revision
    }

    pub(super) fn last_departure(&self) -> u64 {
        self.state().last_departure
    }

    pub(super) async fn send(
        self: &Arc<Self>,
        conn: &Connection,
        grant: &InputPeer,
        revision: u64,
        capture: impl FnOnce(Option<u64>) -> CaptureResult + Send + 'static,
    ) -> Result<(), AppError> {
        // Only clipboard work waits here. Mouse and keyboard frames have their own stream.
        let _outgoing = self.outgoing.lock().await;
        let last_token = {
            let state = self.state();
            if !grant.allowed() || state.revision != revision {
                return Ok(());
            }
            state.last_token
        };
        let sync = Arc::clone(self);
        let sampled = tokio::task::spawn_blocking(move || {
            let _native = sync.native_clipboard();
            if sync.state().revision != revision {
                return CaptureResult::Unchanged;
            }
            capture(last_token)
        })
        .await
        .map_err(|e| AppError::new(ErrorCode::ClipboardError, e.to_string()))?;

        let (bundle, token) = match sampled {
            CaptureResult::Unchanged => return Ok(()),
            CaptureResult::Skip(token) => {
                if token.is_some() {
                    let mut state = self.state();
                    if state.revision == revision {
                        state.last_token = token;
                    }
                }
                return Ok(());
            }
            CaptureResult::Ready { bundle, token } => (bundle, token),
        };

        let content = Content::from(&bundle);
        {
            let mut state = self.state();
            if !grant.allowed() || state.revision != revision || state.confirmed == Some(content) {
                if state.revision == revision && state.confirmed == Some(content) && token.is_some()
                {
                    state.last_token = token;
                }
                return Ok(());
            }
        }
        let (header, parts) = bundle.into_wire();
        let outbound = Outbound {
            header,
            body: BeamBody::Memory(parts),
        };
        let (_cancel_tx, mut cancel_rx) = watch::channel(false);
        send_outbound(conn, &outbound, &mut |_| {}, &mut cancel_rx).await?;
        let mut state = self.state();
        if state.revision == revision {
            state.confirmed = Some(content);
            if token.is_some() {
                state.last_token = token;
            }
        }
        Ok(())
    }

    pub(super) async fn receive(
        self: &Arc<Self>,
        grant: Arc<InputPeer>,
        stream: u64,
        departure_at_open: u64,
        mut bundle: ClipBundle,
        apply: impl FnOnce(&mut ClipBundle) -> Result<Option<u64>, AppError> + Send + 'static,
    ) -> Result<(), AppError> {
        let mut latest = self.incoming.lock().await;
        if latest.is_some_and(|id| id >= stream) || self.last_departure() != departure_at_open {
            return Err(superseded());
        }
        *latest = Some(stream);
        let sync = Arc::clone(self);
        tokio::task::spawn_blocking(move || {
            let _native = sync.native_clipboard();
            if !grant.allowed() {
                return Err(AppError::new(
                    ErrorCode::PeerAuthFailed,
                    "Clipboard grant ended",
                ));
            }
            if sync.last_departure() != departure_at_open {
                return Err(superseded());
            }
            let written_token = apply(&mut bundle)?;
            let content = Content::from(&bundle);
            let mut state = sync.state();
            if state.last_departure != departure_at_open {
                return Err(superseded());
            }
            state.revision = state.revision.wrapping_add(1);
            state.confirmed = Some(content);
            if written_token.is_some() {
                state.last_token = written_token;
            }
            Ok(())
        })
        .await
        .map_err(|e| AppError::new(ErrorCode::ClipboardError, e.to_string()))?
    }
}

#[cfg(test)]
mod tests;
