use super::kvm_wire::{KvmControlFrame, PointerSample};
use super::transport::{open_tagged_uni, write_json_frame, STREAM_TAG_KVM_CTRL};
use quinn::Connection;
use std::time::Duration;
use tokio::sync::{mpsc, watch};

/// One ordered stream per connection for transitions and keys. Desktop motion uses datagrams.
/// A reliable final sample also delivers a stationary cursor when its last datagram was lost.
pub(crate) struct KvmChannel {
    controls: mpsc::Sender<KvmControlFrame>,
    latest: watch::Sender<Option<PointerSample>>,
}
impl KvmChannel {
    pub fn new(conn: Connection) -> Self {
        let (controls, rx) = mpsc::channel(256);
        let (latest, points) = watch::channel(None);
        tokio::spawn(async move {
            if run(&conn, rx, points).await.is_err() {
                conn.close(0u32.into(), b"input-stream-ended");
            }
        });
        Self { controls, latest }
    }
    pub fn control(&self, conn: &Connection, frame: KvmControlFrame) {
        if self.controls.try_send(frame).is_err() {
            conn.close(0u32.into(), b"input-queue-full");
        }
    }
    pub fn motion(&self, conn: &Connection, pointer: PointerSample) {
        let _ = conn.send_datagram(pointer.encode().to_vec().into());
        if pointer.seq == 1 {
            // A datagram can arrive before ScreenEnter. Order the first move with entry as well.
            self.control(conn, KvmControlFrame::Pointer { pointer });
        } else {
            self.latest.send_replace(Some(pointer));
        }
    }
}
async fn run(
    conn: &Connection,
    mut controls: mpsc::Receiver<KvmControlFrame>,
    mut points: watch::Receiver<Option<PointerSample>>,
) -> Result<(), crate::error::AppError> {
    let mut stream = open_tagged_uni(conn, STREAM_TAG_KVM_CTRL).await?;
    let timer = tokio::time::sleep(Duration::ZERO);
    tokio::pin!(timer);
    let mut pending = None;
    loop {
        tokio::select! {
            biased;
            _ = conn.closed() => break,
            next = controls.recv() => {
                let Some(frame) = next else { break };
                write_json_frame(&mut stream, &frame).await?;
            }
            change = points.changed() => {
                if change.is_err() { break; }
                pending = *points.borrow_and_update();
                timer.as_mut().reset(tokio::time::Instant::now() + Duration::from_millis(24));
            }
            () = &mut timer, if pending.is_some() => {
                if let Some(pointer) = pending.take() {
                    write_json_frame(&mut stream, &KvmControlFrame::Pointer { pointer }).await?;
                }
            }
        }
    }
    let _ = stream.finish();
    Ok(())
}
