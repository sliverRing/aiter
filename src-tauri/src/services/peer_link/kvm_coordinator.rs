use std::collections::VecDeque;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError, Weak};
use std::time::{Duration, Instant};

mod lifecycle;
mod process;
pub use process::resolve_kvm_sidecar_binary;
use process::{apply_no_window_flags, reap_child_in_background, ManagedKvmChild};

use serde::Deserialize;

use crate::contracts::{KvmCaptureIssue, KvmCorner, KvmPreferencesUpdate, PeerKvmStatus};
use crate::error::{AppError, ErrorCode};

use super::beam::CaptureOptions;
use super::kvm_pointer::{DisplayRect, Screen};
use super::kvm_wire::{
    queue_sidecar_frame, KvmControlFrame, KvmEdgeTarget, PointerSample, SidecarIpcFrame,
    SidecarOutbox,
};
use super::prefs::KvmPreferences;

/// Period of helper heartbeats and of receiver acknowledgements.
const HEARTBEAT_INTERVAL: Duration = Duration::from_millis(150);
/// A sending capture with no acknowledgement for this long returns the pointer home.
const ACK_TIMEOUT: Duration = Duration::from_millis(1800);
/// Extended acknowledgement timeout when high-latency / VPN compatibility mode is enabled.
const HIGH_LATENCY_ACK_TIMEOUT: Duration = Duration::from_millis(3500);
/// The first acknowledgement may wait for the receiver to start its helper.
const FIRST_ACK_TIMEOUT: Duration = Duration::from_millis(2500);
const RESPAWN_WINDOW: Duration = Duration::from_secs(30);
const RESPAWN_MAX_CRASHES: usize = 4;

