use super::*;
use crate::contracts::PeerCapabilityScope;

fn plan(req: &crate::contracts::PeerBeamSendRequest) -> Result<stream::Outbound, AppError> {
    capture::plan_outbound(req, capture::transfer_id(req), &|| false)
}

fn packet(kind: PeerBeamKind, payload: Vec<u8>) -> BeamWirePacket {
    BeamWirePacket {
        id: "clipboard-test".to_owned(),
        kind,
        title: "sample".to_owned(),
        auto_clipboard: true,
        payload,
    }
}

#[test]
fn auto_text_succeeds_only_when_written() -> Result<(), AppError> {
    let text = "第一行\nsecond line";
    let pkt = packet(PeerBeamKind::Text, text.as_bytes().to_vec());
    let scope = PeerCapabilityScope::OwnDevice;
    let denied = materialize_with_clipboard("peer", "Test", scope, pkt.clone(), |_| {
        Err(arboard::Error::ClipboardOccupied)
    });
    assert_eq!(
        denied.err().map(|e| e.code),
        Some(ErrorCode::ClipboardError)
    );

    let mut written = None;
    let (item, held) = materialize_with_clipboard("peer", "Test", scope, pkt, |content| {
        if let ClipboardContent::Text(value) = content {
            written = Some(value.to_owned());
        }
        Ok(())
    })?;
    assert_eq!(written.as_deref(), Some(text));
    assert_eq!(item.text_content.as_deref(), Some(text));
    assert!(!item.pending_accept);
    assert!(held.is_none());
    Ok(())
}

#[test]
fn auto_png_requires_successful_decode_and_clipboard_write() -> Result<(), AppError> {
    let rgba = [10, 20, 30, 255, 75, 50, 25, 0];
    let pkt = packet(PeerBeamKind::ImagePng, encode_rgba_to_png(2, 1, &rgba)?);
    let scope = PeerCapabilityScope::OwnDevice;
    let denied = materialize_with_clipboard("peer", "Test", scope, pkt.clone(), |_| {
        Err(arboard::Error::ClipboardOccupied)
    });
    assert_eq!(
        denied.err().map(|e| e.code),
        Some(ErrorCode::ClipboardError)
    );

    let mut written = None;
    let (item, held) = materialize_with_clipboard("peer", "Test", scope, pkt, |content| {
        if let ClipboardContent::Image(image) = content {
            written = Some((image.width, image.height, image.bytes.into_owned()));
        }
        Ok(())
    })?;
    assert_eq!(written, Some((2, 1, rgba.to_vec())));
    assert!(item.saved_path.is_none());
    assert!(held.is_none());
    Ok(())
}

#[test]
fn clipboard_png_normalizes_grayscale_and_bit_depth() -> Result<(), Box<dyn std::error::Error>> {
    let mut png = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png, 1, 1);
        encoder.set_color(png::ColorType::GrayscaleAlpha);
        encoder.set_depth(png::BitDepth::Sixteen);
        encoder
            .write_header()?
            .write_image_data(&[0x33, 0x33, 0x77, 0x77])?;
    }
    let image = decode_clipboard_png(&png)?;
    assert_eq!(image.bytes.as_ref(), [0x33, 0x33, 0x33, 0x77]);
    Ok(())
}

#[test]
fn invalid_auto_clipboard_never_reaches_the_writer() {
    let scope = PeerCapabilityScope::OwnDevice;
    let mut writes = 0;
    for (kind, data, expected) in [
        (PeerBeamKind::File, vec![0], ErrorCode::InvalidInput),
        (PeerBeamKind::Text, vec![0xff], ErrorCode::InvalidInput),
        (PeerBeamKind::ImagePng, vec![0], ErrorCode::ClipboardError),
        (
            PeerBeamKind::Text,
            vec![b'x'; usize::try_from(MAX_CLIPBOARD_BYTES + 1).unwrap_or(usize::MAX)],
            ErrorCode::InvalidInput,
        ),
    ] {
        let result = apply_auto_clipboard(scope, &packet(kind, data), |_| {
            writes += 1;
            Ok(())
        });
        assert_eq!(result.err().map(|e| e.code), Some(expected));
    }
    assert_eq!(writes, 0);
}

