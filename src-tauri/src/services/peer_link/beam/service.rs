//! Public `PeerLinkService` Beam actions (`send_beam`, `respond_beam`, `cancel_beam`, `get_beam_text`).

use std::path::PathBuf;
use std::sync::Arc;

use crate::contracts::{PeerBeamDirection, PeerBeamSendRequest, PeerLinkStatusSnapshot};
use crate::error::{AppError, ErrorCode};
use crate::services::peer_link::PeerLinkService;

use super::capture::plan_outbound;
use super::store::{accept_stored_beam, InboundStoreOptions, StoredBeam};
use super::stream::send_outbound;
use super::transfers::ProgressReporter;
use super::wire::{beam_error, reason_of};

enum TextSource {
    Inline(String),
    Memory(Vec<u8>),
    File(PathBuf),
}

impl PeerLinkService {
    pub async fn send_beam(
        self: &Arc<Self>,
        req: PeerBeamSendRequest,
    ) -> Result<PeerLinkStatusSnapshot, AppError> {
        let target_id = req.target_node_id.trim().to_ascii_lowercase();
        if self.trust_store.verified_scope(&target_id).is_none() {
            return Err(AppError::new(
                ErrorCode::PeerAuthFailed,
                "Target peer is not trusted",
            ));
        }
        let beam_id = super::capture::transfer_id(&req);
        let (_guard, mut cancel_rx) = self.beam_runtime.register(&beam_id);
        let planning_cancel = cancel_rx.clone();
        let outbound = tokio::task::spawn_blocking(move || {
            plan_outbound(&req, beam_id, &|| *planning_cancel.borrow())
        })
        .await
        .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))??;

        let total = outbound.header.total();
        let beam_id = outbound.header.id.clone();
        let title = outbound.header.title.clone();
        let mut reporter = ProgressReporter::new(
            Arc::clone(&self.sink),
            beam_id,
            target_id.clone(),
            PeerBeamDirection::Outgoing,
            title,
            total,
        );
        reporter.on_bytes(0);

        let conn = match self.ensure_peer_connected(&target_id).await {
            Ok(c) => c,
            Err(err) => {
                reporter.finish(Err(&err));
                return Err(err);
            }
        };

        let mut outcome = send_outbound(
            &conn,
            &outbound,
            &mut |bytes| reporter.on_bytes(bytes),
            &mut cancel_rx,
        )
        .await;

        // One automatic resume attempt if a resumable file stream lost its connection mid-flight.
        if let Err(ref err) = outcome {
            if outbound.header.resumable
                && reason_of(err) == Some("peerOffline")
                && !*cancel_rx.borrow()
            {
                self.remove_live_connection_if_matches(&target_id, conn.stable_id());
                if let Ok(fresh_conn) = self.ensure_peer_connected(&target_id).await {
                    outcome = send_outbound(
                        &fresh_conn,
                        &outbound,
                        &mut |bytes| reporter.on_bytes(bytes),
                        &mut cancel_rx,
                    )
                    .await;
                }
            }
        }

        reporter.finish(outcome.as_ref().copied());
        outcome?;
        Ok(self.snapshot())
    }

    pub async fn respond_beam(
        self: &Arc<Self>,
        beam_id: &str,
        accept: bool,
    ) -> Result<PeerLinkStatusSnapshot, AppError> {
        if !accept {
            let discarded_held = self
                .held_beams
                .lock()
                .ok()
                .and_then(|mut m| m.remove(beam_id));
            let discarded_text = self
                .full_texts
                .lock()
                .ok()
                .and_then(|mut m| m.remove(beam_id));
            if let Ok(mut q) = self.recent_beams.lock() {
                q.retain(|i| i.id != beam_id);
            }
            if discarded_held.is_some() || discarded_text.is_some() {
                let _ = tokio::task::spawn_blocking(move || {
                    if let Some(s) = discarded_held {
                        s.cleanup();
                    }
                    if let Some(s) = discarded_text {
                        s.cleanup();
                    }
                })
                .await;
            }
            self.notify_state_changed();
            return Ok(self.snapshot());
        }

        let item_opt = self
            .recent_beams
            .lock()
            .ok()
            .and_then(|q| q.iter().find(|i| i.id == beam_id).cloned());
        let stored_opt = self
            .held_beams
            .lock()
            .ok()
            .and_then(|mut m| m.remove(beam_id));

        if let (Some(mut item), Some(stored)) = (item_opt, stored_opt) {
            let result = tokio::task::spawn_blocking(move || {
                accept_stored_beam(&mut item, stored, InboundStoreOptions::default())
                    .map(|extra| (item, extra))
            })
            .await
            .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?;

            match result {
                Ok((updated, extra_full_text)) => {
                    if let Some(full) = extra_full_text {
                        if let Ok(mut texts) = self.full_texts.lock() {
                            texts.insert(beam_id.to_owned(), full);
                        }
                    }
                    if let Ok(mut q) = self.recent_beams.lock() {
                        if let Some(slot) = q.iter_mut().find(|i| i.id == beam_id) {
                            *slot = updated;
                        }
                    }
                }
                Err(boxed) => {
                    let (err, stored) = *boxed;
                    // Roll back so the user can retry without losing the received payload (BEAM-05).
                    if let Ok(mut m) = self.held_beams.lock() {
                        m.insert(beam_id.to_owned(), stored);
                    }
                    return Err(err);
                }
            }
        }

        self.notify_state_changed();
        Ok(self.snapshot())
    }

    pub fn cancel_beam(&self, beam_id: &str) -> Result<(), AppError> {
        self.beam_runtime.cancel(beam_id);
        Ok(())
    }

    pub async fn get_beam_text(self: &Arc<Self>, beam_id: &str) -> Result<String, AppError> {
        let source = self
            .full_texts
            .lock()
            .ok()
            .and_then(|m| extract_text_source(m.get(beam_id)))
            .or_else(|| {
                self.held_beams
                    .lock()
                    .ok()
                    .and_then(|m| extract_text_source(m.get(beam_id)))
            })
            .or_else(|| {
                self.recent_beams.lock().ok().and_then(|q| {
                    q.iter()
                        .find(|i| i.id == beam_id)
                        .and_then(|i| i.text_content.clone())
                        .map(TextSource::Inline)
                })
            })
            .ok_or_else(|| {
                beam_error(
                    ErrorCode::FsError,
                    "Beam text is no longer available",
                    "beamReadFailed",
                )
            })?;

        match source {
            TextSource::Inline(s) => Ok(s),
            TextSource::Memory(bytes) => Ok(String::from_utf8_lossy(&bytes).into_owned()),
            TextSource::File(path) => tokio::task::spawn_blocking(move || {
                let bytes = std::fs::read(&path).map_err(|e| {
                    beam_error(
                        ErrorCode::FsError,
                        &format!("Read failed: {e}"),
                        "beamReadFailed",
                    )
                })?;
                Ok(String::from_utf8_lossy(&bytes).into_owned())
            })
            .await
            .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?,
        }
    }
}

fn extract_text_source(stored: Option<&StoredBeam>) -> Option<TextSource> {
    match stored? {
        StoredBeam::Memory { bytes, .. } => Some(TextSource::Memory(bytes.clone())),
        StoredBeam::RichText(data) => Some(TextSource::File(data.text.clone())),
        StoredBeam::TempFile { path, .. } => Some(TextSource::File(path.clone())),
    }
}
