use super::*;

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
            vec![b'x'; MAX_CLIPBOARD_BYTES + 1],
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
        assert_eq!(held.as_deref(), Some(text.as_slice()));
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
