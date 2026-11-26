#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("ctl") {
        let code = aiter_lib::services::platform::ctl_client::run_ctl_cli(&args[2..]);
        std::process::exit(code);
    }
    aiter_lib::run();
}
