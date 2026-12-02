#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "linux")]
fn configure_linux_wayland_nvidia() {
    if std::env::var_os("WAYLAND_DISPLAY").is_some()
        && std::path::Path::new("/proc/driver/nvidia/version").exists()
    {
        if std::env::var_os("__NV_DISABLE_EXPLICIT_SYNC").is_none() {
            std::env::set_var("__NV_DISABLE_EXPLICIT_SYNC", "1");
        }
        if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none()
            && std::env::var("AITER_LINUX_DMABUF").ok().as_deref() != Some("force")
        {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
    }
}

fn main() {
    #[cfg(target_os = "linux")]
    configure_linux_wayland_nvidia();
    let args: Vec<String> = std::env::args().collect();
    #[cfg(all(windows, debug_assertions))]
    if args
        .get(1)
        .is_some_and(|arg| arg == aiter_lib::services::windows_shell::RUN_PTY_COMMAND)
    {
        std::process::exit(aiter_lib::services::windows_shell::run_pty_command());
    }
    #[cfg(windows)]
    if aiter_lib::services::ssh_askpass::has_askpass_env() {
        std::process::exit(aiter_lib::services::ssh_askpass::redeem_askpass_from_env());
    }
    if args.get(1).map(String::as_str) == Some("ctl") {
        let code = aiter_lib::services::platform::ctl_client::run_ctl_cli(&args[2..]);
        std::process::exit(code);
    }
    aiter_lib::run();
}
