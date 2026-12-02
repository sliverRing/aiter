use std::io::BufReader;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

mod process;
pub use process::resolve_kvm_sidecar_binary;
use process::{apply_no_window_flags, reap_child_in_background, ManagedKvmChild};

use serde::Deserialize;

use crate::contracts::{KvmCaptureIssue, KvmCorner, PeerKvmStatus};
use crate::error::{AppError, ErrorCode};

use super::kvm_pointer::{DisplayRect, Screen};
use super::kvm_wire::{
    queue_sidecar_frame, read_sidecar_frame, write_sidecar_frame_buf, KvmControlFrame,
    KvmEdgeTarget, PointerSample, SidecarIpcFrame, SidecarOutbox, CONTROL_QUEUE_CAPACITY,
};

/// Period of helper heartbeats and of receiver acknowledgements.
const HEARTBEAT_INTERVAL: Duration = Duration::from_millis(150);
/// A sending capture with no acknowledgement for this long returns the pointer home.
const ACK_TIMEOUT: Duration = Duration::from_millis(500);
/// The first acknowledgement may wait for the receiver to start its helper.
const FIRST_ACK_TIMEOUT: Duration = Duration::from_millis(1500);

/// A verified grant for one transport connection. Revoking it invalidates in-flight handlers too.
#[derive(Debug)]
pub struct InputPeer {
    pub node_id: String,
    pub connection: usize,
    allowed: AtomicBool,
}
impl InputPeer {
    pub fn new(node_id: &str, connection: usize, allowed: bool) -> Self {
        Self {
            node_id: node_id.into(),
            connection,
            allowed: AtomicBool::new(allowed),
        }
    }
    pub fn allowed(&self) -> bool {
        self.allowed.load(Ordering::Acquire)
    }
    pub fn revoke(&self) {
        self.allowed.store(false, Ordering::Release);
    }
}
pub trait KvmOutboundSink: Send + Sync {
    fn input_peer(&self, node_id: &str) -> Option<Arc<InputPeer>>;
    fn on_master_datagram(&self, peer: &InputPeer, pointer: PointerSample);
    fn on_master_control(&self, peer: &InputPeer, frame: KvmControlFrame);
    /// The pointer just left this device for the peer.
    fn on_clipboard_departure(&self, peer: &InputPeer);
    fn on_screen_changed(&self);
    fn on_state_changed(&self);
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProbeOutput {
    accessibility_granted: bool,
    width: u32,
    height: u32,
    displays: Vec<DisplayRect>,
    #[serde(default)]
    scale_milli: u32,
}

#[derive(Debug, Default)]
enum InputRole {
    #[default]
    Local,
    Sending {
        peer: Arc<InputPeer>,
        name: String,
        capture: u64,
        entered: Instant,
        last_ack: Option<Instant>,
    },
    Receiving {
        peer: Arc<InputPeer>,
        capture: u64,
    },
}

impl InputRole {
    /// Whether a sending capture has heard nothing from its receiver for too long.
    fn link_silent(&self, now: Instant) -> bool {
        match self {
            Self::Sending {
                entered, last_ack, ..
            } => last_ack.map_or_else(
                || now.saturating_duration_since(*entered) > FIRST_ACK_TIMEOUT,
                |at| now.saturating_duration_since(at) > ACK_TIMEOUT,
            ),
            _ => false,
        }
    }
}

pub struct KvmCoordinator {
    enabled: AtomicBool,
    auto_requested: AtomicBool,
    daemon_running: AtomicBool,
    daemon_generation: AtomicU64,
    cursor_locked: AtomicBool,
    accessibility_granted: AtomicBool,
    probe_inflight: AtomicBool,
    probe_lock: Mutex<()>,
    geometry: Mutex<Screen>,
    role: Mutex<InputRole>,
    cached_targets: Mutex<Vec<KvmEdgeTarget>>,
    capture_issue: Mutex<Option<KvmCaptureIssue>>,
    child_stdin: Mutex<Option<Arc<SidecarOutbox>>>,
    child_proc: Mutex<Option<ManagedKvmChild>>,
}

impl Default for KvmCoordinator {
    fn default() -> Self {
        Self::new()
    }
}

impl KvmCoordinator {
    pub fn new() -> Self {
        let default_granted = cfg!(target_os = "windows");
        Self {
            enabled: AtomicBool::new(false),
            auto_requested: AtomicBool::new(false),
            daemon_running: AtomicBool::new(false),
            daemon_generation: AtomicU64::new(0),
            cursor_locked: AtomicBool::new(false),
            accessibility_granted: AtomicBool::new(default_granted),
            probe_inflight: AtomicBool::new(false),
            probe_lock: Mutex::default(),
            geometry: Mutex::new(Screen::new(0, 0, vec![])),
            role: Mutex::new(InputRole::Local),
            cached_targets: Mutex::new(Vec::new()),
            capture_issue: Mutex::new(None),
            child_stdin: Mutex::new(None),
            child_proc: Mutex::new(None),
        }
    }

