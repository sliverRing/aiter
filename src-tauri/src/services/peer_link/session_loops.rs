use std::sync::Arc;
use std::time::{Duration, Instant};

use quinn::{Connection, RecvStream, SendStream};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::contracts::PeerCapabilityScope;

use super::beam::materialize_inbound_beam;
use super::kvm_coordinator::KvmOutboundSink;
use super::kvm_wire::{opposite_edge, KvmControlFrame};
use super::pairing::{
    finish_spake2_and_sas, is_lan_or_mesh_ip, sign_pairing_proof, start_spake2_symmetric,
    verify_pairing_proof, PairDecisionWire, PairFinishWire, PairHelloWire, PairReplyWire,
    DIRECT_KNOCK_PIN,
};
use super::transport::{
    acknowledge_beam, extract_peer_node_id, open_tagged_bi, open_tagged_uni, read_beam,
    read_json_frame, write_json_frame, PresenceHelloWire, STREAM_TAG_BEAM, STREAM_TAG_KVM_CTRL,
    STREAM_TAG_PAIRING, STREAM_TAG_PING, STREAM_TAG_PRESENCE,
};
use super::PeerLinkService;

pub fn spawn_inbound_connection_router(svc: Arc<PeerLinkService>, conn: Connection) {
    tokio::spawn(async move {
        let Some(peer_id) = extract_peer_node_id(&conn) else {
            conn.close(1_u32.into(), b"invalid-cert");
            return;
        };
        let norm_id = peer_id.to_ascii_lowercase();
        if svc.trust_store.verified_scope(&norm_id).is_some() {
            svc.trust_store
                .update_last_addr(&norm_id, &conn.remote_address().to_string());
            activate_trusted_session(svc, norm_id, conn, None).await;
            return;
        }
        // Untrusted peer admitted only during active PIN window: allow ONLY pairing stream.
        if let Ok(Ok((send, mut recv))) =
            tokio::time::timeout(Duration::from_secs(6), conn.accept_bi()).await
        {
            if recv.read_u8().await.ok() == Some(STREAM_TAG_PAIRING) {
                handle_inbound_pairing_stream(svc, norm_id, conn, send, recv).await;
                return;
            }
        }
        conn.close(2_u32.into(), b"untrusted");
    });
}