#[test]
fn restricted_peers_can_offer_manual_beams_but_cannot_auto_sync() -> Result<(), AppError> {
    for scope in [
        PeerCapabilityScope::DropOnly,
        PeerCapabilityScope::SharedPane,
    ] {
        let text = b"manual offer";
        let mut pkt = packet(PeerBeamKind::Text, text.to_vec());
        let mut attempted = false;
        let result = materialize_with_clipboard("peer", "Test", scope, pkt.clone(), |_| {
            attempted = true;
            Ok(())
        });
        assert_eq!(
            result.err().map(|e| e.code),
            Some(ErrorCode::PeerAuthFailed)
        );
        assert!(!attempted);

        pkt.auto_clipboard = false;
        let (item, held) = materialize_with_clipboard("peer", "Test", scope, pkt, |_| {
            attempted = true;
            Ok(())
        })?;
        assert!(!attempted);
        assert!(item.pending_accept);
        assert_eq!(item.text_content.as_deref(), Some("manual offer"));
        assert_eq!(
            held.as_ref().and_then(StoredBeam::as_memory_bytes),
            Some(text.as_slice())
        );
    }
    Ok(())
}

#[test]
fn manual_text_stays_in_received_items_when_the_clipboard_is_busy() -> Result<(), AppError> {
    let mut pkt = packet(PeerBeamKind::Text, b"manual text".to_vec());
    pkt.auto_clipboard = false;
    let (item, held) =
        materialize_with_clipboard("peer", "Test", PeerCapabilityScope::OwnDevice, pkt, |_| {
            Err(arboard::Error::ClipboardOccupied)
        })?;
    assert_eq!(item.text_content.as_deref(), Some("manual text"));
    assert!(!item.pending_accept);
    assert!(held.is_none());
    Ok(())
}

#[test]
fn text_preview_truncates_at_4096_bytes_on_char_boundary() {
    let long_text = "中".repeat(2000); // 6000 bytes
    let (preview, truncated) = text_preview(&long_text);
    assert!(truncated);
    assert!(preview.len() <= PREVIEW_BYTES);
    assert_eq!(preview.len() % 3, 0);
}

#[test]
fn sniff_mime_detects_magic_bytes_and_non_clipboard_png_skips_clipboard() -> Result<(), AppError> {
    assert_eq!(
        sniff_mime(b"\x89PNG\r\n\x1a\nrest", "file.bin"),
        Some("image/png")
    );
    assert_eq!(
        sniff_mime(b"\xFF\xD8\xFF\xE0", "unknown"),
        Some("image/jpeg")
    );
    assert_eq!(sniff_mime(b"%PDF-1.7", "doc"), Some("application/pdf"));
    assert_eq!(sniff_mime(b"plain", "photo.webp"), Some("image/webp"));

    // Non-clipboard PNG file under DropOnly stays pending and never touches clipboard.
    let rgba = [10_u8, 20, 30, 255];
    let png = encode_rgba_to_png(1, 1, &rgba)?;
    let mut pkt = packet(PeerBeamKind::File, png);
    pkt.auto_clipboard = false;
    pkt.title = "renamed.dat".to_owned();
    let mut clipboard_written = false;
    let (item, held) =
        materialize_with_clipboard("peer", "Test", PeerCapabilityScope::DropOnly, pkt, |_| {
            clipboard_written = true;
            Ok(())
        })?;
    assert_eq!(item.kind, PeerBeamKind::ImagePng);
    assert!(item.pending_accept);
    assert!(held.is_some());
    assert!(!clipboard_written);
    Ok(())
}

#[test]
fn accept_failure_rolls_back_stored_beam() -> Result<(), Box<dyn std::error::Error>> {
    let missing = std::env::temp_dir().join(format!("missing-{}.staged", uuid::Uuid::new_v4()));
    let mut item = crate::contracts::PeerBeamItem {
        id: "b-1".to_owned(),
        from_node_id: "peer".to_owned(),
        from_name: "Peer".to_owned(),
        kind: PeerBeamKind::File,
        title: "file.bin".to_owned(),
        text_content: None,
        text_truncated: false,
        byte_len: 10,
        saved_path: None,
        pending_accept: true,
        created_at_ms: 0,
    };
    let stored = StoredBeam::TempFile {
        path: missing.clone(),
        mime: None,
    };
    let res = super::store::accept_stored_beam(
        &mut item,
        stored,
        super::store::InboundStoreOptions::default(),
    );
    let Err(boxed) = res else {
        return Err("expected missing staged file to fail".into());
    };
    let (_err, returned) = *boxed;
    assert!(item.pending_accept);
    assert!(matches!(returned, StoredBeam::TempFile { path, .. } if path == missing));
    Ok(())
}

