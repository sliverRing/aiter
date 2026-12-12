//! Inbound QUIC Beam stream receiver: chunked `.part` files, resume offsets, and progress.

use std::fs;
use std::path::Path;
use std::sync::Arc;

use quinn::{RecvStream, SendStream};

use crate::contracts::PeerBeamDirection;
use crate::error::{AppError, ErrorCode};
use crate::services::peer_link::PeerLinkService;

use super::store::{
    apply_clipboard_bundle, materialize_inbound_file, materialize_inbound_parts, stage_part_path,
    InboundStoreOptions, MaterializedInbound, IN_MEMORY_THRESHOLD,
};
use super::stream::{open_part, receive_into_file};
use super::transfers::ProgressReporter;
use super::wire::{
    acknowledge, read_header, read_memory_parts, reason_of, too_large, write_offset, BeamHeader,
    BeamSource, MAX_BEAM_BYTES, MAX_CLIPBOARD_BYTES,
};
use super::ClipBundle;

/// Handles an accepted `STREAM_TAG_BEAM` bidirectional stream.
pub(crate) async fn handle_stream(
    svc: &Arc<PeerLinkService>,
    peer_id: String,
    connection: usize,
    mut send: SendStream,
    mut recv: RecvStream,
) {
    // Capture the clipboard departure counter before reading so an in-flight
    // clipboard frame is rejected if the user crosses out in the meantime.
    let clipboard = svc
        .clipboard_session(&peer_id, connection)
        .map(|(grant, sync)| {
            let departure = sync.last_departure();
            (grant, sync, departure)
        });

    let Ok(header) = read_header(&mut recv).await else {
        acknowledge(&mut send, &mut recv, false).await;
        return;
    };

    let Some(rec) = svc.trust_store.verified_record(&peer_id) else {
        acknowledge(&mut send, &mut recv, false).await;
        return;
    };

    if header.auto_clipboard {
        let ok = handle_auto_clipboard(svc, &header, clipboard, &mut recv).await;
        acknowledge(&mut send, &mut recv, ok).await;
        return;
    }

    let total = header.total();
    let mut reporter = (!header.auto_clipboard).then(|| {
        ProgressReporter::new(
            Arc::clone(&svc.sink),
            header.id.clone(),
            peer_id.clone(),
            PeerBeamDirection::Incoming,
            header.title.clone(),
            total,
        )
    });

    let outcome = receive_manual(
        svc,
        &peer_id,
        &rec.display_name,
        rec.scope,
        &header,
        &mut send,
        &mut recv,
        reporter.as_mut(),
    )
    .await;

    let ok = outcome.is_ok();
    if let Some(ref mut rep) = reporter {
        rep.finish(outcome.as_ref().map(|_| ()));
    }
    acknowledge(&mut send, &mut recv, ok).await;

    if let Ok(mat) = outcome {
        svc.record_inbound_beam(&mat.item, mat.held, mat.full_text);
        svc.sink.on_beam_received(mat.item);
        let svc_clone = Arc::clone(svc);
        let _ = tokio::task::spawn_blocking(move || svc_clone.notify_state_changed()).await;
    }
}

async fn handle_auto_clipboard(
    svc: &PeerLinkService,
    header: &BeamHeader,
    clipboard: Option<(
        Arc<crate::services::peer_link::kvm_coordinator::InputPeer>,
        Arc<crate::services::peer_link::clipboard_sync::ClipboardSync>,
        u64,
    )>,
    recv: &mut RecvStream,
) -> bool {
    if header.total() > MAX_CLIPBOARD_BYTES {
        return false;
    }
    let Some((grant, sync, departure)) = clipboard else {
        return false;
    };
    let Ok(parts) = read_memory_parts(recv, header).await else {
        return false;
    };
    let Ok(bundle) = ClipBundle::from_wire(header, parts) else {
        return false;
    };
    let kvm = Arc::clone(&svc.kvm);
    sync.receive(grant, recv.id().index(), departure, bundle, move |bundle| {
        kvm.clipboard_options().filter_incoming(bundle)?;
        apply_clipboard_bundle(bundle)
    })
    .await
    .is_ok()
}

/// Clipboard bodies are bounded and must keep their individual format boundaries.
pub(super) fn stream_to_file(header: &BeamHeader) -> bool {
    header.source == BeamSource::File
        || (header.source == BeamSource::Text && header.total() > IN_MEMORY_THRESHOLD as u64)
}

#[allow(clippy::too_many_arguments)]
async fn receive_manual(
    _svc: &Arc<PeerLinkService>,
    peer_id: &str,
    peer_name: &str,
    scope: crate::contracts::PeerCapabilityScope,
    header: &BeamHeader,
    send: &mut SendStream,
    recv: &mut RecvStream,
    mut reporter: Option<&mut ProgressReporter>,
) -> Result<MaterializedInbound, AppError> {
    let total = header.total();
    if header.source != BeamSource::File && header.resumable {
        return Err(super::wire::protocol("Only files can resume"));
    }
    if header.source != BeamSource::File && total > MAX_BEAM_BYTES {
        return Err(too_large());
    }

    if !stream_to_file(header) {
        if let Some(ref mut rep) = reporter {
            rep.on_bytes(0);
        }
        let parts = read_memory_parts(recv, header).await?;
        if let Some(ref mut rep) = reporter {
            rep.on_bytes(total);
        }
        let peer_id_owned = peer_id.to_owned();
        let peer_name_owned = peer_name.to_owned();
        let header_clone = header.clone();
        return tokio::task::spawn_blocking(move || {
            materialize_inbound_parts(
                &peer_id_owned,
                &peer_name_owned,
                scope,
                &header_clone,
                parts,
                InboundStoreOptions::default(),
            )
        })
        .await
        .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?;
    }

    let part_path = stage_part_path(peer_id, header);
    let part_open_path = part_path.clone();
    let resume_limit = if header.resumable { total } else { 0 };
    let (file, start) =
        tokio::task::spawn_blocking(move || open_part(&part_open_path, resume_limit))
            .await
            .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))??;

    if header.resumable {
        write_offset(send, start).await?;
    }

    if let Some(ref mut rep) = reporter {
        rep.on_bytes(start);
    }

    let mut on_progress = |bytes: u64| {
        if let Some(ref mut rep) = reporter {
            rep.on_bytes(bytes);
        }
    };
    if let Err(err) = receive_into_file(recv, file, start, total, &mut on_progress).await {
        if reason_of(&err) == Some("beamCancelled") || !header.resumable {
            cleanup_part(&part_path);
        }
        return Err(err);
    }

    let peer_id_owned = peer_id.to_owned();
    let peer_name_owned = peer_name.to_owned();
    let header_clone = header.clone();
    let part_clone = part_path.clone();
    tokio::task::spawn_blocking(move || {
        materialize_inbound_file(
            &peer_id_owned,
            &peer_name_owned,
            scope,
            &header_clone,
            &part_clone,
            InboundStoreOptions::default(),
        )
    })
    .await
    .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?
}

fn cleanup_part(path: &Path) {
    let _ = fs::remove_file(path);
}
