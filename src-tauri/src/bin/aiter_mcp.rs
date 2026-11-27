use aiter_lib::services::db::mcp::{
    default_aiter_data_dir, parse_mcp_cli_args, run_stdio_server_scoped,
};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let scope = parse_mcp_cli_args(&args);
    let data_dir = default_aiter_data_dir();
    if let Err(err) = run_stdio_server_scoped(data_dir, &scope) {
        eprintln!("aiter-mcp error: {}", err.message);
        std::process::exit(1);
    }
}
