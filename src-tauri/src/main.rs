#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    #[cfg(all(windows, debug_assertions))]
    if args
        .get(1)
        .is_some_and(|arg| arg == aiter_lib::services::windows_shell::RUN_PTY_COMMAND)
    {
        std::process::exit(aiter_lib::services::windows_shell::run_pty_command());
    }
    if args.get(1).map(String::as_str) == Some("ctl") {
        let code = aiter_lib::services::platform::ctl_client::run_ctl_cli(&args[2..]);
        std::process::exit(code);
    }
    aiter_lib::run();
}
