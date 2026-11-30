use std::io::BufReader;
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use serde::Deserialize;

use crate::contracts::{KvmEdgeSide, PeerKvmStatus};
use crate::error::{AppError, ErrorCode};

use super::kvm_wire::{
    opposite_edge, read_sidecar_frame, write_sidecar_frame, KvmControlFrame, KvmEdgeTarget,
    SidecarIpcFrame,
};

pub trait KvmOutboundSink: Send + Sync {
    fn on_master_datagram(&self, target_node_id: &str, raw: [u8; 9]);
    fn on_master_control(&self, target_node_id: &str, frame: KvmControlFrame);
    fn on_slave_edge_return(&self, master_node_id: &str, return_edge: KvmEdgeSide, norm_pos: u16);
    fn resolve_target_offset(&self, peer_node_id: &str) -> i16;
    fn on_state_changed(&self);
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProbeOutput {
    accessibility_granted: bool,
    width: u32,
    height: u32,
}

pub struct KvmCoordinator {
    enabled: AtomicBool,
    daemon_running: AtomicBool,
    daemon_generation: AtomicU64,
    cursor_locked: AtomicBool,
    accessibility_granted: AtomicBool,
    probe_lock: Mutex<()>,
    screen_size: Mutex<(u32, u32)>,
    active_target: Mutex<Option<(String, String)>>,
    controlling_master: Mutex<Option<String>>,
    cached_targets: Mutex<Vec<KvmEdgeTarget>>,
    child_stdin: Mutex<Option<ChildStdin>>,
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
            screen_size: Mutex::new((1920, 1080)),
            active_target: Mutex::new(None),
            controlling_master: Mutex::new(None),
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
        if parsed.width > 0 && parsed.height > 0 {
            if let Ok(mut size) = self.screen_size.lock() {
                *size = (parsed.width, parsed.height);
            }
        }
        Ok(parsed.accessibility_granted)
    }

    pub fn status(&self) -> PeerKvmStatus {
        let (local_screen_width, local_screen_height) =
            self.screen_size.lock().ok().map_or((1920, 1080), |g| *g);
        let (active_target_node_id, active_target_name) = self
            .active_target
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .map_or((None, None), |(id, name)| (Some(id), Some(name)));

        PeerKvmStatus {
            supported: Self::is_supported_platform(),
            accessibility_granted: self.accessibility_granted.load(Ordering::Relaxed),
            enabled: self.enabled.load(Ordering::Relaxed),
            daemon_running: self.daemon_running.load(Ordering::Relaxed),
            active_target_node_id,
            active_target_name,
            cursor_locked: self.cursor_locked.load(Ordering::Relaxed),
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

    pub fn local_screen_size(&self) -> (u32, u32) {
        self.screen_size.lock().ok().map_or((1920, 1080), |g| *g)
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
        from_node_id: &str,
        frame: KvmControlFrame,
        sink: &Weak<dyn KvmOutboundSink>,
    ) {
        match &frame {
            KvmControlFrame::ScreenEnter { .. } => {
                if !self.ensure_slave_ready(sink) {
                    return;
                }
                if let Ok(mut master) = self.controlling_master.lock() {
                    *master = Some(from_node_id.to_string());
                }
                self.send_to_sidecar(&SidecarIpcFrame::Control(frame));
            }
            KvmControlFrame::ScreenLeave | KvmControlFrame::ReleaseAllKeys => {
                if let Ok(mut master) = self.controlling_master.lock() {
                    if master.as_deref() == Some(from_node_id)
                        && matches!(frame, KvmControlFrame::ScreenLeave)
                    {
                        *master = None;
                    }
                }
                self.send_to_sidecar(&SidecarIpcFrame::Control(frame));
            }
            KvmControlFrame::EdgeReturn {
                return_edge,
                norm_pos,
            } => {
                let cleared = if let Ok(mut act) = self.active_target.lock() {
                    if act.as_ref().is_some_and(|(id, _)| id == from_node_id) {
                        *act = None;
                        true
                    } else {
                        false
                    }
                } else {
                    false
                };
                if cleared {
                    let offset = sink
                        .upgrade()
                        .map_or(0, |s| s.resolve_target_offset(from_node_id));
                    let adjusted = super::kvm_wire::shift_norm_pos_by_offset(
                        *norm_pos,
                        offset.saturating_neg(),
                    );
                    self.send_to_sidecar(&SidecarIpcFrame::Control(KvmControlFrame::EdgeReturn {
                        return_edge: opposite_edge(*return_edge),
                        norm_pos: adjusted,
                    }));
                    if let Some(s) = sink.upgrade() {
                        s.on_state_changed();
                    }
                }
            }
            KvmControlFrame::MouseButton { .. } | KvmControlFrame::KeyHid { .. } => {
                let allowed = self
                    .controlling_master
                    .lock()
                    .is_ok_and(|g| g.as_deref() == Some(from_node_id));
                if allowed {
                    self.send_to_sidecar(&SidecarIpcFrame::Control(frame));
                }
            }
            _ => {}
        }
    }

    pub fn handle_remote_datagram(&self, from_node_id: &str, raw: [u8; 9]) {
        let allowed = self
            .controlling_master
            .lock()
            .is_ok_and(|g| g.as_deref() == Some(from_node_id));
        if allowed {
            self.send_to_sidecar(&SidecarIpcFrame::Datagram {
                target_node_id: from_node_id.to_string(),
                raw,
            });
        }
    }

    pub fn stop_all(&self, sink: &Weak<dyn KvmOutboundSink>) {
        let Ok(mut child_slot) = self.child_proc.lock() else {
            return;
        };
        self.daemon_generation.fetch_add(1, Ordering::SeqCst);
        self.enabled.store(false, Ordering::SeqCst);
        self.daemon_running.store(false, Ordering::SeqCst);
        let prev_target = self.active_target.lock().ok().and_then(|mut g| g.take());
        if let Ok(mut m) = self.controlling_master.lock() {
            *m = None;
        }
        if let Some((target_id, _)) = prev_target {
            if let Some(s) = sink.upgrade() {
                s.on_master_control(&target_id, KvmControlFrame::ReleaseAllKeys);
                s.on_master_control(&target_id, KvmControlFrame::ScreenLeave);
            }
        }
        if let Ok(mut stdin_guard) = self.child_stdin.lock() {
            if let Some(mut stdin) = stdin_guard.take() {
                let _ = write_sidecar_frame(
                    &mut stdin,
                    &SidecarIpcFrame::Control(KvmControlFrame::ForceReleaseMaster),
                );
                let _ = write_sidecar_frame(
                    &mut stdin,
                    &SidecarIpcFrame::Control(KvmControlFrame::ReleaseAllKeys),
                );
            }
        }
        if let Some(mut child) = child_slot.take() {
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
            },
        ));
    }

