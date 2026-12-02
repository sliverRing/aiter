use aiter_lib::services::db::mcp::default_aiter_data_dir;
use aiter_lib::services::omni::mcp_bridge::run_unified_stdio_server;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let data_dir = default_aiter_data_dir();
    if let Err(err) = run_unified_stdio_server(data_dir, &args) {
        eprintln!("aiter-mcp error: {}", err.message);
        std::process::exit(1);
    }
}
