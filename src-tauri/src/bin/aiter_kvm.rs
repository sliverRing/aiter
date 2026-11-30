#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#![allow(unsafe_code)]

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
    width: u32,
    height: u32,
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--check-accessibility") {
        let (granted, w, h) = probe_platform(false);
        print_probe(granted, w, h);
        return;
    }
    if args.iter().any(|a| a == "--prompt-accessibility") {
        let (granted, w, h) = probe_platform(true);
        print_probe(granted, w, h);
        return;
    }
    run_stdio_daemon();
}

fn print_probe(accessibility_granted: bool, width: u32, height: u32) {
    if let Ok(json) = serde_json::to_string(&ProbeJson {
        accessibility_granted,
        width,
        height,
    }) {
        println!("{json}");
    }
}

fn probe_platform(prompt: bool) -> (bool, u32, u32) {
    #[cfg(target_os = "macos")]
    {
        kvm_macos::probe_accessibility(prompt)
    }
    #[cfg(target_os = "windows")]
    {
        let _ = prompt;
        kvm_windows::probe_screen()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = prompt;
        (false, 1920, 1080)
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
                width: 1920,
                height: 1080,
                accessibility_granted: false,
            }),
        );
        let mut reader = BufReader::new(std::io::stdin());
        while read_sidecar_frame(&mut reader).is_ok() {}
    }
}