const fn default_true() -> bool {
    true
}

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
    #[serde(default = "default_true")]
    listen_event_granted: bool,
    #[serde(default = "default_true")]
    post_event_granted: bool,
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
    fn link_silent(&self, now: Instant, high_latency_mode: bool) -> bool {
        let limit = if high_latency_mode {
            HIGH_LATENCY_ACK_TIMEOUT
        } else {
            ACK_TIMEOUT
        };
        match self {
            Self::Sending {
                entered, last_ack, ..
            } => last_ack.map_or_else(
                || now.saturating_duration_since(*entered) > FIRST_ACK_TIMEOUT,
                |at| now.saturating_duration_since(at) > limit,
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
    listen_event_granted: AtomicBool,
    post_event_granted: AtomicBool,
    datagram_fallback_active: AtomicBool,
    preferences: Mutex<KvmPreferences>,
    respawn_attempts: AtomicU32,
    crash_timestamps: Mutex<VecDeque<Instant>>,
    daemon_started_at: Mutex<Option<Instant>>,
    probe_inflight: AtomicBool,
    probe_lock: Mutex<()>,
    geometry: Mutex<Screen>,
    role: Mutex<InputRole>,
    cached_targets: Mutex<Vec<KvmEdgeTarget>>,
    desktop_suspended: AtomicBool,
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
            listen_event_granted: AtomicBool::new(default_granted),
            post_event_granted: AtomicBool::new(default_granted),
            datagram_fallback_active: AtomicBool::new(false),
            preferences: Mutex::default(),
            respawn_attempts: AtomicU32::new(0),
            crash_timestamps: Mutex::new(VecDeque::with_capacity(RESPAWN_MAX_CRASHES)),
            daemon_started_at: Mutex::new(None),
            probe_inflight: AtomicBool::new(false),
            probe_lock: Mutex::default(),
            geometry: Mutex::new(Screen::new(0, 0, vec![])),
            role: Mutex::new(InputRole::Local),
            cached_targets: Mutex::new(Vec::new()),
            desktop_suspended: AtomicBool::new(false),
            capture_issue: Mutex::new(None),
            child_stdin: Mutex::new(None),
            child_proc: Mutex::new(None),
        }
    }

    pub const fn is_supported_platform() -> bool {
        cfg!(any(target_os = "macos", target_os = "windows"))
    }

    pub const fn backend_kind() -> &'static str {
        if cfg!(target_os = "macos") {
            "macos"
        } else if cfg!(target_os = "windows") {
            "windows"
        } else {
            "unsupported"
        }
    }

    pub fn apply_preferences(&self, prefs: &KvmPreferencesUpdate) {
        self.preferences
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .apply(prefs);
        if prefs.edge_dwell_ms.is_some() {
            let targets = self
                .cached_targets
                .lock()
                .ok()
                .map_or_else(Vec::new, |g| g.clone());
            self.push_master_config(targets);
        }
    }

    fn preferences(&self) -> KvmPreferences {
        *self
            .preferences
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    pub fn high_latency_mode(&self) -> bool {
        self.preferences().high_latency_mode
    }

    pub fn edge_dwell_ms(&self) -> u16 {
        self.preferences().edge_dwell_ms
    }

    pub(crate) fn clipboard_options(&self) -> CaptureOptions {
        let prefs = self.preferences();
        CaptureOptions {
            auto_clipboard_sync: prefs.auto_clipboard_sync,
            include_image: prefs.clipboard_include_image,
        }
    }

    pub fn scroll_settings(&self) -> (bool, u16) {
        let prefs = self.preferences();
        (prefs.scroll_reverse, prefs.scroll_scale_percent)
    }

    pub fn set_datagram_fallback_active(&self, active: bool) {
        self.datagram_fallback_active
            .store(active, Ordering::Relaxed);
    }

    pub fn refresh_probe(&self, prompt: bool) -> Result<(bool, bool, bool), AppError> {
        let _guard = self
            .probe_lock
            .lock()
            .map_err(|e| AppError::new(ErrorCode::KvmAccessCheckFailed, e.to_string()))?;
        if !Self::is_supported_platform() {
            return Ok((false, false, false));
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
        self.listen_event_granted
            .store(parsed.listen_event_granted, Ordering::Relaxed);
        self.post_event_granted
            .store(parsed.post_event_granted, Ordering::Relaxed);
        let mut screen = Screen::new(
            i32::try_from(parsed.width).unwrap_or_default(),
            i32::try_from(parsed.height).unwrap_or_default(),
            vec![],
        );
        screen.displays = parsed.displays;
        screen.scale_milli = parsed.scale_milli;
        self.update_geometry(screen);
        Ok((
            parsed.accessibility_granted,
            parsed.listen_event_granted,
            parsed.post_event_granted,
        ))
    }

    /// Refreshes the permission probe on its own thread so no caller waits for a process.
    /// Restarts any active sidecar on new event permissions so OS TCC grants apply.
    pub fn refresh_probe_in_background(self: &Arc<Self>, sink: &Weak<dyn KvmOutboundSink>) {
        if !Self::is_supported_platform() || self.probe_inflight.swap(true, Ordering::AcqRel) {
            return;
        }
        let coord = Arc::clone(self);
        let sink = sink.clone();
        let spawned = std::thread::Builder::new()
            .name("aiter-kvm-probe".into())
            .spawn(move || {
                let before = (
                    coord.accessibility_granted.load(Ordering::Relaxed),
                    coord.listen_event_granted.load(Ordering::Relaxed),
                    coord.post_event_granted.load(Ordering::Relaxed),
                );
                let Ok(after) = coord.refresh_probe(false) else {
                    coord.probe_inflight.store(false, Ordering::Release);
                    return;
                };
                coord.probe_inflight.store(false, Ordering::Release);
                if after != before {
                    let gained_tap_perms = (!before.1 && after.1) || (!before.2 && after.2);
                    if !after.0 {
                        coord.stop_all(&sink);
                    } else if gained_tap_perms {
                        coord.restart_if_running(&sink);
                    }
                    if after.0 && coord.auto_requested.load(Ordering::Relaxed) {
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

        let prefs = self.preferences();
        PeerKvmStatus {
            supported: Self::is_supported_platform(),
            accessibility_granted: self.accessibility_granted.load(Ordering::Relaxed),
            listen_event_granted: self.listen_event_granted.load(Ordering::Relaxed),
            post_event_granted: self.post_event_granted.load(Ordering::Relaxed),
            enabled: self.enabled.load(Ordering::Relaxed),
            daemon_running: self.daemon_running.load(Ordering::Relaxed),
            backend_kind: Self::backend_kind().to_string(),
            datagram_fallback_active: self.datagram_fallback_active.load(Ordering::Relaxed),
            active_target_node_id,
            active_target_name,
            cursor_locked: self.cursor_locked.load(Ordering::Relaxed),
            protected_corners: self.corners(),
            local_screen_width,
            local_screen_height,
            capture_issue: self.capture_issue.lock().ok().and_then(|issue| *issue),
            prefs_revision: prefs.revision,
            edge_dwell_ms: prefs.edge_dwell_ms,
            high_latency_mode: prefs.high_latency_mode,
            auto_clipboard_sync: prefs.auto_clipboard_sync,
            clipboard_include_image: prefs.clipboard_include_image,
            scroll_reverse: prefs.scroll_reverse,
            scroll_scale_percent: prefs.scroll_scale_percent,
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
    pub(super) fn desktop_suspended(&self) -> bool {
        self.desktop_suspended.load(Ordering::Acquire)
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
        let running = self.daemon_running.load(Ordering::Relaxed);
        if !self.accessibility_granted.load(Ordering::Relaxed)
            || !self.post_event_granted.load(Ordering::Relaxed)
        {
            if !running {
                self.refresh_probe_in_background(sink);
            }
            return false;
        }
        running || self.ensure_daemon_spawned(sink).is_ok()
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
                let now = Instant::now();
                let high_latency = self.high_latency_mode();
                let first_ack = self.role.lock().is_ok_and(|mut role| {
                    if !from.allowed() || role.link_silent(now, high_latency) {
                        return false;
                    }
                    match &mut *role {
                        InputRole::Sending {
                            peer,
                            capture: active,
                            last_ack,
                            ..
                        } if Arc::ptr_eq(peer, from) && *active == capture => {
                            last_ack.replace(now).is_none()
                        }
                        _ => false,
                    }
                });
                if first_ack {
                    if let Some(s) = sink.upgrade() {
                        s.on_clipboard_departure(from);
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
        if from.allowed() && !self.desktop_suspended() && self.ensure_slave_ready(sink) {
            if let Ok(mut role) = self.role.lock() {
                // The desktop can suspend while we wait for the helper or the role lock.
                if from.allowed()
                    && !self.desktop_suspended()
                    && (matches!(*role, InputRole::Local)
                        || matches!(&*role, InputRole::Receiving { peer, .. } if Arc::ptr_eq(peer, from)))
                {
                    if self.send_to_sidecar(&SidecarIpcFrame::Control(frame)) {
                        *role = InputRole::Receiving {
                            peer: from.clone(),
                            capture: pointer.capture,
                        };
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

    pub fn reset_respawn_budget(&self) {
        self.respawn_attempts.store(0, Ordering::Relaxed);
        if let Ok(mut ts) = self.crash_timestamps.lock() {
            ts.clear();
        }
    }

    pub(super) fn maybe_reset_stable_respawn_budget(&self, now: Instant) {
        let matured = self.daemon_started_at.lock().is_ok_and(|mut started| {
            if started.is_some_and(|at| now.saturating_duration_since(at) >= RESPAWN_WINDOW) {
                *started = None;
                true
            } else {
                false
            }
        });
        if matured {
            self.reset_respawn_budget();
        }
    }

    fn record_unexpected_exit(&self) -> bool {
        let now = Instant::now();
        if let Ok(mut started) = self.daemon_started_at.lock() {
            *started = None;
        }
        let Ok(mut ts) = self.crash_timestamps.lock() else {
            return true;
        };
        ts.retain(|at| now.saturating_duration_since(*at) <= RESPAWN_WINDOW);
        ts.push_back(now);
        ts.len() >= RESPAWN_MAX_CRASHES
    }

    pub fn stop_all(&self, sink: &Weak<dyn KvmOutboundSink>) {
        self.shutdown_daemon(sink, true);
    }

    pub fn restart_if_running(&self, sink: &Weak<dyn KvmOutboundSink>) {
        if self.daemon_running.load(Ordering::SeqCst) {
            self.shutdown_daemon(sink, false);
        }
    }

    fn shutdown_daemon(&self, sink: &Weak<dyn KvmOutboundSink>, reset_enabled: bool) {
        let Ok(mut child_slot) = self.child_proc.lock() else {
            return;
        };
        self.daemon_generation.fetch_add(1, Ordering::SeqCst);
        if reset_enabled {
            self.enabled.store(false, Ordering::SeqCst);
        }
        self.daemon_running.store(false, Ordering::SeqCst);
        if let Ok(mut started) = self.daemon_started_at.lock() {
            *started = None;
        }
        self.reset_respawn_budget();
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
}

#[cfg(test)]
mod tests;