#[allow(clippy::too_many_lines)]
async fn handle_inbound_pairing_stream(
    svc: Arc<PeerLinkService>,
    peer_id: String,
    conn: Connection,
    mut send: SendStream,
    mut recv: RecvStream,
) {
    let remote_addr = conn.remote_address();
    let Ok(identity) = svc.identity.signer() else {
        return;
    };
    if svc.pairing.check_ip_rate_limit(remote_addr.ip()).is_err() {
        let _ = write_json_frame(
            &mut send,
            &PairReplyWire {
                accepted_hello: false,
                node_id: identity.node_id.clone(),
                display_name: svc.display_name.clone(),
                platform: svc.platform.clone(),
                spake_msg_b64: String::new(),
                proof_sig_b64: String::new(),
                error: Some("Rate limited".to_string()),
            },
        )
        .await;
        conn.close(3_u32.into(), b"rate-limited");
        return;
    }
    let pin = if let Some(explicit_pin) = svc.pairing.peek_valid_inbound_pin() {
        explicit_pin
    } else if is_lan_or_mesh_ip(remote_addr.ip()) && svc.pairing.can_accept_direct_knock() {
        DIRECT_KNOCK_PIN.to_string()
    } else {
        conn.close(4_u32.into(), b"no-pin");
        return;
    };
    let Ok(hello) = read_json_frame::<PairHelloWire>(&mut recv).await else {
        conn.close(5_u32.into(), b"bad-hello");
        return;
    };
    if !hello.node_id.eq_ignore_ascii_case(&peer_id) {
        conn.close(6_u32.into(), b"id-mismatch");
        return;
    }

    let (spake_state, out_msg_b64) = start_spake2_symmetric(&pin);
    let Ok((transcript, sas)) = finish_spake2_and_sas(
        spake_state,
        &hello.spake_msg_b64,
        &peer_id,
        &identity.node_id,
    ) else {
        svc.pairing.record_pin_failure(remote_addr.ip());
        conn.close(7_u32.into(), b"spake-fail");
        return;
    };

    let reply = PairReplyWire {
        accepted_hello: true,
        node_id: identity.node_id.clone(),
        display_name: svc.display_name.clone(),
        platform: svc.platform.clone(),
        spake_msg_b64: out_msg_b64,
        proof_sig_b64: sign_pairing_proof(identity, &transcript, "responder"),
        error: None,
    };
    if write_json_frame(&mut send, &reply).await.is_err() {
        return;
    }

    let Ok(finish) = read_json_frame::<PairFinishWire>(&mut recv).await else {
        svc.pairing.record_pin_failure(remote_addr.ip());
        svc.notify_state_changed();
        return;
    };
    if !verify_pairing_proof(&peer_id, &transcript, "initiator", &finish.proof_sig_b64) {
        svc.pairing.record_pin_failure(remote_addr.ip());
        let _ = svc.history.record_peer_audit(
            &peer_id,
            &hello.display_name,
            "pairing_pin_failed",
            "Invalid SPAKE2 PIN proof",
            Some(&remote_addr.to_string()),
        );
        svc.notify_state_changed();
        conn.close(8_u32.into(), b"bad-pin");
        return;
    }

    let requested = hello
        .requested_scope
        .unwrap_or(PeerCapabilityScope::DropOnly);
    let Some((session_id, rx)) = svc.register_inbound_confirm(
        &peer_id,
        &hello.display_name,
        &hello.platform,
        &remote_addr.to_string(),
        &sas,
        requested,
    ) else {
        conn.close(9_u32.into(), b"confirmation-busy");
        return;
    };
    let decision = tokio::select! {
        result = tokio::time::timeout(Duration::from_secs(60), rx) => result.ok().and_then(Result::ok).flatten(),
        _ = conn.closed() => None,
    };
    let mut pairing = None;
    let mut failed = false;
    if let Some(approval) = decision {
        let scope = approval.scope.min(requested);
        let mirrored = if scope == PeerCapabilityScope::OwnDevice {
            hello.proposed_edge.map(opposite_edge)
        } else {
            None
        };
        let stored = svc.trust_store.upsert_signed_grant(
            &peer_id,
            &hello.display_name,
            &hello.platform,
            scope,
            Some(remote_addr.to_string()),
            mirrored,
        );
        match stored {
            Ok(record) => pairing = Some((approval, record)),
            Err(e) => {
                failed = true;
                let _ = approval.receipt.send(Err(crate::error::AppError::new(
                    crate::error::ErrorCode::PeerPairingIncomplete,
                    e.to_string(),
                )));
            }
        }
    }
    let delivered = tokio::time::timeout(
        Duration::from_secs(6),
        write_json_frame(
            &mut send,
            &PairDecisionWire {
                approved: pairing.is_some(),
                failed,
                granted_scope: pairing.as_ref().map(|(_, record)| record.scope),
            },
        ),
    )
    .await
    .is_ok_and(|res| res.is_ok())
        && send.finish().is_ok();
    svc.pairing.finish_session(&session_id);
    svc.notify_state_changed();
    let Some((approval, record)) = pairing else {
        return;
    };
    if !delivered {
        let _ = svc.trust_store.discard_undelivered_grant(&record);
        let _ = approval.receipt.send(Err(crate::error::AppError::new(
            crate::error::ErrorCode::PeerPairingIncomplete,
            "Connection closed",
        )));
        return;
    }
    let _ = approval.receipt.send(Ok(()));
    let pairing = (approval.window, record.scope);
    let _ = svc.history.record_peer_audit(
        &peer_id,
        &hello.display_name,
        "peer_paired_inbound",
        &format!("SAS {sas}"),
        Some(&remote_addr.to_string()),
    );
    activate_trusted_session(svc, peer_id, conn, Some(pairing)).await;
}