    fn send_to_sidecar(&self, frame: &SidecarIpcFrame) {
        if let Ok(mut guard) = self.child_stdin.lock() {
            if let Some(stdin) = guard.as_mut() {
                if write_sidecar_frame(stdin, frame).is_err() {
                    *guard = None;
                    self.daemon_running.store(false, Ordering::SeqCst);
                }
            }
        }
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
        let stdin = child.stdin.take().ok_or_else(|| {
            AppError::new(ErrorCode::PeerLinkError, "Missing aiter-kvm stdin pipe")
        })?;
        let stdout = child.stdout.take().ok_or_else(|| {
            AppError::new(ErrorCode::PeerLinkError, "Missing aiter-kvm stdout pipe")
        })?;

        if let Ok(mut g) = self.child_stdin.lock() {
            *g = Some(stdin);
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
            if let Ok(mut act) = rd_coord.active_target.lock() {
                *act = None;
            }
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
                raw,
            } => {
                if let Some(s) = sink.upgrade() {
                    s.on_master_datagram(&target_node_id, raw);
                }
            }
            SidecarIpcFrame::Control(ctrl) => self.dispatch_sidecar_control(ctrl, sink),
        }
    }

    fn dispatch_sidecar_control(&self, ctrl: KvmControlFrame, sink: &Weak<dyn KvmOutboundSink>) {
        match ctrl {
            KvmControlFrame::LocalScreenInfo {
                width,
                height,
                accessibility_granted,
            } => {
                self.accessibility_granted
                    .store(accessibility_granted, Ordering::Relaxed);
                if width > 0 && height > 0 {
                    if let Ok(mut sz) = self.screen_size.lock() {
                        *sz = (width, height);
                    }
                }
                if let Some(s) = sink.upgrade() {
                    s.on_state_changed();
                }
            }
            KvmControlFrame::ScreenEnter {
                ref target_node_id, ..
            } => {
                let target_name = self
                    .cached_targets
                    .lock()
                    .ok()
                    .and_then(|list| {
                        list.iter()
                            .find(|t| t.node_id == *target_node_id)
                            .map(|t| t.display_name.clone())
                    })
                    .unwrap_or_else(|| target_node_id.clone());
                if let Ok(mut act) = self.active_target.lock() {
                    *act = Some((target_node_id.clone(), target_name));
                }
                if let Some(s) = sink.upgrade() {
                    s.on_master_control(&target_node_id.clone(), ctrl);
                    s.on_state_changed();
                }
            }
            KvmControlFrame::ScreenLeave | KvmControlFrame::EscapeTriggered => {
                let prev = self.active_target.lock().ok().and_then(|mut g| g.take());
                if let Some((prev_id, _)) = prev {
                    if let Some(s) = sink.upgrade() {
                        s.on_master_control(&prev_id, KvmControlFrame::ReleaseAllKeys);
                        s.on_master_control(&prev_id, KvmControlFrame::ScreenLeave);
                        s.on_state_changed();
                    }
                }
            }
            KvmControlFrame::MouseButton { .. }
            | KvmControlFrame::KeyHid { .. }
            | KvmControlFrame::ReleaseAllKeys => {
                let target_opt = self
                    .active_target
                    .lock()
                    .ok()
                    .and_then(|g| g.as_ref().map(|(id, _)| id.clone()));
                if let (Some(target_id), Some(s)) = (target_opt, sink.upgrade()) {
                    s.on_master_control(&target_id, ctrl);
                }
            }
            KvmControlFrame::EdgeReturn {
                return_edge,
                norm_pos,
            } => {
                let master_opt = self
                    .controlling_master
                    .lock()
                    .ok()
                    .and_then(|mut g| g.take());
                if let (Some(master_id), Some(s)) = (master_opt, sink.upgrade()) {
                    s.on_slave_edge_return(&master_id, return_edge, norm_pos);
                }
            }
            _ => {}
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
