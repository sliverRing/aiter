use std::fs::File;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use quinn::{Connection, Endpoint};
use sha2::{Digest, Sha256};
use tokio::io::AsyncReadExt;
use tokio::sync::watch;

use super::super::super::identity::NodeIdentity;
use super::super::super::tests::OnlyPeer;
use super::super::super::transport::{
    build_quic_client_config, build_quic_server_config, STREAM_TAG_BEAM,
};
use super::super::stream::{open_part, receive_into_file, send_outbound, BeamBody, Outbound};
use super::super::ClipBundle;
use super::*;
use crate::contracts::PeerBeamKind;

type TestResult<T = ()> = Result<T, Box<dyn std::error::Error>>;

async fn quic_pair() -> TestResult<(Endpoint, Connection, Endpoint, Connection)> {
    let a = NodeIdentity::from_seed([71; 32])?;
    let b = NodeIdentity::from_seed([72; 32])?;
    let loopback = "127.0.0.1:0".parse()?;
    let server_cfg = build_quic_server_config(&b, Arc::new(OnlyPeer(a.node_id.clone())))?;
    let server = Endpoint::server(server_cfg, loopback)?;
    let client = Endpoint::client(loopback)?;
    let dial = client.connect_with(
        build_quic_client_config(&a, Some(b.node_id.clone()))?,
        server.local_addr()?,
        "peer.aiter.local",
    )?;
    let (out, inc) = tokio::join!(dial, async {
        let inc = server.accept().await.ok_or("closed")?;
        TestResult::Ok(inc.await?)
    });
    Ok((client, out?, server, inc?))
}

/// BEAM-01 / BEAM-02 proof: 49 MiB binary stream crosses QUIC without JSON inflation.
#[tokio::test]
async fn forty_nine_mib_file_streams_over_quic_loopback() -> TestResult {
    tokio::time::timeout(Duration::from_secs(30), async {
        const SIZE: usize = 49 * 1024 * 1024;
        let dir = tempfile::tempdir()?;
        let src = dir.path().join("payload-49mib.bin");
        let dst = dir.path().join("received-49mib.bin");
        let part = dir.path().join("received-49mib.part");

        let mut expected_hash = Sha256::new();
        {
            let mut file = File::create(&src)?;
            let mut block = vec![0_u8; 1024 * 1024];
            for (i, chunk_idx) in (0..49_u8).enumerate() {
                for (j, slot) in block.iter_mut().enumerate() {
                    *slot = chunk_idx.wrapping_add(u8::try_from((i + j) & 0xff).unwrap_or(0));
                }
                file.write_all(&block)?;
                expected_hash.update(&block);
            }
            file.flush()?;
        }
        let expected_digest: [u8; 32] = expected_hash.finalize().into();

        let (_c_ep, out_conn, _s_ep, in_conn) = quic_pair().await?;
        let outbound = Outbound {
            header: BeamHeader {
                id: "beam-49mib".to_owned(),
                kind: PeerBeamKind::File,
                title: "payload-49mib.bin".to_owned(),
                auto_clipboard: false,
                source: BeamSource::File,
                parts: vec![WirePart {
                    format: PartFormat::Bytes,
                    len: SIZE as u64,
                }],
                resumable: true,
                digest: None,
                mime: None,
            },
            body: BeamBody::File(src),
        };

        let progress_seen = Arc::new(Mutex::new(Vec::<u64>::new()));
        let progress_tx = Arc::clone(&progress_seen);
        let (_cancel_tx, mut cancel_rx) = watch::channel(false);

        let sender_task = async {
            send_outbound(
                &out_conn,
                &outbound,
                &mut |bytes| {
                    if let Ok(mut v) = progress_tx.lock() {
                        v.push(bytes);
                    }
                },
                &mut cancel_rx,
            )
            .await
        };

        let receiver_task = async {
            let (mut send, mut recv) = in_conn.accept_bi().await?;
            assert_eq!(recv.read_u8().await?, STREAM_TAG_BEAM);
            let header = read_header(&mut recv).await?;
            let total = header.total();
            assert_eq!(total, SIZE as u64);
            let (file, start) = open_part(&part, total)?;
            assert_eq!(start, 0);
            write_offset(&mut send, start).await?;
            receive_into_file(&mut recv, file, start, total, &mut |_| {}).await?;
            std::fs::rename(&part, &dst)?;
            acknowledge(&mut send, &mut recv, true).await;
            TestResult::Ok(())
        };

        let (sent_res, recv_res) = tokio::join!(sender_task, receiver_task);
        sent_res?;
        recv_res?;

        assert_eq!(std::fs::metadata(&dst)?.len(), SIZE as u64);
        let mut actual_hash = Sha256::new();
        let mut reader = File::open(&dst)?;
        let mut buf = [0_u8; 8_192];
        loop {
            let n = reader.read(&mut buf)?;
            if n == 0 {
                break;
            }
            actual_hash.update(&buf[..n]);
        }
        let actual_digest: [u8; 32] = actual_hash.finalize().into();
        assert_eq!(actual_digest, expected_digest);

        let samples = progress_seen.lock().map_err(|_| "lock")?;
        assert_eq!(samples.last().copied(), Some(SIZE as u64));
        assert!(samples.len() > 10);
        TestResult::Ok(())
    })
    .await?
}