pub async fn activate_trusted_session(
    svc: Arc<PeerLinkService>,
    peer_id: String,
    conn: Connection,
    pairing: Option<(String, PeerCapabilityScope)>,
) {
    let Ok(identity) = svc.identity.signer() else {
        return;
    };
    svc.remember_paired_window(&peer_id, pairing);
    let conn_id = conn.stable_id();
    svc.insert_live_connection(&peer_id, conn.clone());
    svc.send_kvm_screen(&peer_id);

    let (screen_width, screen_height) = svc.kvm.local_screen_size();
    if let Ok(mut uni) = open_tagged_uni(&conn, STREAM_TAG_PRESENCE).await {
        let _ = write_json_frame(
            &mut uni,
            &PresenceHelloWire {
                node_id: identity.node_id.clone(),
                display_name: svc.display_name.clone(),
                platform: svc.platform.clone(),
                screen_width,
                screen_height,
            },
        )
        .await;
        let _ = uni.finish();
    }

    svc.notify_state_changed();

    let dgram_svc = Arc::clone(&svc);
    let dgram_peer = peer_id.clone();
    let dgram_conn = conn.clone();
    tokio::spawn(async move {
        while let Ok(bytes) = dgram_conn.read_datagram().await {
            if let Some(pointer) = super::kvm_wire::PointerSample::decode(&bytes) {
                dgram_svc
                    .kvm
                    .handle_remote_datagram(&dgram_peer, conn_id, pointer);
            }
        }
    });

    let uni_svc = Arc::clone(&svc);
    let uni_peer = peer_id.clone();
    let uni_conn = conn.clone();
    tokio::spawn(async move {
        while let Ok(mut recv) = uni_conn.accept_uni().await {
            let Ok(tag) = recv.read_u8().await else {
                continue;
            };
            let s = Arc::clone(&uni_svc);
            let p = uni_peer.clone();
            tokio::spawn(async move {
                handle_inbound_uni_stream(s, p, conn_id, tag, recv).await;
            });
        }
    });

    let bi_svc = Arc::clone(&svc);
    let bi_peer = peer_id.clone();
    let bi_conn = conn.clone();
    tokio::spawn(async move {
        while let Ok((send, mut recv)) = bi_conn.accept_bi().await {
            let Ok(tag) = recv.read_u8().await else {
                continue;
            };
            let s = Arc::clone(&bi_svc);
            let p = bi_peer.clone();
            tokio::spawn(async move {
                handle_inbound_bi_stream(s, p, conn_id, tag, send, recv).await;
            });
        }
    });

    let mut ping_tick = tokio::time::interval(Duration::from_millis(2500));
    loop {
        tokio::select! {
            _ = conn.closed() => break,
            _ = ping_tick.tick() => {}
        }
        if conn.close_reason().is_some() {
            break;
        }
        if measure_peer_rtt(&svc, &peer_id, &conn).await.is_err() {
            break;
        }
        if cfg!(target_os = "macos")
            && !svc.kvm.status().accessibility_granted
            && svc.has_live_own_device()
        {
            svc.refresh_kvm_targets();
        }
    }

    conn.close(0_u32.into(), b"session-ended");
    svc.remove_live_connection_if_matches(&peer_id, conn_id);
    svc.refresh_kvm_targets();
    svc.notify_state_changed();
}

async fn measure_peer_rtt(
    svc: &PeerLinkService,
    peer_id: &str,
    conn: &Connection,
) -> Result<u32, ()> {
    let start = Instant::now();
    let (mut send, mut recv) = open_tagged_bi(conn, STREAM_TAG_PING)
        .await
        .map_err(|_| ())?;
    send.write_u8(0xA5).await.map_err(|_| ())?;
    let _ = send.finish();
    let echo = tokio::time::timeout(Duration::from_millis(1800), recv.read_u8())
        .await
        .map_err(|_| ())?
        .map_err(|_| ())?;
    if echo != 0x5A {
        return Err(());
    }
    let ms = u32::try_from(start.elapsed().as_millis()).unwrap_or(999);
    svc.update_live_rtt(peer_id, conn.stable_id(), ms);
    Ok(ms)
}

