use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use quinn::Connection;
use tokio::sync::{watch, Notify};

use super::kvm_wire::{merge_wheel, KvmControlFrame, PointerSample, CONTROL_QUEUE_CAPACITY};
use super::transport::{open_tagged_uni, write_json_frame, STREAM_TAG_KVM_CTRL};

const KVM_CONTROL_STREAM_PRIORITY: i32 = 100;

/// One ordered stream per connection for transitions and keys. Desktop motion uses datagrams.
/// A reliable final sample also delivers a stationary cursor when its last datagram was lost.
pub(crate) struct KvmChannel {
    controls: Arc<ControlQueue>,
    latest: watch::Sender<Option<PointerSample>>,
}

struct QueuedControl {
    frame: KvmControlFrame,
    last_motion: Option<PointerSample>,
}

struct ControlQueue {
    items: Mutex<VecDeque<QueuedControl>>,
    closed: AtomicBool,
    notify: Notify,
}

impl ControlQueue {
    fn new() -> Self {
        Self {
            items: Mutex::new(VecDeque::with_capacity(64)),
            closed: AtomicBool::new(false),
            notify: Notify::new(),
        }
    }

    fn push(&self, frame: KvmControlFrame, last_motion: Option<PointerSample>) {
        if self.closed.load(Ordering::Acquire) {
            return;
        }
        let Ok(mut items) = self.items.lock() else {
            return;
        };
        if let Some(back) = items.back_mut() {
            if back.last_motion.is_none() && merge_wheel(&mut back.frame, &frame) {
                return;
            }
        }
        if items.len() >= CONTROL_QUEUE_CAPACITY {
            return;
        }
        items.push_back(QueuedControl { frame, last_motion });
        drop(items);
        self.notify.notify_one();
    }

    fn close(&self) {
        self.closed.store(true, Ordering::Release);
        self.notify.notify_waiters();
    }

    async fn recv(&self) -> Option<QueuedControl> {
        loop {
            let notified = self.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            {
                let mut items = self.items.lock().ok()?;
                if let Some(item) = items.pop_front() {
                    return Some(item);
                }
                if self.closed.load(Ordering::Acquire) {
                    return None;
                }
            }
            notified.await;
        }
    }
}

impl Drop for KvmChannel {
    fn drop(&mut self) {
        self.controls.close();
    }
}

impl KvmChannel {
    pub fn new(conn: Connection) -> Self {
        let controls = Arc::new(ControlQueue::new());
        let rx = Arc::clone(&controls);
        let (latest, points) = watch::channel(None);
        tokio::spawn(async move {
            if run(&conn, rx, points).await.is_err() {
                conn.close(0u32.into(), b"input-stream-ended");
            }
        });
        Self { controls, latest }
    }
    pub fn control(&self, _conn: &Connection, frame: KvmControlFrame) {
        let mut last_motion = None;
        if let KvmControlFrame::ScreenLeave { returned_capture } = &frame {
            // Take this capture's tail before the next entry can replace the watch value.
            self.latest.send_if_modified(|latest| {
                last_motion = latest.take_if(|p| returned_capture.is_none_or(|id| id == p.capture));
                last_motion.is_some()
            });
        }
        self.controls.push(frame, last_motion);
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
    controls: Arc<ControlQueue>,
    mut points: watch::Receiver<Option<PointerSample>>,
) -> Result<(), crate::error::AppError> {
    let mut stream = open_tagged_uni(conn, STREAM_TAG_KVM_CTRL).await?;
    let _ = stream.set_priority(KVM_CONTROL_STREAM_PRIORITY);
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::peer_link::kvm_pointer::Point;
    use crate::services::peer_link::kvm_wire::SCROLL_PHASE_CHANGED;

    fn wheel_frame(seq: u32, dx: i32, dy: i32) -> KvmControlFrame {
        KvmControlFrame::Wheel {
            pointer: PointerSample {
                capture: 7,
                seq,
                point: Point::new(10, 20),
            },
            dx,
            dy,
            px: 0.0,
            py: 0.0,
            phase: SCROLL_PHASE_CHANGED,
            momentum: 0,
        }
    }

    #[tokio::test]
    async fn control_queue_merges_wheel_and_drops_excess_without_closing(
    ) -> Result<(), &'static str> {
        let queue = ControlQueue::new();
        for seq in 1..=5 {
            queue.push(wheel_frame(seq, 10, -20), None);
        }
        let first = queue.recv().await.ok_or("merged wheel")?;
        assert!(matches!(
            first.frame,
            KvmControlFrame::Wheel {
                dx: 50,
                dy: -100,
                ..
            }
        ));

        for seq in 0..CONTROL_QUEUE_CAPACITY {
            queue.push(
                KvmControlFrame::Ack {
                    capture: u64::try_from(seq).unwrap_or(0),
                },
                None,
            );
        }
        // Overflow drops only the newest frame while keeping the queue open.
        queue.push(KvmControlFrame::Ack { capture: 999_999 }, None);
        assert!(!queue.closed.load(Ordering::Acquire));
        let len = queue.items.lock().map_or(0, |items| items.len());
        assert_eq!(len, CONTROL_QUEUE_CAPACITY);
        Ok(())
    }
}