#[tokio::test]
async fn resumable_transfer_skips_already_written_part_prefix() -> TestResult {
    tokio::time::timeout(Duration::from_secs(10), async {
        let dir = tempfile::tempdir()?;
        let src = dir.path().join("resume-src.bin");
        let part = dir.path().join("resume.part");
        let total = 2 * 1024 * 1024_usize;
        let payload: Vec<u8> = (0..total)
            .map(|i| u8::try_from((i * 7) & 0xff).unwrap_or(0))
            .collect();
        std::fs::write(&src, &payload)?;
        let prefix = 512 * 1024_usize;
        std::fs::write(&part, &payload[..prefix])?;

        let (_c_ep, out_conn, _s_ep, in_conn) = quic_pair().await?;
        let outbound = Outbound {
            header: BeamHeader {
                id: "beam-resume".to_owned(),
                kind: PeerBeamKind::File,
                title: "resume-src.bin".to_owned(),
                auto_clipboard: false,
                source: BeamSource::File,
                parts: vec![WirePart {
                    format: PartFormat::Bytes,
                    len: total as u64,
                }],
                resumable: true,
                digest: None,
                mime: None,
            },
            body: BeamBody::File(src),
        };
        let (_tx, mut cancel_rx) = watch::channel(false);
        let first_progress = Arc::new(Mutex::new(None::<u64>));
        let first_clone = Arc::clone(&first_progress);
        let mut on_progress = |bytes| {
            if let Ok(mut g) = first_clone.lock() {
                if g.is_none() {
                    *g = Some(bytes);
                }
            }
        };

        let (sent, received) = tokio::join!(
            send_outbound(&out_conn, &outbound, &mut on_progress, &mut cancel_rx),
            async {
                let (mut send, mut recv) = in_conn.accept_bi().await?;
                assert_eq!(recv.read_u8().await?, STREAM_TAG_BEAM);
                let header = read_header(&mut recv).await?;
                let (file, start) = open_part(&part, header.total())?;
                assert_eq!(start, prefix as u64);
                write_offset(&mut send, start).await?;
                receive_into_file(&mut recv, file, start, header.total(), &mut |_| {}).await?;
                acknowledge(&mut send, &mut recv, true).await;
                TestResult::Ok(())
            }
        );
        sent?;
        received?;
        assert_eq!(
            *first_progress.lock().map_err(|_| "lock")?,
            Some(prefix as u64)
        );
        assert_eq!(std::fs::read(&part)?, payload);
        TestResult::Ok(())
    })
    .await?
}

