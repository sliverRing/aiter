use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use quinn::Connection;
use tokio::sync::{watch, Notify};

use super::kvm_wire::{
    encode_control_payload, merge_wheel, KvmControlFrame, PointerSample, CONTROL_QUEUE_CAPACITY,
    POINTER_PACKET_SIZE,
};
use super::transport::{open_tagged_uni, write_frame_bytes, STREAM_TAG_KVM_CTRL};

const KVM_CONTROL_STREAM_PRIORITY: i32 = 100;
const FALLBACK_CADENCE: Duration = Duration::from_millis(16);

/// One ordered stream per connection for transitions and keys. Desktop motion uses datagrams.
/// A reliable fixed-cadence stream mirrors motion when datagrams are lost or blocked, without
/// letting rapid mouse polling starve the deadline.
pub(crate) struct KvmChannel {
    controls: Arc<ControlQueue>,
    latest: watch::Sender<Option<PointerSample>>,
    datagram_fallback: Arc<AtomicBool>,
}

struct QueuedControl {
    frame: KvmControlFrame,
    last_motion: Option<PointerSample>,
}

struct ControlQueue {
    items: Mutex<VecDeque<QueuedControl>>,
    first_motion_capture: Mutex<Option<u64>>,
    closed: AtomicBool,
    notify: Notify,
}

impl ControlQueue {
    fn new() -> Self {
        Self {
            items: Mutex::new(VecDeque::with_capacity(64)),
            first_motion_capture: Mutex::new(None),
            closed: AtomicBool::new(false),
            notify: Notify::new(),
        }
    }

    fn reset_first_motion(&self) {
        if let Ok(mut slot) = self.first_motion_capture.lock() {
            *slot = None;
        }
    }

    fn claim_first_motion(&self, capture: u64) -> bool {
        let Ok(mut slot) = self.first_motion_capture.lock() else {
            return false;
        };
        if *slot == Some(capture) {
            false
        } else {
            *slot = Some(capture);
            true
        }
    }

    fn enqueue_control(
        &self,
        latest: &watch::Sender<Option<PointerSample>>,
        frame: KvmControlFrame,
    ) {
        let mut last_motion = None;
        if matches!(frame, KvmControlFrame::ScreenEnter { .. }) {
            self.reset_first_motion();
        } else if let KvmControlFrame::ScreenLeave { returned_capture } = &frame {
            // Take this capture's tail before the next entry can replace the watch value.
            latest.send_if_modified(|cur| {
                last_motion = cur.take_if(|p| returned_capture.is_none_or(|id| id == p.capture));
                last_motion.is_some()
            });
        }
        self.push(frame, last_motion);
    }

