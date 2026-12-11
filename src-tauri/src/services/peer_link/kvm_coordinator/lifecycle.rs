use std::io::BufReader;
use std::process::{Command, Stdio};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use crate::contracts::KvmCaptureIssue;
use crate::error::{AppError, ErrorCode};

use super::super::kvm_wire::{
    queue_sidecar_frame, read_sidecar_frame, write_sidecar_frame_buf, KvmControlFrame,
    KvmEdgeTarget, SidecarIpcFrame, SidecarOutbox, CONTROL_QUEUE_CAPACITY,
};
use super::process::{
    apply_no_window_flags, reap_child_in_background, resolve_kvm_sidecar_binary, ManagedKvmChild,
};
use super::{KvmCoordinator, KvmOutboundSink, HEARTBEAT_INTERVAL};

impl KvmCoordinator {
    pub(super) fn push_master_config(&self, targets: Vec<KvmEdgeTarget>) {
        let locked = self.cursor_locked.load(Ordering::Relaxed);
        let edge_dwell_ms = self.edge_dwell_ms.load(Ordering::Relaxed);
        self.send_to_sidecar(&SidecarIpcFrame::Control(
            KvmControlFrame::ConfigureMaster {
                targets,
                cursor_locked: locked,
                corners: self.corners(),
                edge_dwell_ms,
            },
        ));
    }

