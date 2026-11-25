use aiter_lib::services::db::mcp::{default_aiter_data_dir, run_stdio_server};

fn main() {
    let data_dir = default_aiter_data_dir();
    if let Err(err) = run_stdio_server(data_dir) {
        eprintln!("aiter-mcp error: {}", err.message);
        std::process::exit(1);
    }
}
