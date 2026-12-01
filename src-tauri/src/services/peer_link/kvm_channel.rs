use super::kvm_wire::{KvmControlFrame, PointerSample};
use super::transport::{open_tagged_uni, write_json_frame, STREAM_TAG_KVM_CTRL};
use quinn::Connection;
use std::time::Duration;
use tokio::sync::{mpsc, watch};

/// One ordered stream per connection for transitions and keys. Desktop motion uses datagrams.
/// A reliable final sample also delivers a stationary cursor when its last datagram was lost.
pub(crate) struct KvmChannel {
    controls: mpsc::Sender<QueuedControl>,
    latest: watch::Sender<Option<PointerSample>>,
}

struct QueuedControl {
    frame: KvmControlFrame,
    last_motion: Option<PointerSample>,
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
        let mut last_motion = None;
        if let KvmControlFrame::ScreenLeave { returned_capture } = &frame {
            // Take this capture's tail before the next entry can replace the watch value.
            self.latest.send_if_modified(|latest| {
                last_motion = latest.take_if(|p| returned_capture.is_none_or(|id| id == p.capture));
                last_motion.is_some()
            });
        }
        if self
            .controls
            .try_send(QueuedControl { frame, last_motion })
            .is_err()
        {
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
    mut controls: mpsc::Receiver<QueuedControl>,
    mut points: watch::Receiver<Option<PointerSample>>,
) -> Result<(), crate::error::AppError> {
    let mut stream = open_tagged_uni(conn, STREAM_TAG_KVM_CTRL).await?;
    let timer = tokio::time::sleep(Duration::ZERO);
    tokio::pin!(timer);
    let mut pending = None;
    let mut last_reliable = None;
    loop {
        tokio::select! {
            biased;
            _ = conn.closed() => break,
            next = controls.recv() => {
                let Some(QueuedControl { frame, last_motion }) = next else { break };
                match &frame {
                    KvmControlFrame::ScreenEnter { pointer, .. } => {
                        pending = None;
                        last_reliable = Some(*pointer);
                    }
                    KvmControlFrame::Pointer { pointer } => {
                        write_motion(&mut stream, &mut last_reliable, Some(*pointer)).await?;
                        continue;
                    }
                    KvmControlFrame::ScreenLeave { returned_capture } => {
                        write_motion(&mut stream, &mut last_reliable, last_motion).await?;
                        if returned_capture.is_none_or(|id| last_reliable.is_some_and(|p| p.capture == id)) {
                            pending = None;
                            last_reliable = None;
                        }
                    }
                    _ => {}
                }
                write_json_frame(&mut stream, &frame).await?;
            }
            change = points.changed() => {
                if change.is_err() { break; }
                pending = *points.borrow_and_update();
                timer.as_mut().reset(tokio::time::Instant::now() + Duration::from_millis(24));
            }
            () = &mut timer, if pending.is_some() => {
                write_motion(&mut stream, &mut last_reliable, pending.take()).await?;
            }
        }
    }
    let _ = stream.finish();
    Ok(())
}

async fn write_motion(
    stream: &mut quinn::SendStream,
    last: &mut Option<PointerSample>,
    sample: Option<PointerSample>,
) -> Result<(), crate::error::AppError> {
    if let Some(pointer) = sample.filter(|p| last.is_some_and(|previous| p.is_newer_than(previous)))
    {
        write_json_frame(stream, &KvmControlFrame::Pointer { pointer }).await?;
        *last = Some(pointer);
    }
    Ok(())
}
