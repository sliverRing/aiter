//! Non-blocking hand-off between an input producer (event tap, hook, pipe reader) and one
//! writer thread. Producers never wait on I/O: motion keeps only its latest value, every other
//! frame goes to a bounded queue, and a full queue drops the new frame instead of failing.

use std::collections::VecDeque;
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// Capacity of every ordered control queue on the input path.
pub const CONTROL_QUEUE_CAPACITY: usize = 1024;

#[derive(Debug, PartialEq)]
pub enum Outgoing<C, P> {
    Control(C),
    Pointer(P),
}

struct Inner<C, P> {
    controls: VecDeque<(u64, C)>,
    pointer: Option<(u64, P)>,
    next_order: u64,
    last_pointer_at: Option<Instant>,
    closed: bool,
    dropped: u64,
}

pub struct FrameOutbox<C, P> {
    inner: Mutex<Inner<C, P>>,
    ready: Condvar,
    capacity: usize,
    pointer_interval: Duration,
}

impl<C, P> FrameOutbox<C, P> {
    /// `pointer_interval` paces motion: a newer sample replaces a pending one until it is due.
    pub fn new(capacity: usize, pointer_interval: Duration) -> Self {
        Self {
            inner: Mutex::new(Inner {
                controls: VecDeque::new(),
                pointer: None,
                next_order: 0,
                last_pointer_at: None,
                closed: false,
                dropped: 0,
            }),
            ready: Condvar::new(),
            capacity: capacity.max(1),
            pointer_interval,
        }
    }

    fn lock(&self) -> Option<MutexGuard<'_, Inner<C, P>>> {
        self.inner.lock().ok()
    }

    /// Never blocks. Returns `false` and drops the frame when the queue is full or closed.
    pub fn push_control(&self, frame: C) -> bool {
        self.push_control_merging(frame, |_, _| false)
    }

    /// Like [`Self::push_control`], but first offers the frame to the newest queued control.
    /// `merge` returns `true` when it folded `next` into `queued`.
    pub fn push_control_merging(&self, frame: C, merge: impl FnOnce(&mut C, &C) -> bool) -> bool {
        let Some(mut inner) = self.lock() else {
            return false;
        };
        if inner.closed {
            return false;
        }
        if let Some((_, queued)) = inner.controls.back_mut() {
            if merge(queued, &frame) {
                return true;
            }
        }
        if inner.controls.len() >= self.capacity {
            inner.dropped = inner.dropped.saturating_add(1);
            return false;
        }
        let order = inner.next_order;
        inner.next_order = order.wrapping_add(1);
        inner.controls.push_back((order, frame));
        // A discrete control (such as ScreenEnter or MouseButton) resets motion pacing so the
        // very next pointer update leaves immediately without waiting for the coalesce window.
        inner.last_pointer_at = None;
        drop(inner);
        self.ready.notify_one();
        true
    }

    /// Replaces any motion sample that has not been written yet.
    pub fn set_pointer(&self, pointer: P) -> bool {
        let Some(mut inner) = self.lock() else {
            return false;
        };
        if inner.closed {
            return false;
        }
        let order = inner.next_order;
        inner.next_order = order.wrapping_add(1);
        inner.pointer = Some((order, pointer));
        drop(inner);
        self.ready.notify_one();
        true
    }

    /// Stops accepting frames. Already queued frames are still handed to the writer.
    pub fn close(&self) {
        if let Some(mut inner) = self.lock() {
            inner.closed = true;
        }
        self.ready.notify_all();
    }

    pub fn is_closed(&self) -> bool {
        self.lock().is_none_or(|inner| inner.closed)
    }

    pub fn dropped(&self) -> u64 {
        self.lock().map_or(0, |inner| inner.dropped)
    }

    /// Takes the next frame without waiting. Motion pacing is honoured.
    pub fn try_pop(&self) -> Option<Outgoing<C, P>> {
        let mut inner = self.lock()?;
        self.take_ready(&mut inner, Instant::now()).ok()
    }

    /// Waits for the next frame. Returns `None` once closed and drained.
    pub fn pop(&self) -> Option<Outgoing<C, P>> {
        let mut inner = self.lock()?;
        loop {
            match self.take_ready(&mut inner, Instant::now()) {
                Ok(item) => return Some(item),
                Err(_) if inner.closed => return None,
                Err(Some(wait)) => inner = self.ready.wait_timeout(inner, wait).ok()?.0,
                Err(None) => inner = self.ready.wait(inner).ok()?,
            }
        }
    }

    /// Frames leave in the order they were produced; motion keeps the slot of its latest update.
    fn take_ready(
        &self,
        inner: &mut Inner<C, P>,
        now: Instant,
    ) -> Result<Outgoing<C, P>, Option<Duration>> {
        let control_order = inner.controls.front().map(|(order, _)| *order);
        if let Some((pointer_order, _)) = inner.pointer {
            if control_order.is_some_and(|c| c < pointer_order) {
                return inner
                    .controls
                    .pop_front()
                    .map(|(_, frame)| Outgoing::Control(frame))
                    .ok_or(None);
            }
            let due = inner
                .last_pointer_at
                .map_or(now, |at| at + self.pointer_interval);
            // A pending sample older than the next control goes first to keep the order.
            if control_order.is_some() || now >= due {
                if let Some((_, pointer)) = inner.pointer.take() {
                    inner.last_pointer_at = Some(now);
                    return Ok(Outgoing::Pointer(pointer));
                }
            }
            return Err(Some(due.saturating_duration_since(now)));
        }
        inner
            .controls
            .pop_front()
            .map(|(_, frame)| Outgoing::Control(frame))
            .ok_or(None)
    }
}