async fn handle_inbound_uni_stream(
    svc: Arc<PeerLinkService>,
    peer_id: String,
    conn_id: usize,
    tag: u8,
    mut recv: RecvStream,
) {
    match tag {
        STREAM_TAG_PRESENCE => {
            if let Ok(hello) = read_json_frame::<PresenceHelloWire>(&mut recv).await {
                svc.update_peer_screen_size(
                    &peer_id,
                    conn_id,
                    hello.screen_width,
                    hello.screen_height,
                );
            }
        }
        STREAM_TAG_KVM_CTRL => {
            let weak_sink = svc.as_kvm_weak_sink();
            while let Ok(frame) = read_json_frame::<KvmControlFrame>(&mut recv).await {
                let Some(input) = svc.input_peer(&peer_id).filter(|p| p.connection == conn_id)
                else {
                    return;
                };
                if matches!(frame, KvmControlFrame::ScreenUnavailable) {
                    svc.remote_input_unavailable(&input);
                    continue;
                }
                if !input.allowed()
                    || (matches!(frame, KvmControlFrame::ScreenEnter { .. })
                        && !svc.accepts_input_from(&input))
                {
                    if let KvmControlFrame::ScreenEnter { pointer, .. } = frame {
                        svc.on_master_control(
                            &input,
                            KvmControlFrame::CaptureRejected {
                                capture: pointer.capture,
                            },
                        );
                    }
                    continue;
                }
                if let KvmControlFrame::ScreenConfig { screen } = frame {
                    svc.receive_kvm_screen(&peer_id, conn_id, screen);
                    continue;
                }
                if let KvmControlFrame::SyncTopology {
                    sender_places_receiver_at,
                    sender_offset,
                } = frame
                {
                    let mirrored = sender_places_receiver_at.map(opposite_edge);
                    if svc
                        .trust_store
                        .apply_remote_topology(&peer_id, mirrored, sender_offset.saturating_neg())
                        .unwrap_or(false)
                    {
                        svc.refresh_kvm_targets();
                        svc.notify_state_changed();
                    }
                    continue;
                }
                svc.kvm.handle_remote_control(&input, frame, &weak_sink);
            }
        }
        _ => {}
    }
}

async fn handle_inbound_bi_stream(
    svc: Arc<PeerLinkService>,
    peer_id: String,
    connection: usize,
    tag: u8,
    mut send: SendStream,
    mut recv: RecvStream,
) {
    match tag {
        STREAM_TAG_PING => {
            if recv.read_u8().await.is_ok() {
                let _ = send.write_u8(0x5A).await;
                let _ = send.finish();
            }
        }
        STREAM_TAG_BEAM => {
            let receipt = receive_beam(&svc, peer_id, connection, &mut recv).await;
            acknowledge_beam(&mut send, receipt.is_ok()).await;
            if let Ok(Some(item)) = receipt {
                svc.sink.on_beam_received(item);
                let _ = tokio::task::spawn_blocking(move || svc.notify_state_changed()).await;
            }
        }
        _ => {}
    }
}

async fn receive_beam(
    svc: &PeerLinkService,
    peer_id: String,
    connection: usize,
    recv: &mut RecvStream,
) -> Result<Option<crate::contracts::PeerBeamItem>, crate::error::AppError> {
    use crate::error::{AppError, ErrorCode};
    let clipboard = svc
        .clipboard_session(&peer_id, connection)
        .map(|(grant, sync)| {
            let departure = sync.last_departure();
            (grant, sync, departure)
        });
    let packet = read_beam(recv).await?;
    let rec = svc
        .trust_store
        .verified_record(&peer_id)
        .ok_or_else(|| AppError::new(ErrorCode::PeerAuthFailed, "Untrusted Beam sender"))?;
    if packet.auto_clipboard {
        let (grant, sync, departure) = clipboard
            .ok_or_else(|| AppError::new(ErrorCode::PeerAuthFailed, "No active clipboard grant"))?;
        return sync
            .receive(grant, recv.id().index(), departure, packet, move |pkt| {
                materialize_inbound_beam(&peer_id, &rec.display_name, rec.scope, pkt).map(|_| ())
            })
            .await
            .map(|()| None);
    }
    let (item, held) = tokio::task::spawn_blocking(move || {
        materialize_inbound_beam(&peer_id, &rec.display_name, rec.scope, packet)
    })
    .await
    .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))??;
    svc.record_inbound_beam(&item, held);
    Ok(Some(item))
}
