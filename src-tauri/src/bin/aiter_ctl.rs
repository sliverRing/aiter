fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    #[cfg(windows)]
    if args
        .first()
        .is_some_and(|arg| arg == aiter_lib::services::windows_shell::RUN_PTY_COMMAND)
    {
        std::process::exit(aiter_lib::services::windows_shell::run_pty_command());
    }
    let slice = if args.first().map(String::as_str) == Some("ctl") {
        &args[1..]
    } else {
        &args[..]
    };
    let code = aiter_lib::services::platform::ctl_client::run_ctl_cli(slice);
    std::process::exit(code);
}
