//! Beam stream framing: `u32 LE header length | JSON header | raw part bytes`.
//!
//! Resumable bodies insert one receiver → sender `u64 LE` offset after the
//! header. The receiver ends every stream with a one-byte receipt (1 = applied).

use std::time::Duration;

use quinn::{ReadError, ReadExactError, RecvStream, SendStream, WriteError};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::contracts::PeerBeamKind;
use crate::error::{AppError, ErrorCode};

pub(crate) const MAX_BEAM_BYTES: u64 = 50 * 1024 * 1024;
pub(crate) const MAX_CLIPBOARD_BYTES: u64 = 20 * 1024 * 1024;
pub(crate) const CHUNK_BYTES: usize = 256 * 1024;
pub(crate) const BEAM_STREAM_PRIORITY: i32 = -10;
/// Application error code used for user cancellation on reset/stop.
pub(crate) const CANCEL_CODE: u32 = 0xBE01;
const REJECT_CODE: u32 = 0xBE02;
const MAX_HEADER_BYTES: usize = 64 * 1024;
const MIN_RECEIPT_WAIT_SECS: u64 = 20;
const MAX_RECEIPT_WAIT_SECS: u64 = 600;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum BeamSource {
    #[default]
    File,
    Text,
    Clipboard,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum PartFormat {
    Text,
    Html,
    Png,
    Bytes,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WirePart {
    pub format: PartFormat,
    pub len: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BeamHeader {
    pub id: String,
    pub kind: PeerBeamKind,
    pub title: String,
    #[serde(default)]
    pub auto_clipboard: bool,
    #[serde(default)]
    pub source: BeamSource,
    pub parts: Vec<WirePart>,
    #[serde(default)]
    pub resumable: bool,
    /// Hex content key used only for clipboard echo suppression.
    #[serde(default)]
    pub digest: Option<String>,
    #[serde(default)]
    pub mime: Option<String>,
}

impl BeamHeader {
    pub(crate) fn total(&self) -> u64 {
        self.parts
            .iter()
            .fold(0_u64, |acc, p| acc.saturating_add(p.len))
    }
}

pub(crate) fn beam_error(code: ErrorCode, message: &str, reason: &str) -> AppError {
    AppError::with_param(code, message, "reason", reason)
}

pub(crate) fn offline() -> AppError {
    beam_error(
        ErrorCode::PeerLinkError,
        "Peer connection lost",
        "peerOffline",
    )
}

pub(crate) fn cancelled() -> AppError {
    beam_error(ErrorCode::PeerLinkError, "Beam cancelled", "beamCancelled")
}

pub(crate) fn protocol(message: &str) -> AppError {
    beam_error(ErrorCode::PeerLinkError, message, "peerProtocol")
}

pub(crate) fn rejected() -> AppError {
    beam_error(
        ErrorCode::PeerLinkError,
        "Beam delivery was not acknowledged",
        "beamRejected",
    )
}

pub(crate) fn too_large() -> AppError {
    beam_error(
        ErrorCode::PeerLinkError,
        "Beam exceeds the size limit",
        "beamTooLarge",
    )
}

pub(crate) fn ack_timeout() -> AppError {
    beam_error(
        ErrorCode::Timeout,
        "Beam acknowledgement timed out",
        "beamAckTimeout",
    )
}

pub(crate) fn reason_of(err: &AppError) -> Option<&str> {
    err.params
        .as_ref()?
        .iter()
        .find(|(k, _)| k == "reason")
        .map(|(_, v)| v.as_str())
}

pub(crate) fn write_err(err: &WriteError) -> AppError {
    match err {
        WriteError::Stopped(code) if code.into_inner() == u64::from(CANCEL_CODE) => cancelled(),
        WriteError::Stopped(_) => rejected(),
        WriteError::ConnectionLost(_) => offline(),
        WriteError::ClosedStream | WriteError::ZeroRttRejected => protocol("Beam stream closed"),
    }
}

pub(crate) fn read_err(err: &ReadError) -> AppError {
    match err {
        ReadError::Reset(code) if code.into_inner() == u64::from(CANCEL_CODE) => cancelled(),
        ReadError::ConnectionLost(_) => offline(),
        _ => protocol("Beam stream interrupted"),
    }
}

fn exact_err(err: ReadExactError) -> AppError {
    match err {
        ReadExactError::FinishedEarly(_) => protocol("Incomplete Beam frame"),
        ReadExactError::ReadError(e) => read_err(&e),
    }
}

pub(crate) async fn write_header(
    send: &mut SendStream,
    header: &BeamHeader,
) -> Result<(), AppError> {
    let json = serde_json::to_vec(header).map_err(|e| protocol(&e.to_string()))?;
    let len = u32::try_from(json.len())
        .ok()
        .filter(|n| usize::try_from(*n).is_ok_and(|n| n <= MAX_HEADER_BYTES))
        .ok_or_else(|| protocol("Beam header too large"))?;
    send.write_all(&len.to_le_bytes())
        .await
        .map_err(|e| write_err(&e))?;
    send.write_all(&json).await.map_err(|e| write_err(&e))
}

pub(crate) async fn read_header(recv: &mut RecvStream) -> Result<BeamHeader, AppError> {
    let mut len_buf = [0_u8; 4];
    recv.read_exact(&mut len_buf).await.map_err(exact_err)?;
    let len = usize::try_from(u32::from_le_bytes(len_buf)).unwrap_or(usize::MAX);
    if len == 0 || len > MAX_HEADER_BYTES {
        return Err(protocol("Invalid Beam header size"));
    }
    let mut json = vec![0_u8; len];
    recv.read_exact(&mut json).await.map_err(exact_err)?;
    let header: BeamHeader =
        serde_json::from_slice(&json).map_err(|_| protocol("Invalid Beam header"))?;
    if header.source != BeamSource::File && header.total() > MAX_BEAM_BYTES {
        return Err(too_large());
    }
    Ok(header)
}

/// Reads every part into memory; only for bodies already bounded by the caller.
pub(crate) async fn read_memory_parts(
    recv: &mut RecvStream,
    header: &BeamHeader,
) -> Result<Vec<Vec<u8>>, AppError> {
    if header.total() > MAX_BEAM_BYTES {
        return Err(too_large());
    }
    let mut parts = Vec::with_capacity(header.parts.len());
    for part in &header.parts {
        let len = usize::try_from(part.len).map_err(|_| too_large())?;
        let mut buf = vec![0_u8; len];
        recv.read_exact(&mut buf).await.map_err(exact_err)?;
        parts.push(buf);
    }
    Ok(parts)
}

pub(crate) async fn read_offset(recv: &mut RecvStream) -> Result<u64, AppError> {
    let mut buf = [0_u8; 8];
    recv.read_exact(&mut buf).await.map_err(exact_err)?;
    Ok(u64::from_le_bytes(buf))
}

pub(crate) async fn write_offset(send: &mut SendStream, offset: u64) -> Result<(), AppError> {
    send.write_all(&offset.to_le_bytes())
        .await
        .map_err(|e| write_err(&e))
}

/// Sends the receipt and, on failure, stops the inbound half so the sender stops writing.
pub(crate) async fn acknowledge(send: &mut SendStream, recv: &mut RecvStream, delivered: bool) {
    if !delivered {
        let _ = recv.stop(REJECT_CODE.into());
    }
    let _ = send.write_u8(u8::from(delivered)).await;
    let _ = send.finish();
}

/// Waits for transport delivery, then for the receiver's receipt.
pub(crate) async fn await_receipt(
    send: &mut SendStream,
    recv: &mut RecvStream,
    unsent_bytes: u64,
    total_bytes: u64,
) -> Result<(), AppError> {
    send.finish().map_err(|_| protocol("Beam stream closed"))?;
    // Time starts once the data is acknowledged, not when it is queued (LINK-08).
    let budget = Duration::from_secs(10 + unsent_bytes / (1024 * 1024));
    match tokio::time::timeout(budget, send.stopped()).await {
        Ok(Ok(Some(code))) if code.into_inner() == u64::from(CANCEL_CODE) => {
            return Err(cancelled())
        }
        Ok(Ok(None | Some(_))) => {}
        Ok(Err(_)) => return Err(offline()),
        Err(_) => return Err(ack_timeout()),
    }
    let receipt_wait = Duration::from_secs(
        (MIN_RECEIPT_WAIT_SECS + total_bytes / (16 * 1024 * 1024))
            .clamp(MIN_RECEIPT_WAIT_SECS, MAX_RECEIPT_WAIT_SECS),
    );
    match tokio::time::timeout(receipt_wait, recv.read_u8()).await {
        Ok(Ok(1)) => Ok(()),
        Ok(Ok(_)) => Err(rejected()),
        Ok(Err(_)) => Err(protocol("Beam receipt missing")),
        Err(_) => Err(ack_timeout()),
    }
}

#[cfg(test)]
#[path = "wire_tests.rs"]
mod tests;
