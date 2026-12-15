use std::path::PathBuf;
use std::process::{Child, Command};
use std::sync::atomic::Ordering;
use std::sync::Weak;
use std::time::{Duration, Instant};

use super::{InputRole, KvmCoordinator, KvmOutboundSink};
use crate::services::peer_link::kvm_wire::{KvmControlFrame, SidecarIpcFrame};

impl KvmCoordinator {
    pub(super) fn dispatch_sidecar_stdout(
        &self,
        frame: SidecarIpcFrame,
        sink: &Weak<dyn KvmOutboundSink>,
    ) {
        match frame {
            SidecarIpcFrame::Datagram { pointer } => {
                let peer = self.role.lock().ok().and_then(|role| match &*role {
                    InputRole::Sending { peer, capture, .. }
                        if peer.allowed() && *capture == pointer.capture =>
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

    #[allow(clippy::too_many_lines)]
    pub(super) fn dispatch_sidecar_control(
        &self,
        ctrl: KvmControlFrame,
        sink: &Weak<dyn KvmOutboundSink>,
    ) {
        match ctrl {
            KvmControlFrame::ScreenUnavailable => {
                if !self.desktop_suspended.swap(true, Ordering::AcqRel) {
                    self.end_session(sink);
                    if let Some(s) = sink.upgrade() {
                        s.on_screen_changed();
                        s.on_state_changed();
                    }
                }
            }
            KvmControlFrame::LocalScreenInfo {
                screen,
                accessibility_granted,
                listen_event_granted,
                post_event_granted,
            } => {
                self.accessibility_granted
                    .store(accessibility_granted, Ordering::Relaxed);
                self.listen_event_granted
                    .store(listen_event_granted, Ordering::Relaxed);
                self.post_event_granted
                    .store(post_event_granted, Ordering::Relaxed);
                let changed = self.update_geometry(screen);
                let resumed = self.desktop_suspended.swap(false, Ordering::AcqRel);
                if let Some(s) = sink.upgrade() {
                    if changed || resumed {
                        s.on_screen_changed();
                    }
                    s.on_state_changed();
                }
            }
            KvmControlFrame::CaptureIssue { issue } => {
                let changed = self.capture_issue.lock().is_ok_and(|mut slot| {
                    if *slot == issue {
                        false
                    } else {
                        *slot = issue;
                        true
                    }
                });
                if changed {
                    if let Some(s) = sink.upgrade() {
                        s.on_state_changed();
                    }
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
                    if matches!(*role, InputRole::Local)
                        && !self.desktop_suspended()
                        && peer.allowed()
                    {
                        *role = InputRole::Sending {
                            peer: peer.clone(),
                            name,
                            capture: pointer.capture,
                            entered: Instant::now(),
                            last_ack: None,
                        };
                        drop(role);
                        s.on_master_control(&peer, ctrl);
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
                    s.on_state_changed();
                }
            }
            KvmControlFrame::Ack { capture } => {
                let peer = self.role.lock().ok().and_then(|role| match &*role {
                    InputRole::Receiving {
                        peer,
                        capture: active,
                    } if *active == capture && peer.allowed() => Some(peer.clone()),
                    _ => None,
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

    pub(super) fn tick_active_session(&self, now: Instant, sink: &Weak<dyn KvmOutboundSink>) {
        let high_latency = self.high_latency_mode();
        let peer = self.role.lock().ok().and_then(|mut role| {
            if !role.link_silent(now, high_latency) {
                return None;
            }
            match std::mem::take(&mut *role) {
                InputRole::Sending { peer, .. } => Some(peer),
                _ => None,
            }
        });
        if let Some(peer) = peer {
            self.send_to_sidecar(&SidecarIpcFrame::Control(
                KvmControlFrame::ForceReleaseMaster,
            ));
            if let Some(s) = sink.upgrade() {
                s.on_master_control(
                    &peer,
                    KvmControlFrame::ScreenLeave {
                        returned_capture: None,
                    },
                );
                s.on_state_changed();
            }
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

pub(super) struct ManagedKvmChild {
    pub(super) child: Child,
    #[cfg(target_os = "windows")]
    pub(super) _job: Option<crate::services::windows_job::WindowsJobObject>,
}

pub(super) fn reap_child_in_background(mut managed: ManagedKvmChild, graceful: bool) {
    let _ = std::thread::Builder::new()
        .name("aiter-kvm-reap".into())
        .spawn(move || {
            if graceful {
                for _ in 0..20 {
                    if matches!(managed.child.try_wait(), Ok(Some(_))) {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                let _ = managed.child.kill();
            }
            let _ = managed.child.wait();
        });
}

pub(super) fn apply_no_window_flags(cmd: &mut Command) {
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
