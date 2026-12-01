use std::sync::{Arc, Mutex, MutexGuard};

use quinn::Connection;
use sha2::{Digest, Sha256};
use tokio::sync::Mutex as AsyncMutex;

use super::beam::BeamWirePacket;
use super::kvm_coordinator::InputPeer;
use super::transport::deliver_beam;
use crate::contracts::PeerBeamKind;
use crate::error::{AppError, ErrorCode};

#[derive(Clone, Copy, PartialEq, Eq)]
struct Content {
    kind: PeerBeamKind,
    digest: [u8; 32],
}

impl From<&BeamWirePacket> for Content {
    fn from(packet: &BeamWirePacket) -> Self {
        Self {
            kind: packet.kind,
            digest: Sha256::digest(&packet.payload).into(),
        }
    }
}

#[derive(Default)]
struct State {
    // An incoming write also invalidates an older, still outstanding outbound acknowledgement.
    revision: u64,
    last_departure: u64,
    confirmed: Option<Content>,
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
        capture: impl FnOnce() -> Option<BeamWirePacket> + Send + 'static,
    ) -> Result<(), AppError> {
        // Only clipboard work waits here. Mouse and keyboard frames have their own stream.
        let _outgoing = self.outgoing.lock().await;
        if !grant.allowed() || self.state().revision != revision {
            return Ok(());
        }
        let sync = Arc::clone(self);
        let sample = tokio::task::spawn_blocking(move || {
            let _native = sync.native_clipboard();
            if sync.state().revision != revision {
                return None;
            }
            capture().map(|packet| (Content::from(&packet), packet))
        })
        .await
        .map_err(|e| AppError::new(ErrorCode::ClipboardError, e.to_string()))?;
        let Some((content, packet)) = sample else {
            return Ok(());
        };
        {
            let state = self.state();
            if !grant.allowed() || state.revision != revision || state.confirmed == Some(content) {
                return Ok(());
            }
        }
        deliver_beam(conn, packet).await?;
        let mut state = self.state();
        if state.revision == revision {
            state.confirmed = Some(content);
        }
        Ok(())
    }

    pub(super) async fn receive(
        self: &Arc<Self>,
        grant: Arc<InputPeer>,
        stream: u64,
        departure_at_open: u64,
        packet: BeamWirePacket,
        apply: impl FnOnce(BeamWirePacket) -> Result<(), AppError> + Send + 'static,
    ) -> Result<(), AppError> {
        let mut latest = self.incoming.lock().await;
        if latest.is_some_and(|id| id >= stream) || self.last_departure() != departure_at_open {
            return Err(superseded());
        }
        *latest = Some(stream);
        let sync = Arc::clone(self);
        tokio::task::spawn_blocking(move || {
            let content = Content::from(&packet);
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
            apply(packet)?;
            let mut state = sync.state();
            if state.last_departure != departure_at_open {
                return Err(superseded());
            }
            state.revision = state.revision.wrapping_add(1);
            state.confirmed = Some(content);
            Ok(())
        })
        .await
        .map_err(|e| AppError::new(ErrorCode::ClipboardError, e.to_string()))?
    }
}

#[cfg(test)]
mod tests;
