fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let slice = if args.first().map(String::as_str) == Some("ctl") {
        &args[1..]
    } else {
        &args[..]
    };
    let code = aiter_lib::services::platform::ctl_client::run_ctl_cli(slice);
    std::process::exit(code);
}