    pub const fn is_supported_platform() -> bool {
        cfg!(any(target_os = "macos", target_os = "windows"))
    }

    pub fn refresh_probe(&self, prompt: bool) -> Result<bool, AppError> {
        let _guard = self
            .probe_lock
            .lock()
            .map_err(|e| AppError::new(ErrorCode::KvmAccessCheckFailed, e.to_string()))?;
        if !Self::is_supported_platform() {
            return Ok(false);
        }
        let bin = resolve_kvm_sidecar_binary().ok_or_else(|| {
            AppError::new(
                ErrorCode::KvmAccessCheckFailed,
                "KVM permission helper unavailable",
            )
        })?;
        let mut cmd = Command::new(bin);
        cmd.arg(if prompt {
            "--prompt-accessibility"
        } else {
            "--check-accessibility"
        })
        .stdin(Stdio::null())
        .stderr(Stdio::null());
        apply_no_window_flags(&mut cmd);
        let output = cmd
            .output()
            .map_err(|e| AppError::new(ErrorCode::KvmAccessCheckFailed, e.to_string()))?;
        if !output.status.success() {
            return Err(AppError::new(
                ErrorCode::KvmAccessCheckFailed,
                "KVM permission check failed",
            ));
        }
        let parsed: ProbeOutput = serde_json::from_slice(&output.stdout)
            .map_err(|e| AppError::new(ErrorCode::KvmAccessCheckFailed, e.to_string()))?;
        self.accessibility_granted
            .store(parsed.accessibility_granted, Ordering::Relaxed);
        let mut screen = Screen::new(
            i32::try_from(parsed.width).unwrap_or_default(),
            i32::try_from(parsed.height).unwrap_or_default(),
            vec![],
        );
        screen.displays = parsed.displays;
        screen.scale_milli = parsed.scale_milli;
        self.update_geometry(screen);
        Ok(parsed.accessibility_granted)
    }

    /// Refreshes the permission probe on its own thread so no caller waits for a process.
    /// A new grant re-runs the last automatic reconcile.
    pub fn refresh_probe_in_background(self: &Arc<Self>, sink: &Weak<dyn KvmOutboundSink>) {
        if !Self::is_supported_platform() || self.probe_inflight.swap(true, Ordering::AcqRel) {
            return;
        }
        let coord = Arc::clone(self);
        let sink = sink.clone();
        let spawned = std::thread::Builder::new()
            .name("aiter-kvm-probe".into())
            .spawn(move || {
                let before = coord.accessibility_granted.load(Ordering::Relaxed);
                let granted = coord.refresh_probe(false).unwrap_or(false);
                coord.probe_inflight.store(false, Ordering::Release);
                if granted && !before {
                    if coord.auto_requested.load(Ordering::Relaxed) {
                        let targets = coord
                            .cached_targets
                            .lock()
                            .map_or_else(|_| Vec::new(), |t| t.clone());
                        coord.reconcile_auto(true, targets, &sink);
                    }
                    if let Some(s) = sink.upgrade() {
                        s.on_state_changed();
                    }
                }
            });
        if spawned.is_err() {
            self.probe_inflight.store(false, Ordering::Release);
        }
    }