#[test]
fn plan_outbound_rejects_oversized_and_preserves_client_id(
) -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempfile::tempdir()?;
    let small = dir.path().join("hello.txt");
    std::fs::write(&small, b"hello")?;
    let out = plan(&crate::contracts::PeerBeamSendRequest {
        target_node_id: "peer".to_owned(),
        text: None,
        file_path: Some(small.to_string_lossy().into_owned()),
        from_clipboard: false,
        client_beam_id: Some("client-123".to_owned()),
    })?;
    assert_eq!(out.header.id, "client-123");
    assert_eq!(out.header.total(), 5);
    assert_eq!(out.header.mime.as_deref(), Some("text/plain"));

    let big_text =
        "a".repeat(usize::try_from(super::wire::MAX_BEAM_BYTES + 1).unwrap_or(usize::MAX));
    let err = plan(&crate::contracts::PeerBeamSendRequest {
        target_node_id: "peer".to_owned(),
        text: Some(big_text),
        file_path: None,
        from_clipboard: false,
        client_beam_id: None,
    })
    .err()
    .ok_or("expected beamTooLarge")?;
    assert_eq!(super::wire::reason_of(&err), Some("beamTooLarge"));
    Ok(())
}

#[test]
fn capture_edge_clipboard_respects_disabled_option() {
    let res = capture_edge_clipboard(
        None,
        CaptureOptions {
            auto_clipboard_sync: false,
            include_image: true,
        },
    );
    assert!(matches!(res, CaptureResult::Unchanged));
}

#[test]
fn record_inbound_beam_eviction_cleans_held_and_full_texts(
) -> Result<(), Box<dyn std::error::Error>> {
    use crate::services::history::HistoryService;
    use crate::services::peer_link::{PeerLinkEventSink, PeerLinkService, MAX_RECENT_BEAMS};
    use crate::services::platform::secret_store::InMemorySecretStore;
    use std::sync::Arc;

    struct DummySink;
    impl PeerLinkEventSink for DummySink {
        fn on_snapshot(&self, _: crate::contracts::PeerLinkStatusSnapshot) {}
        fn on_beam_received(&self, _: crate::contracts::PeerBeamItem) {}
        fn on_latency(&self, _: &str, _: u32) {}
        fn on_paired(&self, _: &str, _: PeerCapabilityScope) {}
    }

    let dir = tempfile::tempdir()?;
    let svc = PeerLinkService::new(
        dir.path(),
        Arc::new(InMemorySecretStore::default()),
        HistoryService::new(dir.path().to_owned())?,
        Arc::new(DummySink),
    );
    let temp_file = dir.path().join("evicted.staged");
    std::fs::write(&temp_file, b"temp payload")?;
    let first_item = crate::contracts::PeerBeamItem {
        id: "evict-0".to_owned(),
        from_node_id: "peer".to_owned(),
        from_name: "Peer".to_owned(),
        kind: PeerBeamKind::File,
        title: "evict-0".to_owned(),
        text_content: None,
        text_truncated: false,
        byte_len: 12,
        saved_path: None,
        pending_accept: true,
        created_at_ms: 0,
    };
    svc.record_inbound_beam(
        &first_item,
        Some(StoredBeam::TempFile {
            path: temp_file.clone(),
            mime: None,
        }),
        None,
    );
    for idx in 1..=MAX_RECENT_BEAMS {
        let mut item = first_item.clone();
        item.id = format!("item-{idx}");
        item.pending_accept = false;
        svc.record_inbound_beam(&item, None, None);
    }
    assert!(!temp_file.exists());
    assert!(svc
        .held_beams
        .lock()
        .map_err(|_| "lock")?
        .get("evict-0")
        .is_none());
    Ok(())
}

