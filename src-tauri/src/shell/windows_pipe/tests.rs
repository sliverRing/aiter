use super::*;
use crate::services::omni::client::{send_raw_ctl_json, ResolvedOmniEndpoint};
use serde_json::{json, Value};
use std::sync::mpsc;

const WATCHDOG: Duration = Duration::from_secs(4);
const SHORT_TIMEOUT: Duration = Duration::from_millis(400);

fn exchange(
    payload: Value,
    timeout: Duration,
    serve: impl FnOnce(OwnedHandle) -> Result<Option<OwnedHandle>, String>,
) -> Result<Result<Value, String>, Box<dyn std::error::Error>> {
    let name = format!(r"\\.\pipe\aiter-test-{}", uuid::Uuid::new_v4());
    let wide = to_wide_null(OsStr::new(&name));
    let (_sd, mut sa) = build_security_attributes_for_sid(&current_user_sid_string()?)?;
    let pipe = create_server_pipe_instance(&wide, &name, &mut sa, true)?;
    let event = create_manual_event()?;
    let endpoint = ResolvedOmniEndpoint {
        socket_path: Some(name),
        // A connected failure must never retry a potentially mutating call over HTTP.
        http_url: Some("invalid".into()),
        token: String::new(),
    };
    let (tx, rx) = mpsc::channel();
    let stop = Arc::new(AtomicBool::new(false));
    let done = Arc::clone(&stop);
    let client = thread::spawn(move || {
        let result = send_raw_ctl_json(&endpoint, &payload, timeout);
        done.store(true, Ordering::Release);
        let _ = tx.send(result);
    });
    assert!(accept_pipe_client(pipe.0, event.0, &stop));
    let _peer = serve(pipe)?;
    let result = rx.recv_timeout(WATCHDOG)?;
    client.join().map_err(|_| "pipe client thread failed")?;
    Ok(result)
}

#[test]
fn normal_response_and_disconnect() -> Result<(), Box<dyn std::error::Error>> {
    let response = exchange(json!({}), WATCHDOG, |pipe| {
        let deadline = Instant::now() + WATCHDOG;
        assert_eq!(
            read_line_overlapped(pipe.0, deadline, MAX_REQUEST_BYTES)?,
            "{}"
        );
        write_all_overlapped(pipe.0, b"{\"ok\":true,\"data\":42}\n", deadline)?;
        Ok(Some(pipe))
    })?;
    assert_eq!(response?, json!(42));
    let disconnected = exchange(json!({}), WATCHDOG, |pipe| {
        read_line_overlapped(pipe.0, Instant::now() + WATCHDOG, MAX_REQUEST_BYTES)?;
        Ok(None)
    })?;
    assert!(matches!(disconnected, Err(e) if e.contains("pipe") || e.contains("Pipe")));
    Ok(())
}

#[test]
fn connected_stalls_expire_without_http_retry() -> Result<(), Box<dyn std::error::Error>> {
    for stalled_write in [false, true] {
        let payload = if stalled_write {
            json!("x".repeat(MAX_REQUEST_BYTES - 8))
        } else {
            json!({})
        };
        let start = Instant::now();
        let response = exchange(payload, SHORT_TIMEOUT, |pipe| {
            if !stalled_write {
                assert_eq!(
                    read_line_overlapped(pipe.0, Instant::now() + WATCHDOG, MAX_REQUEST_BYTES)?,
                    "{}"
                );
            }
            // Hold the peer open past the deadline without reading or replying.
            Ok(Some(pipe))
        })?;
        assert_eq!(response, Err("Pipe I/O timed out".to_owned()));
        assert!(start.elapsed() >= SHORT_TIMEOUT / 2);
        assert!(start.elapsed() < WATCHDOG);
    }
    Ok(())
}