    pub fn status(&self) -> PeerKvmStatus {
        let (local_screen_width, local_screen_height) = self.local_screen_size();
        let (active_target_node_id, active_target_name) = self
            .role
            .lock()
            .ok()
            .and_then(|role| match &*role {
                InputRole::Sending { peer, name, .. } => {
                    Some((Some(peer.node_id.clone()), Some(name.clone())))
                }
                _ => None,
            })
            .unwrap_or_default();

        PeerKvmStatus {
            supported: Self::is_supported_platform(),
            accessibility_granted: self.accessibility_granted.load(Ordering::Relaxed),
            enabled: self.enabled.load(Ordering::Relaxed),
            daemon_running: self.daemon_running.load(Ordering::Relaxed),
            active_target_node_id,
            active_target_name,
            cursor_locked: self.cursor_locked.load(Ordering::Relaxed),
            protected_corners: self.corners(),
            local_screen_width,
            local_screen_height,
            capture_issue: self.capture_issue.lock().ok().and_then(|issue| *issue),
        }
    }

    /// Whether this node is currently sending input to, or receiving input from, `node_id`.
    pub fn is_active_with(&self, node_id: &str) -> bool {
        self.role.lock().is_ok_and(|role| match &*role {
            InputRole::Sending { peer, .. } | InputRole::Receiving { peer, .. } => {
                peer.node_id == node_id
            }
            InputRole::Local => false,
        })
    }

    pub fn toggle_cursor_lock(&self) -> PeerKvmStatus {
        let prev = self.cursor_locked.load(Ordering::SeqCst);
        let next = !prev;
        self.cursor_locked.store(next, Ordering::SeqCst);
        let targets = self
            .cached_targets
            .lock()
            .ok()
            .map_or_else(Vec::new, |g| g.clone());
        self.push_master_config(targets);
        self.status()
    }

    pub fn set_corners(&self, corners: Vec<KvmCorner>) {
        if let Ok(mut stored) = self.geometry.lock() {
            stored.corners = corners;
        }
    }
    pub fn corners(&self) -> Vec<KvmCorner> {
        self.geometry
            .lock()
            .map_or_else(|_| Vec::new(), |g| g.corners.clone())
    }
    pub fn local_screen(&self) -> Screen {
        self.geometry
            .lock()
            .map_or_else(|_| Screen::new(0, 0, vec![]), |g| g.clone())
    }
    fn update_geometry(&self, mut screen: Screen) -> bool {
        if !screen.valid() {
            return false;
        }
        self.geometry.lock().is_ok_and(|mut g| {
            screen.corners.clone_from(&g.corners);
            if *g == screen {
                false
            } else {
                *g = screen;
                true
            }
        })
    }
    pub fn peer_disconnected(&self, previous: &Arc<InputPeer>) {
        if let Ok(mut role) = self.role.lock() {
            match &*role {
                InputRole::Sending { peer, .. } if Arc::ptr_eq(peer, previous) => {
                    self.send_to_sidecar(&SidecarIpcFrame::Control(
                        KvmControlFrame::ForceReleaseMaster,
                    ));
                }
                InputRole::Receiving { peer, .. } if Arc::ptr_eq(peer, previous) => {
                    self.send_to_sidecar(&SidecarIpcFrame::Control(KvmControlFrame::ScreenLeave {
                        returned_capture: None,
                    }));
                    self.send_to_sidecar(&SidecarIpcFrame::Control(
                        KvmControlFrame::ForceReleaseMaster,
                    ));
                }
                _ => return,
            }
            *role = InputRole::Local;
        }
    }
    fn end_session(&self, sink: &Weak<dyn KvmOutboundSink>) {
        let prev = self
            .role
            .lock()
            .map_or(InputRole::Local, |mut role| std::mem::take(&mut *role));
        if let Some(sink) = sink.upgrade() {
            match prev {
                InputRole::Sending { peer, .. } => {
                    sink.on_master_control(
                        &peer,
                        KvmControlFrame::ScreenLeave {
                            returned_capture: None,
                        },
                    );
                }
                InputRole::Receiving { peer, capture } => {
                    sink.on_master_control(&peer, KvmControlFrame::CaptureRejected { capture });
                }
                InputRole::Local => {}
            }
        }
    }
    pub fn local_screen_size(&self) -> (u32, u32) {
        self.geometry.lock().map_or((0, 0), |g| {
            (g.width.unsigned_abs(), g.height.unsigned_abs())
        })
    }

