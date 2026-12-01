use std::io::BufReader;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use serde::Deserialize;

use crate::contracts::{KvmCorner, PeerKvmStatus};
use crate::error::{AppError, ErrorCode};

use super::kvm_pointer::{DisplayRect, Screen};
use super::kvm_wire::{
    read_sidecar_frame, write_sidecar_frame, KvmControlFrame, KvmEdgeTarget, PointerSample,
    SidecarIpcFrame,
};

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
}

#[derive(Debug, Default)]
enum InputRole {
    #[default]
    Local,
    Sending {
        peer: Arc<InputPeer>,
        name: String,
        capture: u64,
    },
    Receiving {
        peer: Arc<InputPeer>,
        capture: u64,
    },
}

pub struct KvmCoordinator {
    enabled: AtomicBool,
    daemon_running: AtomicBool,
    daemon_generation: AtomicU64,
    cursor_locked: AtomicBool,
    accessibility_granted: AtomicBool,
    probe_lock: Mutex<()>,
    geometry: Mutex<Screen>,
    role: Mutex<InputRole>,
    cached_targets: Mutex<Vec<KvmEdgeTarget>>,
    child_stdin: Mutex<Option<std::sync::mpsc::SyncSender<SidecarIpcFrame>>>,
    child_proc: Mutex<Option<Child>>,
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
            daemon_running: AtomicBool::new(false),
            daemon_generation: AtomicU64::new(0),
            cursor_locked: AtomicBool::new(false),
            accessibility_granted: AtomicBool::new(default_granted),
            probe_lock: Mutex::default(),
            geometry: Mutex::new(Screen::new(0, 0, vec![])),
            role: Mutex::new(InputRole::Local),
            cached_targets: Mutex::new(Vec::new()),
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
        self.update_geometry(screen);
        Ok(parsed.accessibility_granted)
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
        }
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
        if !Self::is_supported_platform() || !should_run {
            if self.daemon_running.load(Ordering::Relaxed) || self.enabled.load(Ordering::Relaxed) {
                self.stop_all(sink);
            }
            return;
        }
        let granted = if self.accessibility_granted.load(Ordering::Relaxed) {
            true
        } else {
            self.refresh_probe(false).unwrap_or(false)
        };
        if !granted {
            self.enabled.store(false, Ordering::SeqCst);
            return;
        }
        self.enabled.store(true, Ordering::SeqCst);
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
        if !self.refresh_probe(false).unwrap_or(false) {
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
                if from.allowed() && self.ensure_slave_ready(sink) {
                    if let Ok(mut role) = self.role.lock() {
                        if from.allowed()
                            && (matches!(*role, InputRole::Local)
                                || matches!(&*role, InputRole::Receiving{peer,..} if Arc::ptr_eq(peer,from)))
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
            KvmControlFrame::CaptureRejected { capture } => {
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
            KvmControlFrame::ScreenLeave { returned_capture } => {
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
    pub fn handle_remote_datagram(&self, id: &str, connection: usize, pointer: PointerSample) {
        if let Ok(role) = self.role.lock() {
            if matches!(&*role,InputRole::Receiving{peer,capture} if peer.connection==connection && peer.node_id==id && peer.allowed() && *capture==pointer.capture)
            {
                self.send_to_sidecar(&SidecarIpcFrame::Datagram {
                    target_node_id: id.into(),
                    pointer,
                });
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
        self.end_session(sink);
        if let Ok(mut guard) = self.child_stdin.lock() {
            if let Some(tx) = guard.take() {
                let _ = tx.try_send(SidecarIpcFrame::Control(
                    KvmControlFrame::ForceReleaseMaster,
                ));
                let _ = tx.try_send(SidecarIpcFrame::Control(KvmControlFrame::ReleaseAllKeys));
            }
        }
        if let Some(mut child) = child_slot.take() {
            // Closing stdin lets the native helper restore the pointer and release held inputs.
            for _ in 0..20 {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            let _ = child.kill();
            let _ = child.wait();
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
        use std::sync::mpsc::TrySendError;
        if let Ok(mut guard) = self.child_stdin.lock() {
            if let Some(tx) = guard.as_ref() {
                match tx.try_send(frame.clone()) {
                    Ok(()) => return true,
                    Err(TrySendError::Full(SidecarIpcFrame::Datagram { .. })) => return false,
                    Err(_) => {
                        guard.take();
                    }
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
            let _ = previous.kill();
            let _ = previous.wait();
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
        let mut stdin = child.stdin.take().ok_or_else(|| {
            AppError::new(ErrorCode::PeerLinkError, "Missing aiter-kvm stdin pipe")
        })?;
        let stdout = child.stdout.take().ok_or_else(|| {
            AppError::new(ErrorCode::PeerLinkError, "Missing aiter-kvm stdout pipe")
        })?;

        // Never wait for a slow native input pipe while holding the role or connection lock.
        let (tx, rx) = std::sync::mpsc::sync_channel(256);
        std::thread::spawn(move || {
            while let Ok(frame) = rx.recv() {
                if write_sidecar_frame(&mut stdin, &frame).is_err() {
                    break;
                }
            }
        });
        if let Ok(mut g) = self.child_stdin.lock() {
            *g = Some(tx);
        }

        *child_slot = Some(child);
        let generation = self
            .daemon_generation
            .fetch_add(1, Ordering::SeqCst)
            .wrapping_add(1);
        self.daemon_running.store(true, Ordering::SeqCst);

        let hb_coord = Arc::clone(self);
        std::thread::spawn(move || {
            while hb_coord.daemon_running.load(Ordering::Relaxed)
                && hb_coord.daemon_generation.load(Ordering::Acquire) == generation
            {
                hb_coord.send_to_sidecar(&SidecarIpcFrame::Control(KvmControlFrame::Heartbeat));
                std::thread::sleep(Duration::from_millis(150));
            }
        });

        let rd_coord = Arc::clone(self);
        let rd_sink = sink.clone();
        std::thread::spawn(move || {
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
            rd_coord.end_session(&rd_sink);
            if let Some(s) = rd_sink.upgrade() {
                s.on_state_changed();
            }
        });

        Ok(())
    }

    fn dispatch_sidecar_stdout(&self, frame: SidecarIpcFrame, sink: &Weak<dyn KvmOutboundSink>) {
        match frame {
            SidecarIpcFrame::Datagram {
                target_node_id,
                pointer,
            } => {
                let peer = self.role.lock().ok().and_then(|role| match &*role {
                    InputRole::Sending { peer, capture, .. }
                        if peer.allowed()
                            && peer.node_id == target_node_id
                            && *capture == pointer.capture =>
                    {
                        Some(peer.clone())
                    }
                    _ => None,
                });
                if let (Some(s), Some(peer)) = (sink.upgrade(), peer) {
                    s.on_master_datagram(&peer, pointer);
                }
            }
            SidecarIpcFrame::Control(ctrl) => self.dispatch_sidecar_control(ctrl, sink),
        }
    }

    fn dispatch_sidecar_control(&self, ctrl: KvmControlFrame, sink: &Weak<dyn KvmOutboundSink>) {
        match ctrl {
            KvmControlFrame::LocalScreenInfo {
                screen,
                accessibility_granted,
            } => {
                self.accessibility_granted
                    .store(accessibility_granted, Ordering::Relaxed);
                let changed = self.update_geometry(screen);
                if let Some(s) = sink.upgrade() {
                    if changed {
                        s.on_screen_changed();
                    }
                    s.on_state_changed();
                }
            }
            KvmControlFrame::ScreenEnter {
                ref target_node_id,
                pointer,
                ..
            } => {
                let Some(s) = sink.upgrade() else {
                    return;
                };
                let name = self.cached_targets.lock().ok().and_then(|t| {
                    t.iter()
                        .find(|t| &t.node_id == target_node_id)
                        .map(|t| t.display_name.clone())
                });
                let peer = s.input_peer(target_node_id);
                if let (Some(name), Some(peer), Ok(mut role)) = (name, peer, self.role.lock()) {
                    if matches!(*role, InputRole::Local) && peer.allowed() {
                        *role = InputRole::Sending {
                            peer: peer.clone(),
                            name,
                            capture: pointer.capture,
                        };
                        drop(role);
                        s.on_master_control(&peer, ctrl);
                        s.on_clipboard_departure(&peer);
                        s.on_state_changed();
                        return;
                    }
                }
                self.send_to_sidecar(&SidecarIpcFrame::Control(
                    KvmControlFrame::CaptureRejected {
                        capture: pointer.capture,
                    },
                ));
            }
            KvmControlFrame::CaptureRejected { capture } => {
                let peer = self.role.lock().ok().and_then(|mut role| {
                    if let InputRole::Receiving { peer, capture: c } = &*role {
                        if *c == capture {
                            let id = peer.clone();
                            *role = InputRole::Local;
                            return Some(id);
                        }
                    }
                    None
                });
                if let (Some(peer), Some(s)) = (peer, sink.upgrade()) {
                    s.on_master_control(&peer, ctrl);
                }
            }
            KvmControlFrame::ScreenLeave { returned_capture } => {
                self.finish_sending(returned_capture, sink);
            }
            KvmControlFrame::EscapeTriggered => self.finish_sending(None, sink),
            KvmControlFrame::MouseButton { .. }
            | KvmControlFrame::KeyHid { .. }
            | KvmControlFrame::Wheel { .. }
            | KvmControlFrame::ReleaseAllKeys => {
                let peer = self.role.lock().ok().and_then(|role| match &*role {
                    InputRole::Sending { peer, .. } => Some(peer.clone()),
                    _ => None,
                });
                if let (Some(peer), Some(s)) = (peer, sink.upgrade()) {
                    s.on_master_control(&peer, ctrl);
                }
            }
            _ => {}
        }
    }

    fn finish_sending(&self, returned_capture: Option<u64>, sink: &Weak<dyn KvmOutboundSink>) {
        let Ok(mut role) = self.role.lock() else {
            return;
        };
        let InputRole::Sending { peer, capture, .. } = &*role else {
            return;
        };
        if returned_capture.is_some_and(|id| id != *capture) {
            return;
        }
        let peer = peer.clone();
        *role = InputRole::Local;
        drop(role);
        if let Some(s) = sink.upgrade() {
            s.on_master_control(&peer, KvmControlFrame::ScreenLeave { returned_capture });
            s.on_state_changed();
        }
    }
}

fn apply_no_window_flags(cmd: &mut Command) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(target_os = "windows"))]
    let _ = cmd;
}

pub fn resolve_kvm_sidecar_binary() -> Option<PathBuf> {
    let bin_name = if cfg!(target_os = "windows") {
        "aiter-kvm.exe"
    } else {
        "aiter-kvm"
    };
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sibling = dir.join(bin_name);
            if sibling.is_file() {
                return Some(sibling);
            }
            if let Some(parent_dir) = dir.parent() {
                let debug_sibling = parent_dir.join(bin_name);
                if debug_sibling.is_file() {
                    return Some(debug_sibling);
                }
            }
        }
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    for rel in [
        format!("target/debug/{bin_name}"),
        format!("target/release/{bin_name}"),
    ] {
        let candidate = manifest_dir.join(rel);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

#[cfg(test)]
mod tests;
