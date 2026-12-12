//! Chunked Beam bodies: file reads/writes stay on the blocking pool (BEAM-02/04).

use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use quinn::{Connection, RecvStream, SendStream};
use tokio::sync::watch;

use super::wire::{
    await_receipt, beam_error, cancelled, protocol, read_err, read_offset, write_err, write_header,
    BeamHeader, BEAM_STREAM_PRIORITY, CANCEL_CODE, CHUNK_BYTES,
};
use crate::error::{AppError, ErrorCode};
use crate::services::peer_link::transport::{open_tagged_bi, STREAM_TAG_BEAM};

pub(crate) enum BeamBody {
    Memory(Vec<Vec<u8>>),
    File(PathBuf),
}

pub(crate) struct Outbound {
    pub header: BeamHeader,
    pub body: BeamBody,
}

fn read_failed(e: &std::io::Error) -> AppError {
    beam_error(
        ErrorCode::FsError,
        &format!("Read failed: {e}"),
        "beamReadFailed",
    )
}

/// Compute a stable content identity without buffering the file in memory.
pub(super) fn file_digest(
    path: &Path,
    expected_len: u64,
    is_cancelled: &dyn Fn() -> bool,
) -> Result<String, AppError> {
    use sha2::{Digest, Sha256};
    let mut file = File::open(path).map_err(|e| read_failed(&e))?;
    let mut hash = Sha256::new();
    let mut buf = vec![0; CHUNK_BYTES];
    let mut remaining = expected_len;
    loop {
        if is_cancelled() {
            return Err(cancelled());
        }
        let n = file.read(&mut buf).map_err(|e| read_failed(&e))?;
        if n as u64 > remaining || (n == 0 && remaining != 0) {
            return Err(protocol("File size changed during transfer"));
        }
        remaining -= n as u64;
        if n == 0 {
            return Ok(super::hex(&hash.finalize()));
        }
        hash.update(&buf[..n]);
    }
}

fn write_failed(e: &std::io::Error) -> AppError {
    AppError::new(ErrorCode::FsError, format!("Write failed: {e}"))
}

fn joined(e: &tokio::task::JoinError) -> AppError {
    AppError::new(ErrorCode::InternalError, e.to_string())
}

/// Resolves once the cancel flag flips; never resolves if the owner is gone.
pub(crate) async fn wait_cancelled(cancel: &mut watch::Receiver<bool>) {
    if cancel.wait_for(|c| *c).await.is_err() {
        std::future::pending::<()>().await;
    }
}

/// Opens a Beam stream, sends `out`, and waits for the receiver's receipt.
pub(crate) async fn send_outbound(
    conn: &Connection,
    out: &Outbound,
    progress: &mut (dyn FnMut(u64) + Send),
    cancel: &mut watch::Receiver<bool>,
) -> Result<(), AppError> {
    let (mut send, mut recv) = open_tagged_bi(conn, STREAM_TAG_BEAM).await?;
    let _ = send.set_priority(BEAM_STREAM_PRIORITY);
    let outcome = tokio::select! {
        r = drive(&mut send, &mut recv, out, progress) => Some(r),
        () = wait_cancelled(cancel) => None,
    };
    if let Some(result) = outcome {
        return result;
    }
    let _ = send.reset(CANCEL_CODE.into());
    Err(cancelled())
}

async fn drive(
    send: &mut SendStream,
    recv: &mut RecvStream,
    out: &Outbound,
    progress: &mut (dyn FnMut(u64) + Send),
) -> Result<(), AppError> {
    write_header(send, &out.header).await?;
    let total = out.header.total();
    let start = if out.header.resumable {
        read_offset(recv).await?.min(total)
    } else {
        0
    };
    progress(start);
    match &out.body {
        BeamBody::Memory(parts) => {
            for part in parts {
                send.write_all(part).await.map_err(|e| write_err(&e))?;
            }
            progress(total);
        }
        BeamBody::File(path) => stream_file(send, path, start, total, progress).await?,
    }
    await_receipt(send, recv, total - start, total).await
}

async fn stream_file(
    send: &mut SendStream,
    path: &Path,
    start: u64,
    total: u64,
    progress: &mut (dyn FnMut(u64) + Send),
) -> Result<(), AppError> {
    let path = path.to_path_buf();
    let mut file = tokio::task::spawn_blocking(move || {
        let mut f = File::open(&path)?;
        f.seek(SeekFrom::Start(start))?;
        Ok::<_, std::io::Error>(f)
    })
    .await
    .map_err(|e| joined(&e))?
    .map_err(|e| read_failed(&e))?;
    let mut written = start;
    while written < total {
        let want =
            usize::try_from((total - written).min(CHUNK_BYTES as u64)).unwrap_or(CHUNK_BYTES);
        let (f, chunk) = tokio::task::spawn_blocking(move || {
            let mut buf = vec![0_u8; want];
            let read = file.read_exact(&mut buf).map(|()| buf);
            (file, read)
        })
        .await
        .map_err(|e| joined(&e))?;
        file = f;
        let chunk = chunk.map_err(|e| read_failed(&e))?;
        send.write_all(&chunk).await.map_err(|e| write_err(&e))?;
        written += want as u64;
        progress(written);
    }
    Ok(())
}

/// Opens (or reuses) a `.part` file and returns the offset to resume from.
pub(crate) fn open_part(path: &Path, total: u64) -> Result<(File, u64), AppError> {
    let mut file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)
        .map_err(|e| write_failed(&e))?;
    let existing = file.metadata().map_or(0, |m| m.len());
    let start = if existing <= total { existing } else { 0 };
    file.set_len(start).map_err(|e| write_failed(&e))?;
    file.seek(SeekFrom::Start(start))
        .map_err(|e| write_failed(&e))?;
    Ok((file, start))
}

/// Streams the remaining body into `file`, flushing in `CHUNK_BYTES` blocks.
pub(crate) async fn receive_into_file(
    recv: &mut RecvStream,
    mut file: File,
    start: u64,
    total: u64,
    progress: &mut (dyn FnMut(u64) + Send),
) -> Result<(), AppError> {
    let mut received = start;
    let mut buf = vec![0_u8; CHUNK_BYTES];
    while received < total {
        let want =
            usize::try_from((total - received).min(CHUNK_BYTES as u64)).unwrap_or(CHUNK_BYTES);
        let mut filled = 0;
        while filled < want {
            match recv
                .read(&mut buf[filled..want])
                .await
                .map_err(|e| read_err(&e))?
            {
                Some(n) => filled += n,
                None => return Err(protocol("Incomplete Beam body")),
            }
        }
        let (f, b, written) = tokio::task::spawn_blocking(move || {
            let written = file.write_all(&buf[..filled]);
            (file, buf, written)
        })
        .await
        .map_err(|e| joined(&e))?;
        file = f;
        buf = b;
        written.map_err(|e| write_failed(&e))?;
        received += filled as u64;
        progress(received);
    }
    Ok(())
}