    pub fn reconcile_auto(
        self: &Arc<Self>,
        should_run: bool,
        targets: Vec<KvmEdgeTarget>,
        sink: &Weak<dyn KvmOutboundSink>,
    ) {
        if let Ok(mut guard) = self.cached_targets.lock() {
            guard.clone_from(&targets);
        }
        self.auto_requested.store(should_run, Ordering::Relaxed);
        if !Self::is_supported_platform() || !should_run {
            if self.daemon_running.load(Ordering::Relaxed) || self.enabled.load(Ordering::Relaxed) {
                self.stop_all(sink);
            }
            return;
        }
        if !self.accessibility_granted.load(Ordering::Relaxed) {
            self.enabled.store(false, Ordering::SeqCst);
            self.refresh_probe_in_background(sink);
            return;
        }
        self.enabled.store(true, Ordering::SeqCst);
        // The same helper also serves incoming control, so it stays warm while KVM is enabled.
        if self.ensure_daemon_spawned(sink).is_ok() {
            self.push_master_config(targets);
        }
    }

    pub fn ensure_slave_ready(self: &Arc<Self>, sink: &Weak<dyn KvmOutboundSink>) -> bool {
        if !Self::is_supported_platform() {
            return false;
        }
        if self.daemon_running.load(Ordering::Relaxed) {
            return true;
        }
        if !self.accessibility_granted.load(Ordering::Relaxed) {
            self.refresh_probe_in_background(sink);
            return false;
        }
        self.ensure_daemon_spawned(sink).is_ok()
    }

    pub fn handle_remote_control(
        self: &Arc<Self>,
        from: &Arc<InputPeer>,
        frame: KvmControlFrame,
        sink: &Weak<dyn KvmOutboundSink>,
    ) {
        match frame {
            KvmControlFrame::ScreenEnter { pointer, .. } => {
                self.handle_remote_enter(from, frame, pointer, sink);
            }
            KvmControlFrame::CaptureRejected { capture } => {
                self.handle_remote_rejected(from, frame, capture, sink);
            }
            KvmControlFrame::ScreenLeave { returned_capture } => {
                self.handle_remote_leave(from, frame, returned_capture, sink);
            }
            KvmControlFrame::Ack { capture } => {
                if let Ok(mut role) = self.role.lock() {
                    if let InputRole::Sending {
                        peer,
                        capture: active,
                        last_ack,
                        ..
                    } = &mut *role
                    {
                        if Arc::ptr_eq(peer, from) && *active == capture {
                            *last_ack = Some(Instant::now());
                        }
                    }
                }
            }
            KvmControlFrame::ReleaseAllKeys
            | KvmControlFrame::MouseButton { .. }
            | KvmControlFrame::KeyHid { .. }
            | KvmControlFrame::Pointer { .. }
            | KvmControlFrame::Wheel { .. } => {
                if let Ok(role) = self.role.lock() {
                    if from.allowed()
                        && matches!(&*role,InputRole::Receiving{peer,..} if Arc::ptr_eq(peer,from))
                    {
                        self.send_to_sidecar(&SidecarIpcFrame::Control(frame));
                    }
                }
            }
            _ => {}
        }
    }

    fn handle_remote_enter(
        self: &Arc<Self>,
        from: &Arc<InputPeer>,
        frame: KvmControlFrame,
        pointer: PointerSample,
        sink: &Weak<dyn KvmOutboundSink>,
    ) {
        if from.allowed() && self.ensure_slave_ready(sink) {
            if let Ok(mut role) = self.role.lock() {
                if from.allowed()
                    && (matches!(*role, InputRole::Local)
                        || matches!(&*role, InputRole::Receiving { peer, .. } if Arc::ptr_eq(peer, from)))
                {
                    if self.send_to_sidecar(&SidecarIpcFrame::Control(frame)) {
                        *role = InputRole::Receiving {
                            peer: from.clone(),
                            capture: pointer.capture,
                        };
                        drop(role);
                        if let Some(s) = sink.upgrade() {
                            s.on_master_control(
                                from,
                                KvmControlFrame::Ack {
                                    capture: pointer.capture,
                                },
                            );
                        }
                        return;
                    }
                    *role = InputRole::Local;
                }
            }
        }
        if let Some(s) = sink.upgrade() {
            s.on_master_control(
                from,
                KvmControlFrame::CaptureRejected {
                    capture: pointer.capture,
                },
            );
        }
    }

