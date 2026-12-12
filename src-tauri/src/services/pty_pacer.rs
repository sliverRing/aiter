use std::sync::mpsc;
use std::time::{Duration, Instant};

const BURST_COALESCE_WINDOW: Duration = Duration::from_micros(2500);
const INTERACTIVE_IDLE_RESET: Duration = Duration::from_millis(8);
const INTERACTIVE_FAST_MAX_BYTES: usize = 4 * 1024;
const BURST_ENTER_THRESHOLD_BYTES: usize = 8 * 1024;
const COALESCE_MAX_BYTES: usize = 64 * 1024;
const DEC2026_BEGIN: &[u8] = b"\x1b[?2026h";
const DEC2026_END: &[u8] = b"\x1b[?2026l";

fn rfind_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack
        .windows(needle.len())
        .rposition(|window| window == needle)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Dec2026BatchBoundary {
    None,
    OpenFrame,
    ClosedFrame,
}

fn inspect_dec2026_boundary(buf: &[u8]) -> Dec2026BatchBoundary {
    let last_begin = rfind_subslice(buf, DEC2026_BEGIN);
    let last_end = rfind_subslice(buf, DEC2026_END);
    match (last_begin, last_end) {
        (Some(b), Some(e)) if b > e => Dec2026BatchBoundary::OpenFrame,
        (Some(_), None) => Dec2026BatchBoundary::OpenFrame,
        (_, Some(_)) => Dec2026BatchBoundary::ClosedFrame,
        (None, None) => Dec2026BatchBoundary::None,
    }
}

pub(crate) struct AdaptivePacer {
    burst_window_bytes: usize,
    last_flush_at: Option<Instant>,
}

impl AdaptivePacer {
    pub(crate) fn new() -> Self {
        Self {
            burst_window_bytes: 0,
            last_flush_at: None,
        }
    }

    pub(crate) fn coalesce_chunk(
        &mut self,
        rx: &mpsc::Receiver<Vec<u8>>,
        first: Vec<u8>,
        now: Instant,
    ) -> Vec<u8> {
        let mut batch = first;
        while batch.len() < COALESCE_MAX_BYTES {
            match rx.try_recv() {
                Ok(more) => batch.extend_from_slice(&more),
                Err(_) => break,
            }
        }

        self.finish_batch(batch, now, |deadline| {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return None;
            }
            rx.recv_timeout(remaining).ok()
        })
    }

    pub(super) fn finish_batch(
        &mut self,
        mut batch: Vec<u8>,
        now: Instant,
        mut wait_until: impl FnMut(Instant) -> Option<Vec<u8>>,
    ) -> Vec<u8> {
        if self
            .last_flush_at
            .is_none_or(|prev| now.saturating_duration_since(prev) >= INTERACTIVE_IDLE_RESET)
        {
            self.burst_window_bytes = 0;
        }
        self.burst_window_bytes = self.burst_window_bytes.saturating_add(batch.len());

        let boundary = inspect_dec2026_boundary(&batch);
        let should_coalesce = match boundary {
            Dec2026BatchBoundary::ClosedFrame => false,
            Dec2026BatchBoundary::OpenFrame => batch.len() < COALESCE_MAX_BYTES,
            Dec2026BatchBoundary::None => {
                batch.len() > INTERACTIVE_FAST_MAX_BYTES
                    || self.burst_window_bytes > BURST_ENTER_THRESHOLD_BYTES
            }
        };

        if should_coalesce {
            let deadline = Instant::now() + BURST_COALESCE_WINDOW;
            while batch.len() < COALESCE_MAX_BYTES {
                let Some(more) = wait_until(deadline) else {
                    break;
                };
                self.burst_window_bytes = self.burst_window_bytes.saturating_add(more.len());
                batch.extend_from_slice(&more);
                if inspect_dec2026_boundary(&batch) == Dec2026BatchBoundary::ClosedFrame {
                    break;
                }
            }
        }

        self.last_flush_at = Some(Instant::now());
        batch
    }
}