    fn enqueue_motion(
        &self,
        latest: &watch::Sender<Option<PointerSample>>,
        pointer: PointerSample,
    ) {
        if self.claim_first_motion(pointer.capture) || pointer.seq == 1 {
            // A datagram can arrive before ScreenEnter, or seq=1 can be coalesced in the sidecar outbox.
            self.enqueue_control(latest, KvmControlFrame::Pointer { pointer });
        } else {
            latest.send_replace(Some(pointer));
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
        let datagram_fallback = Arc::new(AtomicBool::new(false));
        let fallback_task = Arc::clone(&datagram_fallback);
        tokio::spawn(async move {
            if run(&conn, rx, points).await.is_err() {
                conn.close(0u32.into(), b"input-stream-ended");
            }
            fallback_task.store(false, Ordering::Relaxed);
        });
        Self {
            controls,
            latest,
            datagram_fallback,
        }
    }
    pub fn datagram_fallback_active(&self) -> bool {
        self.datagram_fallback.load(Ordering::Relaxed)
    }
    pub fn control(&self, _conn: &Connection, frame: KvmControlFrame) {
        self.controls.enqueue_control(&self.latest, frame);
    }
    pub fn motion(&self, conn: &Connection, pointer: PointerSample) {
        let oversized = conn
            .max_datagram_size()
            .is_some_and(|max| max < POINTER_PACKET_SIZE);
        let dgram_ok = !oversized && conn.send_datagram(pointer.encode().to_vec().into()).is_ok();
        self.datagram_fallback.store(!dgram_ok, Ordering::Relaxed);
        self.controls.enqueue_motion(&self.latest, pointer);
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
    let mut timer_armed = false;
    let mut pending = None;
    let mut last_reliable = None;
    let mut encode_buf = Vec::with_capacity(64);
    loop {
        tokio::select! {
            biased;
            _ = conn.closed() => break,
            next = controls.recv() => {
                let Some(QueuedControl { frame, last_motion }) = next else { break };
                match &frame {
                    KvmControlFrame::ScreenEnter { pointer, .. } => {
                        pending = None;
                        timer_armed = false;
                        last_reliable = Some(*pointer);
                    }
                    KvmControlFrame::Pointer { pointer } => {
                        write_motion(&mut stream, &mut last_reliable, Some(*pointer), &mut encode_buf).await?;
                        continue;
                    }
                    KvmControlFrame::ScreenLeave { returned_capture } => {
                        write_motion(&mut stream, &mut last_reliable, last_motion, &mut encode_buf).await?;
                        if returned_capture.is_none_or(|id| last_reliable.is_some_and(|p| p.capture == id)) {
                            pending = None;
                            timer_armed = false;
                            last_reliable = None;
                        }
                    }
                    _ => {}
                }
                write_control_wire(&mut stream, &frame, &mut encode_buf).await?;
            }
            () = &mut timer, if timer_armed && pending.is_some() => {
                timer_armed = false;
                write_motion(&mut stream, &mut last_reliable, pending.take(), &mut encode_buf).await?;
            }
            change = points.changed() => {
                if change.is_err() { break; }
                pending = *points.borrow_and_update();
                // Arm a fixed deadline only on idle -> pending transitions so rapid mouse polling
                // never pushes the fallback flush indefinitely into the future.
                if pending.is_some() && !timer_armed {
                    timer.as_mut().reset(tokio::time::Instant::now() + FALLBACK_CADENCE);
                    timer_armed = true;
                }
            }
        }
    }
    let _ = stream.finish();
    Ok(())
}

async fn write_control_wire(
    stream: &mut quinn::SendStream,
    frame: &KvmControlFrame,
    buf: &mut Vec<u8>,
) -> Result<(), crate::error::AppError> {
    encode_control_payload(frame, buf).map_err(|e| {
        crate::error::AppError::new(crate::error::ErrorCode::PeerLinkError, e.to_string())
    })?;
    write_frame_bytes(stream, buf).await
}

async fn write_motion(
    stream: &mut quinn::SendStream,
    last: &mut Option<PointerSample>,
    sample: Option<PointerSample>,
    buf: &mut Vec<u8>,
) -> Result<(), crate::error::AppError> {
    if let Some(pointer) = sample.filter(|p| last.is_some_and(|previous| p.is_newer_than(previous)))
    {
        write_control_wire(stream, &KvmControlFrame::Pointer { pointer }, buf).await?;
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

    #[tokio::test]
    async fn coalesced_first_motion_mirrors_reliably_behind_screen_enter(
    ) -> Result<(), &'static str> {
        let queue = ControlQueue::new();
        let (latest, _rx) = watch::channel(None);
        let entry = PointerSample {
            capture: 42,
            seq: 0,
            point: Point::new(0, 500),
        };
        queue.enqueue_control(
            &latest,
            KvmControlFrame::ScreenEnter {
                target_node_id: "peer-1".into(),
                pointer: entry,
                modifiers: 0,
            },
        );
        // Simulate seq=1,2 coalesced away inside the sidecar outbox before arrival here.
        let merged_first = PointerSample {
            capture: 42,
            seq: 3,
            point: Point::new(18, 500),
        };
        let later = PointerSample {
            capture: 42,
            seq: 4,
            point: Point::new(35, 500),
        };
        queue.enqueue_motion(&latest, merged_first);
        queue.enqueue_motion(&latest, later);

        let first = queue.recv().await.ok_or("ScreenEnter missing")?;
        assert!(matches!(first.frame, KvmControlFrame::ScreenEnter { .. }));
        let second = queue.recv().await.ok_or("reliable first Pointer missing")?;
        assert!(
            matches!(second.frame, KvmControlFrame::Pointer { pointer } if pointer == merged_first),
            "first post-entry motion with coalesced seq must be mirrored reliably behind ScreenEnter"
        );
        assert_eq!(queue.items.lock().map_or(99, |items| items.len()), 0);
        assert_eq!(*latest.borrow(), Some(later));
        Ok(())
    }

    #[tokio::test]
    async fn rapid_motion_does_not_starve_fixed_cadence_fallback_flush(
    ) -> Result<(), Box<dyn std::error::Error>> {
        use super::super::kvm_wire::decode_control_payload;
        use super::super::transport::{
            build_quic_client_config, build_quic_server_config, read_frame_bytes,
            STREAM_TAG_KVM_CTRL,
        };
        use crate::services::peer_link::identity::{NodeIdentity, PeerAdmissionGate};
        use tokio::io::AsyncReadExt;

        #[derive(Debug)]
        struct Allow;
        impl PeerAdmissionGate for Allow {
            fn is_peer_admitted(&self, _: &str) -> bool {
                true
            }
        }

        let server_id = NodeIdentity::from_seed([61; 32])?;
        let client_id = NodeIdentity::from_seed([62; 32])?;
        let server_cfg = build_quic_server_config(&server_id, Arc::new(Allow))?;
        let server = quinn::Endpoint::server(server_cfg, "127.0.0.1:0".parse()?)?;
        let addr = server.local_addr()?;

        let accept = tokio::spawn(async move {
            let inc = server.accept().await.ok_or("no accept")?;
            let conn = inc.await?;
            let mut recv = conn.accept_uni().await?;
            let tag = recv.read_u8().await?;
            assert_eq!(tag, STREAM_TAG_KVM_CTRL);
            let mut count = 0_u32;
            while let Ok(bytes) = read_frame_bytes(&mut recv, 64 * 1024).await {
                if let Ok(KvmControlFrame::Pointer { .. }) = decode_control_payload(&bytes) {
                    count += 1;
                    if count >= 2 {
                        return Ok::<_, Box<dyn std::error::Error + Send + Sync>>(count);
                    }
                }
            }
            Ok(count)
        });

        let client = quinn::Endpoint::client("127.0.0.1:0".parse()?)?;
        let client_cfg = build_quic_client_config(&client_id, Some(server_id.node_id))?;
        let conn = client
            .connect_with(client_cfg, addr, "peer.aiter.local")?
            .await?;
        let channel = KvmChannel::new(conn.clone());
        let entry = PointerSample {
            capture: 1,
            seq: 0,
            point: Point::new(0, 0),
        };
        channel.control(
            &conn,
            KvmControlFrame::ScreenEnter {
                target_node_id: "peer".into(),
                pointer: entry,
                modifiers: 0,
            },
        );
        // Feed 1ms updates continuously for 45ms; fixed cadence must flush reliable samples
        // repeatedly rather than resetting the deadline to zero-flush starvation.
        for seq in 1..=45_u32 {
            channel.motion(
                &conn,
                PointerSample {
                    capture: 1,
                    seq,
                    point: Point::new(seq.cast_signed(), seq.cast_signed()),
                },
            );
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        let received = tokio::time::timeout(Duration::from_secs(2), accept)
            .await?
            .map_err(|e| format!("join err: {e}"))?
            .map_err(|e| format!("server err: {e}"))?;
        assert!(
            received >= 2,
            "expected multiple cadence flushes, got {received}"
        );
        conn.close(0_u32.into(), b"done");
        Ok(())
    }
}