    fn handle_remote_rejected(
        &self,
        from: &Arc<InputPeer>,
        frame: KvmControlFrame,
        capture: u64,
        sink: &Weak<dyn KvmOutboundSink>,
    ) {
        let Ok(mut role) = self.role.lock() else {
            return;
        };
        let InputRole::Sending {
            peer,
            capture: active,
            ..
        } = &*role
        else {
            return;
        };
        if !Arc::ptr_eq(peer, from) || *active != capture {
            return;
        }
        self.send_to_sidecar(&SidecarIpcFrame::Control(frame));
        *role = InputRole::Local;
        drop(role);
        if let Some(s) = sink.upgrade() {
            s.on_state_changed();
        }
    }

    fn handle_remote_leave(
        &self,
        from: &Arc<InputPeer>,
        frame: KvmControlFrame,
        returned_capture: Option<u64>,
        sink: &Weak<dyn KvmOutboundSink>,
    ) {
        let Ok(mut role) = self.role.lock() else {
            return;
        };
        let InputRole::Receiving { peer, capture } = &*role else {
            return;
        };
        if !from.allowed()
            || !Arc::ptr_eq(peer, from)
            || returned_capture.is_some_and(|id| id != *capture)
        {
            return;
        }
        let delivered = self.send_to_sidecar(&SidecarIpcFrame::Control(frame));
        *role = InputRole::Local;
        drop(role);
        // On a natural return the pointer has left this receiving device.
        if delivered && returned_capture.is_some() {
            if let Some(s) = sink.upgrade() {
                s.on_clipboard_departure(from);
            }
        }
    }
    pub fn handle_remote_datagram(&self, id: &str, connection: usize, pointer: PointerSample) {
        if let Ok(role) = self.role.lock() {
            if matches!(&*role,InputRole::Receiving{peer,capture} if peer.connection==connection && peer.node_id==id && peer.allowed() && *capture==pointer.capture)
            {
                self.send_to_sidecar(&SidecarIpcFrame::Datagram { pointer });
            }
        }
    }

    pub fn stop_all(&self, sink: &Weak<dyn KvmOutboundSink>) {
        let Ok(mut child_slot) = self.child_proc.lock() else {
            return;
        };
        self.daemon_generation.fetch_add(1, Ordering::SeqCst);
        self.enabled.store(false, Ordering::SeqCst);
        self.daemon_running.store(false, Ordering::SeqCst);
        if let Ok(mut issue) = self.capture_issue.lock() {
            *issue = None;
        }
        self.end_session(sink);
        if let Ok(mut guard) = self.child_stdin.lock() {
            if let Some(outbox) = guard.take() {
                let _ = queue_sidecar_frame(
                    &outbox,
                    SidecarIpcFrame::Control(KvmControlFrame::ForceReleaseMaster),
                );
                let _ = queue_sidecar_frame(
                    &outbox,
                    SidecarIpcFrame::Control(KvmControlFrame::ReleaseAllKeys),
                );
                outbox.close();
            }
        }
        if let Some(child) = child_slot.take() {
            // Closing stdin lets the native helper restore the pointer and release held inputs
            // while a detached thread reaps it without blocking async workers.
            reap_child_in_background(child, true);
        }
    }

    fn push_master_config(&self, targets: Vec<KvmEdgeTarget>) {
        let locked = self.cursor_locked.load(Ordering::Relaxed);
        self.send_to_sidecar(&SidecarIpcFrame::Control(
            KvmControlFrame::ConfigureMaster {
                targets,
                cursor_locked: locked,
                corners: self.corners(),
            },
        ));
    }

    fn send_to_sidecar(&self, frame: &SidecarIpcFrame) -> bool {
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

    fn ensure_daemon_spawned(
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
                    hb_coord.send_to_sidecar(&SidecarIpcFrame::Control(KvmControlFrame::Heartbeat));
                    hb_coord.tick_active_session(Instant::now(), &hb_sink);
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
                let Ok(_slot) = rd_coord.child_proc.lock() else {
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
                if let Ok(mut issue) = rd_coord.capture_issue.lock() {
                    *issue = None;
                }
                rd_coord.end_session(&rd_sink);
                if let Some(s) = rd_sink.upgrade() {
                    s.on_state_changed();
                }
            });
    }
}

#[cfg(test)]
mod tests;
