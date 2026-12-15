#[cfg(unix)]
use std::io::{BufRead, BufReader};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};

use crate::services::omni::endpoint::read_endpoint_record;
use crate::services::platform::resolve_app_data_dir;

const MAX_HTTP_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
const HTTP_CONNECT_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OmniCallContext {
    pub caller_window: Option<String>,
    pub caller_pane_id: Option<String>,
    pub caller_cwd: Option<String>,
    pub caller_pids: Vec<u32>,
    pub mcp_request_id: Option<String>,
    pub require_aiter_context: bool,
}

fn non_empty_trimmed(val: Option<String>) -> Option<String> {
    val.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn env_non_empty(key: &str) -> Option<String> {
    non_empty_trimmed(std::env::var(key).ok())
}

impl OmniCallContext {
    #[must_use]
    pub fn from_env_and_overrides(window: Option<String>, pane: Option<String>) -> Self {
        Self {
            caller_window: non_empty_trimmed(window)
                .or_else(|| env_non_empty("AITER_WINDOW_LABEL")),
            caller_pane_id: non_empty_trimmed(pane).or_else(|| env_non_empty("AITER_PANE_ID")),
            caller_cwd: std::env::current_dir()
                .ok()
                .map(|p| p.to_string_lossy().to_string()),
            caller_pids: super::caller_pid::cached_ancestor_pids(),
            mcp_request_id: None,
            require_aiter_context: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedOmniEndpoint {
    pub socket_path: Option<String>,
    pub http_url: Option<String>,
    pub token: String,
}

fn is_process_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(target_os = "windows")]
    {
        crate::services::windows_job::is_process_alive(pid)
    }
    #[cfg(unix)]
    {
        match std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .output()
        {
            Ok(out) => {
                out.status.success()
                    || String::from_utf8_lossy(&out.stderr).contains("Operation not permitted")
            }
            Err(_) => false,
        }
    }
    #[cfg(not(any(unix, target_os = "windows")))]
    {
        true
    }
}

fn live_endpoint_record(data_dir: &Path) -> Option<super::endpoint::OmniEndpointRecord> {
    let rec = read_endpoint_record(data_dir)?;
    if is_process_alive(rec.pid) {
        Some(rec)
    } else {
        None
    }
}

pub fn resolve_endpoint(data_dir: &Path) -> Result<ResolvedOmniEndpoint, String> {
    let env_token = env_non_empty("AITER_CTL_TOKEN");
    let env_socket = env_non_empty("AITER_CTL_SOCKET");
    let mut env_http = env_non_empty("AITER_OMNI_HTTP_URL");

    if let Some(token) = env_token {
        if env_http.is_none() {
            if let Some(rec) = live_endpoint_record(data_dir) {
                if rec.token == token {
                    env_http = non_empty_trimmed(rec.http_url);
                }
            }
        }
        if env_socket.is_some() || env_http.is_some() {
            return Ok(ResolvedOmniEndpoint {
                socket_path: env_socket,
                http_url: env_http,
                token,
            });
        }
    }

    if let Some(rec) = live_endpoint_record(data_dir) {
        let socket_path = non_empty_trimmed(rec.socket_path);
        let http_url = non_empty_trimmed(rec.http_url);
        if socket_path.is_some() || http_url.is_some() {
            return Ok(ResolvedOmniEndpoint {
                socket_path,
                http_url,
                token: rec.token,
            });
        }
    }

    Err(
        "Aiter Omni endpoint not found (start Aiter desktop or run inside an Aiter terminal pane)"
            .to_string(),
    )
}

fn parse_ctl_envelope(raw: &str) -> Result<Value, String> {
    let parsed: Value =
        serde_json::from_str(raw.trim()).map_err(|_| "malformed Omni response".to_string())?;
    if parsed.get("ok").and_then(Value::as_bool) == Some(true) {
        Ok(parsed.get("data").cloned().unwrap_or(Value::Null))
    } else {
        let err = parsed
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("Omni request failed")
            .to_string();
        Err(err)
    }
}

enum SocketOutcome {
    Responded(Result<Value, String>),
    TransportUnavailable(String),
}

#[cfg(unix)]
fn send_via_socket(sock: &str, line: &str, timeout: Duration) -> SocketOutcome {
    use std::os::unix::net::UnixStream;

    let mut stream = match UnixStream::connect(sock) {
        Ok(s) => s,
        Err(err) => return SocketOutcome::TransportUnavailable(err.to_string()),
    };
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    if let Err(err) = stream
        .write_all(line.as_bytes())
        .and_then(|()| stream.write_all(b"\n"))
        .and_then(|()| stream.flush())
    {
        return SocketOutcome::Responded(Err(format!("ctl socket write failed: {err}")));
    }
    let mut reply = String::new();
    if let Err(err) = BufReader::new(&stream).read_line(&mut reply) {
        return SocketOutcome::Responded(Err(format!("ctl socket read failed: {err}")));
    }
    if reply.trim().is_empty() {
        return SocketOutcome::Responded(Err("empty response from Omni server".to_string()));
    }
    SocketOutcome::Responded(parse_ctl_envelope(&reply))
}

#[cfg(windows)]
fn send_via_socket(sock: &str, line: &str, timeout: Duration) -> SocketOutcome {
    use crate::shell::windows_pipe::PipeRequestError;
    match crate::shell::windows_pipe::send_pipe_request(Path::new(sock), line, timeout) {
        Ok(reply) if reply.trim().is_empty() => {
            SocketOutcome::Responded(Err("empty response from Omni pipe".to_string()))
        }
        Ok(reply) => SocketOutcome::Responded(parse_ctl_envelope(&reply)),
        Err(PipeRequestError::Connect(err)) => SocketOutcome::TransportUnavailable(err),
        Err(PipeRequestError::Io(err)) => SocketOutcome::Responded(Err(err)),
    }
}

#[cfg(not(any(unix, windows)))]
fn send_via_socket(_sock: &str, _line: &str, _timeout: Duration) -> SocketOutcome {
    SocketOutcome::TransportUnavailable("socket transport unsupported".to_string())
}

fn parse_loopback_http_url(raw_url: &str) -> Result<(SocketAddr, String, String), String> {
    let rest = raw_url
        .trim()
        .strip_prefix("http://")
        .ok_or_else(|| "Omni HTTP URL must use http://".to_string())?;
    let (host_port, req_path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/omni"),
    };
    let addr: SocketAddr = host_port
        .parse()
        .map_err(|e| format!("Invalid Omni HTTP address {host_port}: {e}"))?;
    if !addr.ip().is_loopback() {
        return Err("Refusing non-loopback Omni HTTP URL".to_string());
    }
    let path = if req_path.is_empty() { "/" } else { req_path };
    Ok((addr, host_port.to_string(), path.to_string()))
}

fn send_via_http(
    http_url: &str,
    token: &str,
    body: &str,
    timeout: Duration,
) -> Result<Value, String> {
    let (addr, host_header, path) = parse_loopback_http_url(http_url)?;
    let mut stream = TcpStream::connect_timeout(&addr, HTTP_CONNECT_TIMEOUT)
        .map_err(|e| format!("Cannot connect to Omni HTTP endpoint: {e}"))?;
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));

    let req_bytes = format!(
        "POST {path} HTTP/1.1\r\nHost: {host_header}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream
        .write_all(req_bytes.as_bytes())
        .and_then(|()| stream.flush())
        .map_err(|e| format!("Omni HTTP write failed: {e}"))?;

    let mut raw = Vec::new();
    let mut limited = stream.take((MAX_HTTP_RESPONSE_BYTES + 1) as u64);
    limited
        .read_to_end(&mut raw)
        .map_err(|e| format!("Omni HTTP read failed: {e}"))?;
    if raw.len() > MAX_HTTP_RESPONSE_BYTES {
        return Err("Omni HTTP response exceeded maximum allowed size".to_string());
    }

    let text = String::from_utf8(raw).map_err(|_| "Invalid UTF-8 in Omni HTTP response")?;
    let Some((head, resp_body)) = text.split_once("\r\n\r\n") else {
        return Err("Malformed HTTP response from Omni server".to_string());
    };
    let status_line = head.lines().next().unwrap_or("");
    let status_ok = status_line.contains(" 200 ");
    if resp_body.trim().is_empty() {
        return Err(format!("Omni HTTP request failed ({status_line})"));
    }
    if let Ok(parsed) = parse_ctl_envelope(resp_body) {
        return Ok(parsed);
    }
    if !status_ok {
        return match serde_json::from_str::<Value>(resp_body.trim()) {
            Ok(v) => Err(v
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or(status_line)
                .to_string()),
            Err(_) => Err(format!("Omni HTTP request failed ({status_line})")),
        };
    }
    parse_ctl_envelope(resp_body)
}

pub fn send_raw_ctl_json(
    endpoint: &ResolvedOmniEndpoint,
    payload: &Value,
    timeout: Duration,
) -> Result<Value, String> {
    let line = serde_json::to_string(payload).map_err(|e| e.to_string())?;
    let mut socket_err: Option<String> = None;

    if let Some(ref sock) = endpoint.socket_path {
        match send_via_socket(sock, &line, timeout) {
            SocketOutcome::Responded(res) => return res,
            SocketOutcome::TransportUnavailable(err) => {
                socket_err = Some(err);
            }
        }
    }

    if let Some(ref http_url) = endpoint.http_url {
        return send_via_http(http_url, &endpoint.token, &line, timeout);
    }

    Err(socket_err.unwrap_or_else(|| "No reachable Omni transport endpoint".to_string()))
}

pub fn build_omni_payload(
    token: &str,
    action: &str,
    params: Value,
    ctx: &OmniCallContext,
) -> Value {
    let mut obj = serde_json::Map::new();
    obj.insert("token".to_string(), json!(token));
    obj.insert("action".to_string(), json!(action));
    obj.insert("params".to_string(), params);
    if let Some(ref w) = ctx.caller_window {
        obj.insert("windowLabel".to_string(), json!(w));
    }
    if let Some(ref p) = ctx.caller_pane_id {
        obj.insert("paneId".to_string(), json!(p));
    }
    if let Some(ref cwd) = ctx.caller_cwd {
        obj.insert("callerCwd".to_string(), json!(cwd));
    }
    if !ctx.caller_pids.is_empty() {
        obj.insert("callerPids".to_string(), json!(ctx.caller_pids));
    }
    if let Some(ref req_id) = ctx.mcp_request_id {
        obj.insert("mcpRequestId".to_string(), json!(req_id));
    }
    Value::Object(obj)
}

pub fn send_omni_request_with_endpoint(
    endpoint: &ResolvedOmniEndpoint,
    action: &str,
    params: Value,
    ctx: &OmniCallContext,
    timeout: Duration,
) -> Result<Value, String> {
    let payload = build_omni_payload(&endpoint.token, action, params, ctx);
    send_raw_ctl_json(endpoint, &payload, timeout)
}

pub fn send_omni_request(
    action: &str,
    params: Value,
    ctx: &OmniCallContext,
    timeout: Duration,
) -> Result<Value, String> {
    let endpoint = resolve_endpoint(&resolve_app_data_dir())?;
    send_omni_request_with_endpoint(&endpoint, action, params, ctx, timeout)
}
