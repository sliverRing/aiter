#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#![allow(unsafe_code)]

#[cfg(any(windows, test))]
#[path = "../kvm_sidecar/kvm_desktop.rs"]
mod kvm_desktop;
#[path = "../kvm_sidecar/kvm_keymap.rs"]
mod kvm_keymap;
#[cfg(target_os = "macos")]
#[path = "../kvm_sidecar/kvm_macos.rs"]
mod kvm_macos;
#[cfg(target_os = "macos")]
#[path = "../kvm_sidecar/kvm_macos_ffi.rs"]
mod kvm_macos_ffi;
#[cfg(target_os = "windows")]
#[path = "../kvm_sidecar/kvm_windows.rs"]
mod kvm_windows;
#[cfg(target_os = "windows")]
#[path = "../kvm_sidecar/kvm_windows_ffi.rs"]
mod kvm_windows_ffi;

use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProbeJson {
    accessibility_granted: bool,
    listen_event_granted: bool,
    post_event_granted: bool,
    width: u32,
    height: u32,
    displays: Vec<aiter_lib::services::peer_link::kvm_pointer::DisplayRect>,
    scale_milli: u32,
}

fn main() {
    #[cfg(target_os = "windows")]
    unsafe {
        let _ = windows_sys::Win32::UI::HiDpi::SetProcessDpiAwarenessContext(
            windows_sys::Win32::UI::HiDpi::DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
        );
    }
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--check-accessibility") {
        print_probe(false);
        return;
    }
    if args.iter().any(|a| a == "--prompt-accessibility") {
        print_probe(true);
        return;
    }
    run_stdio_daemon();
}

fn print_probe(prompt: bool) {
    #[cfg(target_os = "macos")]
    let ((accessibility_granted, listen_event_granted, post_event_granted), screen) = (
        kvm_macos_ffi::probe_permissions(prompt),
        kvm_macos_ffi::screen_layout().1,
    );
    #[cfg(not(target_os = "macos"))]
    let _ = prompt;
    #[cfg(target_os = "windows")]
    let ((accessibility_granted, listen_event_granted, post_event_granted), screen) =
        ((true, true, true), kvm_windows_ffi::screen_layout().1);
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let ((accessibility_granted, listen_event_granted, post_event_granted), screen) = (
        (false, false, false),
        aiter_lib::services::peer_link::kvm_pointer::Screen::new(0, 0, vec![]),
    );
    if let Ok(json) = serde_json::to_string(&ProbeJson {
        accessibility_granted,
        listen_event_granted,
        post_event_granted,
        width: screen.width.unsigned_abs(),
        height: screen.height.unsigned_abs(),
        displays: screen.displays,
        scale_milli: screen.scale_milli,
    }) {
        println!("{json}");
    }
}

fn run_stdio_daemon() {
    #[cfg(target_os = "macos")]
    {
        kvm_macos::run_daemon();
    }
    #[cfg(target_os = "windows")]
    {
        kvm_windows::run_daemon();
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        use aiter_lib::services::peer_link::kvm_wire::{
            read_sidecar_frame, write_sidecar_frame, KvmControlFrame, SidecarIpcFrame,
        };
        use std::io::BufReader;
        let mut out = std::io::stdout();
        let _ = write_sidecar_frame(
            &mut out,
            &SidecarIpcFrame::Control(KvmControlFrame::LocalScreenInfo {
                screen: aiter_lib::services::peer_link::kvm_pointer::Screen::new(0, 0, vec![]),
                accessibility_granted: false,
                listen_event_granted: false,
                post_event_granted: false,
            }),
        );
        let mut reader = BufReader::new(std::io::stdin());
        while read_sidecar_frame(&mut reader).is_ok() {}
    }
}