    pub(super) fn send_to_sidecar(&self, frame: &SidecarIpcFrame) -> bool {
        let outbox = self
            .child_stdin
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().cloned());
        let Some(outbox) = outbox else {
            return false;
        };
        if queue_sidecar_frame(&outbox, frame.clone()) {
            return true;
        }
        if outbox.is_closed() {
            if let Ok(mut guard) = self.child_stdin.lock() {
                if guard.as_ref().is_some_and(|cur| Arc::ptr_eq(cur, &outbox)) {
                    guard.take();
                }
            }
        }
        false
    }

    pub(super) fn ensure_daemon_spawned(
        self: &Arc<Self>,
        sink: &Weak<dyn KvmOutboundSink>,
    ) -> Result<(), AppError> {
        let mut child_slot = self
            .child_proc
            .lock()
            .map_err(|e| AppError::new(ErrorCode::PeerLinkError, e.to_string()))?;
        if self.daemon_running.load(Ordering::SeqCst) {
            return Ok(());
        }
        if let Some(mut previous) = child_slot.take() {
            let _ = previous.child.kill();
            reap_child_in_background(previous, false);
        }
        let bin_path = resolve_kvm_sidecar_binary().ok_or_else(|| {
            AppError::new(
                ErrorCode::PeerLinkError,
                "aiter-kvm sidecar binary not found",
            )
        })?;
        let mut cmd = Command::new(bin_path);
        cmd.arg("--stdio")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        apply_no_window_flags(&mut cmd);

        let mut child = cmd.spawn().map_err(|e| {
            AppError::new(
                ErrorCode::PeerLinkError,
                format!("Failed to start aiter-kvm: {e}"),
            )
        })?;
        #[cfg(target_os = "windows")]
        let job = crate::services::windows_job::create_kill_on_close_for_pid(child.id());
        let mut stdin = child.stdin.take().ok_or_else(|| {
            AppError::new(ErrorCode::PeerLinkError, "Missing aiter-kvm stdin pipe")
        })?;
        let stdout = child.stdout.take().ok_or_else(|| {
            AppError::new(ErrorCode::PeerLinkError, "Missing aiter-kvm stdout pipe")
        })?;

        // Never wait for a slow native input pipe while holding the role or connection lock.
        let outbox = Arc::new(SidecarOutbox::new(CONTROL_QUEUE_CAPACITY, Duration::ZERO));
        let writer_outbox = Arc::clone(&outbox);
        let _ = std::thread::Builder::new()
            .name("aiter-kvm-stdin".into())
            .spawn(move || {
                let mut buf = Vec::with_capacity(64);
                while let Some(item) = writer_outbox.pop() {
                    let frame = SidecarIpcFrame::from(item);
                    if write_sidecar_frame_buf(&mut stdin, &frame, &mut buf).is_err() {
                        break;
                    }
                }
                writer_outbox.close();
            });
        if let Ok(mut g) = self.child_stdin.lock() {
            *g = Some(outbox);
        }

        *child_slot = Some(ManagedKvmChild {
            child,
            #[cfg(target_os = "windows")]
            _job: job,
        });
        let generation = self
            .daemon_generation
            .fetch_add(1, Ordering::SeqCst)
            .wrapping_add(1);
        self.daemon_running.store(true, Ordering::SeqCst);
        if let Ok(mut started) = self.daemon_started_at.lock() {
            *started = Some(Instant::now());
        }
        if let Ok(mut issue) = self.capture_issue.lock() {
            if *issue == Some(KvmCaptureIssue::DaemonCrashed) {
                *issue = None;
            }
        }
        self.spawn_sidecar_io_threads(generation, stdout, sink);
        Ok(())
    }

    fn spawn_sidecar_io_threads(
        self: &Arc<Self>,
        generation: u64,
        stdout: std::process::ChildStdout,
        sink: &Weak<dyn KvmOutboundSink>,
    ) {
        let hb_coord = Arc::clone(self);
        let hb_sink = sink.clone();
        let _ = std::thread::Builder::new()
            .name("aiter-kvm-hb".into())
            .spawn(move || {
                while hb_coord.daemon_running.load(Ordering::Relaxed)
                    && hb_coord.daemon_generation.load(Ordering::Acquire) == generation
                {
                    let now = Instant::now();
                    hb_coord.maybe_reset_stable_respawn_budget(now);
                    hb_coord.send_to_sidecar(&SidecarIpcFrame::Control(KvmControlFrame::Heartbeat));
                    hb_coord.tick_active_session(now, &hb_sink);
                    std::thread::sleep(HEARTBEAT_INTERVAL);
                }
            });

        let rd_coord = Arc::clone(self);
        let rd_sink = sink.clone();
        let _ = std::thread::Builder::new()
            .name("aiter-kvm-stdout".into())
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                while let Ok(frame) = read_sidecar_frame(&mut reader) {
                    if rd_coord.daemon_generation.load(Ordering::Acquire) != generation {
                        return;
                    }
                    rd_coord.dispatch_sidecar_stdout(frame, &rd_sink);
                }
                let Ok(slot) = rd_coord.child_proc.lock() else {
                    return;
                };
                if rd_coord.daemon_generation.load(Ordering::Acquire) != generation {
                    return;
                }
                rd_coord.daemon_running.store(false, Ordering::SeqCst);
                if let Ok(mut g) = rd_coord.child_stdin.lock() {
                    if let Some(o) = g.take() {
                        o.close();
                    }
                }
                let tripped_breaker = rd_coord.record_unexpected_exit();
                if let Ok(mut issue) = rd_coord.capture_issue.lock() {
                    *issue = tripped_breaker.then_some(KvmCaptureIssue::DaemonCrashed);
                }
                drop(slot);
                rd_coord.end_session(&rd_sink);
                if !tripped_breaker
                    && rd_coord.auto_requested.load(Ordering::Relaxed)
                    && rd_coord.accessibility_granted.load(Ordering::Relaxed)
                    && rd_coord.enabled.load(Ordering::Relaxed)
                {
                    let respawn_coord = Arc::clone(&rd_coord);
                    let respawn_sink = rd_sink.clone();
                    let attempt = rd_coord.respawn_attempts.fetch_add(1, Ordering::Relaxed);
                    let delay = Duration::from_millis(500_u64 << attempt.min(3));
                    let _ = std::thread::Builder::new()
                        .name("aiter-kvm-respawn".into())
                        .spawn(move || {
                            std::thread::sleep(delay);
                            if !respawn_coord.auto_requested.load(Ordering::Relaxed)
                                || !respawn_coord.accessibility_granted.load(Ordering::Relaxed)
                                || !respawn_coord.enabled.load(Ordering::Relaxed)
                                || respawn_coord.daemon_running.load(Ordering::Relaxed)
                            {
                                return;
                            }
                            let targets = respawn_coord
                                .cached_targets
                                .lock()
                                .ok()
                                .map_or_else(Vec::new, |t| t.clone());
                            if respawn_coord.ensure_daemon_spawned(&respawn_sink).is_ok() {
                                respawn_coord.push_master_config(targets);
                            }
                            if let Some(s) = respawn_sink.upgrade() {
                                s.on_state_changed();
                            }
                        });
                }
                if let Some(s) = rd_sink.upgrade() {
                    s.on_state_changed();
                }
            });
    }
}