#[tokio::test]
async fn cancelling_outbound_beam_resets_stream_with_beam_cancelled() -> TestResult {
    tokio::time::timeout(Duration::from_secs(10), async {
        let dir = tempfile::tempdir()?;
        let src = dir.path().join("cancel-src.bin");
        let size = 4 * 1024 * 1024_usize;
        std::fs::write(&src, vec![0xAB; size])?;

        let (_c_ep, out_conn, _s_ep, in_conn) = quic_pair().await?;
        let outbound = Outbound {
            header: BeamHeader {
                id: "beam-cancel".to_owned(),
                kind: PeerBeamKind::File,
                title: "cancel-src.bin".to_owned(),
                auto_clipboard: false,
                source: BeamSource::File,
                parts: vec![WirePart {
                    format: PartFormat::Bytes,
                    len: size as u64,
                }],
                resumable: true,
                digest: None,
                mime: None,
            },
            body: BeamBody::File(src),
        };
        let (tx, mut cancel_rx) = watch::channel(false);

        let receiver = tokio::spawn(async move {
            if let Ok((_send, mut recv)) = in_conn.accept_bi().await {
                let _ = recv.read_u8().await;
                let _ = read_header(&mut recv).await;
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        });

        let cancel_trigger = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(20)).await;
            let _ = tx.send(true);
        });

        let result = send_outbound(&out_conn, &outbound, &mut |_| {}, &mut cancel_rx).await;
        let _ = cancel_trigger.await;
        receiver.abort();
        let err = result.err().ok_or("expected cancellation error")?;
        assert_eq!(reason_of(&err), Some("beamCancelled"));
        TestResult::Ok(())
    })
    .await?
}

#[tokio::test]
async fn header_above_max_beam_bytes_fails_for_text_and_allows_large_files() -> TestResult {
    tokio::time::timeout(Duration::from_secs(5), async {
        let (_c_ep, out_conn, _s_ep, in_conn) = quic_pair().await?;
        let text_header = BeamHeader {
            id: "too-big-text".to_owned(),
            kind: PeerBeamKind::Text,
            title: "huge.txt".to_owned(),
            auto_clipboard: false,
            source: BeamSource::Text,
            parts: vec![WirePart {
                format: PartFormat::Text,
                len: MAX_BEAM_BYTES + 1,
            }],
            resumable: true,
            digest: None,
            mime: None,
        };
        let (mut send, _recv) = out_conn.open_bi().await?;
        write_header(&mut send, &text_header).await?;
        send.finish()?;

        let (_r_send, mut r_recv) = in_conn.accept_bi().await?;
        let err = read_header(&mut r_recv)
            .await
            .err()
            .ok_or("expected beamTooLarge")?;
        assert_eq!(reason_of(&err), Some("beamTooLarge"));

        let large_file_len = 10_u64 * 1024 * 1024 * 1024;
        let file_header = BeamHeader {
            id: "large-iso".to_owned(),
            kind: PeerBeamKind::File,
            title: "distro.iso".to_owned(),
            auto_clipboard: false,
            source: BeamSource::File,
            parts: vec![WirePart {
                format: PartFormat::Bytes,
                len: large_file_len,
            }],
            resumable: true,
            digest: None,
            mime: None,
        };
        let (mut send2, _recv2) = out_conn.open_bi().await?;
        write_header(&mut send2, &file_header).await?;
        send2.finish()?;

        let (_r_send2, mut r_recv2) = in_conn.accept_bi().await?;
        let parsed = read_header(&mut r_recv2).await?;
        assert_eq!(parsed.source, BeamSource::File);
        assert_eq!(parsed.total(), large_file_len);
        TestResult::Ok(())
    })
    .await?
}

#[test]
fn clip_bundle_preserves_multiformat_text_html_png_and_digest() -> Result<(), AppError> {
    let rgba = [1_u8, 2, 3, 255, 4, 5, 6, 255];
    let png = super::super::encode_rgba_to_png(2, 1, &rgba)?;
    let bundle = ClipBundle {
        id: "clip-1".to_owned(),
        title: "clipboard".to_owned(),
        text: Some("hello".to_owned()),
        html: Some("<b>hello</b>".to_owned()),
        png: Some(png.clone()),
        digest: [0x42; 32],
    };
    let (header, parts) = bundle.into_wire();
    assert_eq!(header.parts.len(), 3);
    let restored = ClipBundle::from_wire(&header, parts)?;
    assert_eq!(restored.text.as_deref(), Some("hello"));
    assert_eq!(restored.html.as_deref(), Some("<b>hello</b>"));
    assert_eq!(restored.png.as_deref(), Some(png.as_slice()));
    assert_eq!(restored.digest, [0x42; 32]);
    Ok(())
}
