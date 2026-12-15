use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use tauri::AppHandle;

use super::ctl_server::{
    authenticate_ctl_token, constant_time_str_eq, dispatch_app_ctl, handle_ctl_payload_with_auth,
};

const MAX_CONCURRENT_HTTP_CLIENTS: usize = 64;
const MAX_HTTP_HEADER_BYTES: usize = 16 * 1024;
const MAX_HTTP_BODY_BYTES: usize = 256 * 1024;
const HTTP_READ_TIMEOUT: Duration = Duration::from_secs(2);
const HTTP_WRITE_TIMEOUT: Duration = crate::services::omni::OMNI_CALL_TIMEOUT;

pub(super) struct OmniHttpHandle {
    pub port: u16,
    pub url: String,
}

pub(super) fn wake_http_shutdown(port: u16) {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let _ = TcpStream::connect_timeout(&addr, Duration::from_millis(100));
}

fn write_http_response(stream: &mut TcpStream, status: &str, body: &str) {
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

struct ActiveWorkerGuard(Arc<AtomicUsize>);

impl Drop for ActiveWorkerGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

struct ParsedHttpRequest {
    method: String,
    path: String,
    auth_header: Option<String>,
    content_len: usize,
    leftover: Vec<u8>,
}

fn apply_remaining_read_timeout(
    stream: &TcpStream,
    deadline: Instant,
) -> Result<(), (&'static str, &'static str)> {
    let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
        return Err(("408 Request Timeout", r#"{"ok":false,"error":"timeout"}"#));
    };
    let _ = stream.set_read_timeout(Some(remaining.max(Duration::from_millis(1))));
    Ok(())
}

fn parse_http_headers(
    stream: &mut TcpStream,
    deadline: Instant,
) -> Result<ParsedHttpRequest, (&'static str, &'static str)> {
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 2048];
    let header_end = loop {
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos;
        }
        if buf.len() >= MAX_HTTP_HEADER_BYTES {
            return Err((
                "400 Bad Request",
                r#"{"ok":false,"error":"header too large"}"#,
            ));
        }
        apply_remaining_read_timeout(stream, deadline)?;
        let Ok(n) = stream.read(&mut chunk) else {
            if Instant::now() >= deadline {
                return Err(("408 Request Timeout", r#"{"ok":false,"error":"timeout"}"#));
            }
            return Err(("400 Bad Request", r#"{"ok":false,"error":"read error"}"#));
        };
        if n == 0 {
            return Err((
                "400 Bad Request",
                r#"{"ok":false,"error":"unexpected eof"}"#,
            ));
        }
        buf.extend_from_slice(&chunk[..n]);
    };

    let head = String::from_utf8_lossy(&buf[..header_end]).into_owned();
    let mut lines = head.lines();
    let req_line = lines.next().unwrap_or("");
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let path = parts.next().unwrap_or("").to_string();

    let mut auth_header: Option<String> = None;
    let mut content_len: usize = 0;
    for line in lines {
        if let Some((name, val)) = line.split_once(':') {
            let trimmed_name = name.trim();
            if trimmed_name.eq_ignore_ascii_case("authorization") {
                auth_header = Some(val.trim().to_string());
            } else if trimmed_name.eq_ignore_ascii_case("content-length") {
                content_len = val.trim().parse::<usize>().map_err(|_| {
                    (
                        "400 Bad Request",
                        r#"{"ok":false,"error":"invalid length"}"#,
                    )
                })?;
            }
        }
    }

    if content_len > MAX_HTTP_BODY_BYTES {
        return Err((
            "413 Payload Too Large",
            r#"{"ok":false,"error":"payload too large"}"#,
        ));
    }

    let leftover = buf[header_end + 4..].to_vec();
    Ok(ParsedHttpRequest {
        method,
        path,
        auth_header,
        content_len,
        leftover,
    })
}

fn read_exact_body(
    stream: &mut TcpStream,
    content_len: usize,
    mut body: Vec<u8>,
    deadline: Instant,
) -> Result<String, (&'static str, &'static str)> {
    while body.len() < content_len {
        apply_remaining_read_timeout(stream, deadline)?;
        let mut chunk = vec![0u8; (content_len - body.len()).min(8192)];
        let Ok(n) = stream.read(&mut chunk) else {
            if Instant::now() >= deadline {
                return Err(("408 Request Timeout", r#"{"ok":false,"error":"timeout"}"#));
            }
            return Err((
                "400 Bad Request",
                r#"{"ok":false,"error":"body read failed"}"#,
            ));
        };
        if n == 0 {
            return Err((
                "400 Bad Request",
                r#"{"ok":false,"error":"truncated body"}"#,
            ));
        }
        body.extend_from_slice(&chunk[..n]);
    }
    body.truncate(content_len);
    String::from_utf8(body)
        .map_err(|_| ("400 Bad Request", r#"{"ok":false,"error":"invalid utf8"}"#))
}

fn handle_http_client(
    app: &AppHandle,
    token: &str,
    mut stream: TcpStream,
    _guard: ActiveWorkerGuard,
) {
    let deadline = Instant::now() + HTTP_READ_TIMEOUT;
    let _ = stream.set_read_timeout(Some(HTTP_READ_TIMEOUT));
    let _ = stream.set_write_timeout(Some(HTTP_READ_TIMEOUT));

    let parsed = match parse_http_headers(&mut stream, deadline) {
        Ok(parsed) => parsed,
        Err((status, err_json)) => {
            write_http_response(&mut stream, status, err_json);
            return;
        }
    };

    if parsed.method != "POST" {
        write_http_response(
            &mut stream,
            "405 Method Not Allowed",
            r#"{"ok":false,"error":"method not allowed"}"#,
        );
        return;
    }
    if parsed.path != "/omni" && parsed.path != "/" {
        write_http_response(
            &mut stream,
            "404 Not Found",
            r#"{"ok":false,"error":"not found"}"#,
        );
        return;
    }
    let Some(bearer_token) = parsed
        .auth_header
        .as_deref()
        .and_then(|v| v.strip_prefix("Bearer "))
    else {
        write_http_response(
            &mut stream,
            "401 Unauthorized",
            r#"{"ok":false,"error":"unauthorized"}"#,
        );
        return;
    };
    let Some(bearer_auth) = authenticate_ctl_token(app, token, bearer_token) else {
        write_http_response(
            &mut stream,
            "401 Unauthorized",
            r#"{"ok":false,"error":"unauthorized"}"#,
        );
        return;
    };

    let body = match read_exact_body(&mut stream, parsed.content_len, parsed.leftover, deadline) {
        Ok(b) => b,
        Err((status, err_json)) => {
            write_http_response(&mut stream, status, err_json);
            return;
        }
    };

    let _ = stream.set_write_timeout(Some(HTTP_WRITE_TIMEOUT));
    let out = handle_ctl_payload_with_auth(
        &body,
        |req_tok| constant_time_str_eq(req_tok, bearer_token).then_some(bearer_auth),
        |req, auth| dispatch_app_ctl(app, req, auth),
    );
    write_http_response(&mut stream, "200 OK", &out);
}

pub(super) fn start_omni_http_server(
    app_handle: AppHandle,
    token: String,
    stop: Arc<AtomicBool>,
) -> Option<OmniHttpHandle> {
    let listener = TcpListener::bind("127.0.0.1:0").ok()?;
    let port = listener.local_addr().ok()?.port();
    let url = format!("http://127.0.0.1:{port}/omni");
    let active_workers = Arc::new(AtomicUsize::new(0));

    thread::Builder::new()
        .name("aiter-omni-http".to_string())
        .spawn(move || {
            while !stop.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        if stop.load(Ordering::Acquire) {
                            break;
                        }
                        let prev = active_workers.fetch_add(1, Ordering::AcqRel);
                        if prev >= MAX_CONCURRENT_HTTP_CLIENTS {
                            active_workers.fetch_sub(1, Ordering::AcqRel);
                            write_http_response(
                                &mut stream,
                                "503 Service Unavailable",
                                r#"{"ok":false,"error":"busy"}"#,
                            );
                            continue;
                        }
                        let guard = ActiveWorkerGuard(Arc::clone(&active_workers));
                        let app_clone = app_handle.clone();
                        let tok_clone = token.clone();
                        let _ = thread::Builder::new()
                            .name("aiter-omni-http-worker".to_string())
                            .spawn(move || {
                                handle_http_client(&app_clone, &tok_clone, stream, guard);
                            });
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::Interrupted => {}
                    Err(_) => break,
                }
            }
        })
        .ok()?;

    Some(OmniHttpHandle { port, url })
}