#[test]
fn allows_outbound_and_inbound_local_files_above_max_beam_bytes(
) -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempfile::tempdir()?;
    let large_path = dir.path().join("archive.bin");
    let large_len = super::wire::MAX_BEAM_BYTES + 4096;
    {
        let file = std::fs::File::create(&large_path)?;
        file.set_len(large_len)?;
    }

    let out = plan(&crate::contracts::PeerBeamSendRequest {
        target_node_id: "peer".to_owned(),
        text: None,
        file_path: Some(large_path.to_string_lossy().into_owned()),
        from_clipboard: false,
        client_beam_id: Some("large-file-1".to_owned()),
    })?;
    assert_eq!(out.header.source, super::wire::BeamSource::File);
    assert!(out.header.resumable);
    assert_eq!(out.header.total(), large_len);

    let part_path = dir.path().join("inbound.part");
    {
        let file = std::fs::File::create(&part_path)?;
        file.set_len(large_len)?;
    }
    let mat = super::store::materialize_inbound_file(
        "peer-large",
        "Peer",
        PeerCapabilityScope::DropOnly,
        &out.header,
        &part_path,
        super::store::InboundStoreOptions::default(),
    )?;
    assert_eq!(mat.item.byte_len, large_len);
    assert!(mat.item.pending_accept);
    if let Some(held) = mat.held {
        held.cleanup();
    }
    Ok(())
}

#[test]
fn file_resume_rejects_equal_length_replacement() -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("file.bin");
    let part = dir.path().join("file.part");
    let half = wire::CHUNK_BYTES;
    let req = crate::contracts::PeerBeamSendRequest {
        target_node_id: "peer".into(),
        text: None,
        file_path: Some(path.to_string_lossy().into_owned()),
        from_clipboard: false,
        client_beam_id: Some("same-id".into()),
    };
    let mut body = vec![1u8; 2 * half];
    std::fs::write(&path, &body)?;
    let cancelled = capture::plan_outbound(&req, capture::transfer_id(&req), &|| true)
        .err()
        .ok_or("cancel ignored")?;
    assert_eq!(wire::reason_of(&cancelled), Some("beamCancelled"));
    let original = plan(&req)?.header;
    std::fs::write(&path, vec![2u8; 2 * half])?;
    let replacement = plan(&req)?.header;
    assert_ne!(
        store::stage_part_path("peer", &original),
        store::stage_part_path("peer", &replacement)
    );
    body[half..].fill(2);
    std::fs::write(&part, &body)?;
    assert!(store::materialize_inbound_file(
        "peer",
        "Peer",
        PeerCapabilityScope::DropOnly,
        &original,
        &part,
        store::InboundStoreOptions::default()
    )
    .is_err());
    assert!(!part.exists());
    Ok(())
}

#[test]
fn manual_clipboard_keeps_parts_across_staging_threshold() -> Result<(), Box<dyn std::error::Error>>
{
    for offset in [0, 1, 2] {
        let text = "x".repeat(store::IN_MEMORY_THRESHOLD - 8 + offset);
        let mut bundle = ClipBundle::text(&uuid::Uuid::new_v4().to_string(), &text);
        bundle.html = Some("<b/>".into());
        bundle.png = Some(vec![137, 80, 78]);
        let (mut header, parts) = bundle.clone().into_wire();
        header.auto_clipboard = false;
        assert!(!inbound::stream_to_file(&header));
        let mat = store::materialize_inbound_parts(
            "peer",
            "Peer",
            PeerCapabilityScope::DropOnly,
            &header,
            parts,
            store::InboundStoreOptions::default(),
        )?;
        let held = mat.held.ok_or("missing staged bundle")?;
        assert_eq!(held.read_text()?, text);
        let StoredBeam::RichText(ref staged) = held else {
            return Err("formats lost".into());
        };
        let restored = staged.restore(&held.read_text()?)?;
        assert_eq!(restored.html, bundle.html);
        assert_eq!(restored.png, bundle.png);
        held.cleanup();
    }
    Ok(())
}

#[test]
fn incoming_clipboard_honors_local_preferences() -> Result<(), AppError> {
    let mut bundle = ClipBundle::text("id", "copied");
    bundle.html = Some("<b>copied</b>".into());
    bundle.png = Some(vec![42]);
    let mut options = CaptureOptions {
        auto_clipboard_sync: false,
        include_image: true,
    };
    assert!(options.filter_incoming(&mut bundle).is_err());
    options.auto_clipboard_sync = true;
    options.include_image = false;
    let mut image = ClipBundle {
        png: Some(vec![1]),
        ..ClipBundle::default()
    };
    assert!(options.filter_incoming(&mut image).is_err());
    options.filter_incoming(&mut bundle)?;
    assert_eq!(bundle.text.as_deref(), Some("copied"));
    assert_eq!(bundle.html.as_deref(), Some("<b>copied</b>"));
    assert!(bundle.png.is_none());
    options.include_image = true;
    options.filter_incoming(&mut image)?;
    assert!(image.png.is_some());
    Ok(())
}
