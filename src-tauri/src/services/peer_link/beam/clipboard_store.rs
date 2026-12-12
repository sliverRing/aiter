//! Manual clipboard transfers preserve format boundaries even when held for approval.
use std::fs;
use std::path::PathBuf;

use super::store::{
    apply_clipboard_bundle, set_private_perms, stage_memory_or_disk, stage_ready_path,
    write_user_beam_file, MaterializedInbound, StoredBeam,
};
use super::{display_beam_title, text_preview, ClipBundle};
use crate::contracts::{PeerBeamItem, PeerBeamKind, PeerCapabilityScope};
use crate::error::{AppError, ErrorCode};
use chrono::Utc;

#[derive(Debug)]
pub(crate) struct StagedText {
    pub(super) text: PathBuf,
    html: Option<tempfile::TempPath>,
    png: Option<tempfile::TempPath>,
}

fn fs_error(e: &std::io::Error) -> AppError {
    AppError::new(ErrorCode::FsError, e.to_string())
}

fn stage_extra(bytes: &[u8]) -> Result<tempfile::TempPath, AppError> {
    let path = tempfile::NamedTempFile::new()
        .map_err(|e| fs_error(&e))?
        .into_temp_path();
    fs::write(&path, bytes).map_err(|e| fs_error(&e))?;
    Ok(path)
}

impl StagedText {
    pub(super) fn restore(&self, text: &str) -> Result<ClipBundle, AppError> {
        Ok(ClipBundle {
            text: Some(text.to_owned()),
            html: self
                .html
                .as_ref()
                .map(fs::read_to_string)
                .transpose()
                .map_err(|e| fs_error(&e))?,
            png: self
                .png
                .as_ref()
                .map(fs::read)
                .transpose()
                .map_err(|e| fs_error(&e))?,
            ..ClipBundle::default()
        })
    }

    pub(super) fn apply(&self, text: &str) -> Result<(), AppError> {
        apply_clipboard_bundle(&self.restore(text)?).map(|_| ())
    }
}

fn stage_bundle(peer: &str, bundle: ClipBundle) -> Result<StoredBeam, AppError> {
    if let Some(text) = bundle.text {
        if bundle.html.is_some() || bundle.png.is_some() {
            let staged = StagedText {
                text: stage_ready_path(peer, &bundle.id),
                html: bundle
                    .html
                    .as_deref()
                    .map(|h| stage_extra(h.as_bytes()))
                    .transpose()?,
                png: bundle.png.as_deref().map(stage_extra).transpose()?,
            };
            fs::write(&staged.text, text).map_err(|e| fs_error(&e))?;
            set_private_perms(&staged.text);
            return Ok(StoredBeam::RichText(staged));
        }
        stage_memory_or_disk(
            peer,
            &bundle.id,
            text.into_bytes(),
            Some("text/plain".into()),
        )
    } else {
        stage_memory_or_disk(
            peer,
            &bundle.id,
            bundle.png.unwrap_or_default(),
            Some("image/png".into()),
        )
    }
}

pub(super) fn materialize_clipboard_bundle(
    peer: &str,
    name: &str,
    scope: PeerCapabilityScope,
    bundle: ClipBundle,
    byte_len: u64,
) -> Result<MaterializedInbound, AppError> {
    let kind = bundle.kind();
    let (text_content, text_truncated) = bundle.text.as_deref().map_or((None, false), |text| {
        let (preview, truncated) = text_preview(text);
        (Some(preview), truncated)
    });
    let mut item = PeerBeamItem {
        id: bundle.id.clone(),
        from_node_id: peer.to_owned(),
        from_name: name.to_owned(),
        kind,
        title: display_beam_title(kind, bundle.text.as_deref().unwrap_or(&bundle.title)),
        text_content,
        text_truncated,
        byte_len,
        saved_path: None,
        pending_accept: scope != PeerCapabilityScope::OwnDevice,
        created_at_ms: Utc::now().timestamp_millis(),
    };
    let mut held = None;
    let mut full_text = None;
    if item.pending_accept {
        held = Some(stage_bundle(peer, bundle)?);
    } else {
        apply_clipboard_bundle(&bundle)?;
        if kind == PeerBeamKind::ImagePng {
            if let Some(png) = bundle.png {
                item.saved_path = Some(
                    write_user_beam_file(&bundle.title, "png", &png)?
                        .to_string_lossy()
                        .into_owned(),
                );
            }
        }
        if let Some(text) = bundle.text.filter(|_| text_truncated) {
            full_text = Some(stage_memory_or_disk(
                peer,
                &item.id,
                text.into_bytes(),
                Some("text/plain".into()),
            )?);
        }
    }
    Ok(MaterializedInbound {
        item,
        held,
        full_text,
    })
}
