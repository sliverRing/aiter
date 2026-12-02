use std::collections::HashMap;
use std::fs;
#[cfg(not(windows))]
use std::fs::OpenOptions;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use uuid::Uuid;

use crate::error::{AppError, ErrorCode};

const ASKPASS_TTL: Duration = Duration::from_secs(30);

struct AskpassLease {
    secret: String,
    expires_at: Instant,
}

pub struct AskpassVault {
    leases: Arc<Mutex<HashMap<String, AskpassLease>>>,
    endpoint: Mutex<Option<String>>,
    #[cfg(unix)]
    socket_path: Mutex<Option<PathBuf>>,
    stop: Arc<AtomicBool>,
}

impl Default for AskpassVault {
    fn default() -> Self {
        Self::new()
    }
}

impl AskpassVault {
    #[must_use]
    pub fn new() -> Self {
        Self {
            leases: Arc::new(Mutex::new(HashMap::new())),
            endpoint: Mutex::new(None),
            #[cfg(unix)]
            socket_path: Mutex::new(None),
            stop: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn issue_token(&self, secret: String) -> Result<(String, String), AppError> {
        let endpoint = self.ensure_listener()?;
        let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let now = Instant::now();
        let mut guard = self
            .leases
            .lock()
            .map_err(|_| AppError::new(ErrorCode::SshError, "Askpass vault lock poisoned"))?;
        guard.retain(|_, v| v.expires_at > now);
        guard.insert(
            token.clone(),
            AskpassLease {
                secret,
                expires_at: now + ASKPASS_TTL,
            },
        );
        Ok((endpoint, token))
    }

    fn ensure_listener(&self) -> Result<String, AppError> {
        let mut ep_guard = self
            .endpoint
            .lock()
            .map_err(|_| AppError::new(ErrorCode::SshError, "Askpass endpoint lock poisoned"))?;
        if let Some(ref existing) = *ep_guard {
            return Ok(existing.clone());
        }
        let endpoint = self.start_server_thread()?;
        *ep_guard = Some(endpoint.clone());
        Ok(endpoint)
    }

    #[cfg(unix)]
    fn start_server_thread(&self) -> Result<String, AppError> {
        use std::os::unix::fs::PermissionsExt;
        use std::os::unix::net::UnixListener;

        let short = &Uuid::new_v4().simple().to_string()[..8];
        let sock_path = PathBuf::from(format!("/tmp/aiter-ap-{}-{short}.sock", std::process::id()));
        let _ = fs::remove_file(&sock_path);
        let listener = UnixListener::bind(&sock_path)
            .map_err(|e| AppError::new(ErrorCode::SshError, e.to_string()))?;
        fs::set_permissions(&sock_path, fs::Permissions::from_mode(0o600))
            .map_err(|e| AppError::new(ErrorCode::SshError, e.to_string()))?;
        if let Ok(mut sp) = self.socket_path.lock() {
            *sp = Some(sock_path.clone());
        }
        let leases = Arc::clone(&self.leases);
        let stop = Arc::clone(&self.stop);
        std::thread::spawn(move || {
            while !stop.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        if stop.load(Ordering::Acquire) {
                            break;
                        }
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                        let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
                        let mut line = String::new();
                        if BufReader::new(&stream).read_line(&mut line).is_ok() {
                            if let Some(secret) = consume_one_shot_token(&leases, line.trim()) {
                                let _ = stream.write_all(secret.as_bytes());
                                let _ = stream.write_all(b"\n");
                                let _ = stream.flush();
                            }
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                    Err(_) => break,
                }
            }
        });
        Ok(format!("unix:{}", sock_path.to_string_lossy()))
    }

    #[cfg(not(unix))]
    fn start_server_thread(&self) -> Result<String, AppError> {
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|e| AppError::new(ErrorCode::SshError, e.to_string()))?;
        let addr = listener
            .local_addr()
            .map_err(|e| AppError::new(ErrorCode::SshError, e.to_string()))?;
        let leases = Arc::clone(&self.leases);
        let stop = Arc::clone(&self.stop);
        std::thread::spawn(move || {
            while !stop.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        if stop.load(Ordering::Acquire) {
                            break;
                        }
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                        let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
                        let mut line = String::new();
                        if BufReader::new(&stream).read_line(&mut line).is_ok() {
                            if let Some(secret) = consume_one_shot_token(&leases, line.trim()) {
                                let _ = stream.write_all(secret.as_bytes());
                                let _ = stream.write_all(b"\n");
                                let _ = stream.flush();
                            }
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                    Err(_) => break,
                }
            }
        });
        Ok(format!("tcp:{addr}"))
    }
}

impl Drop for AskpassVault {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        #[cfg(unix)]
        if let Ok(mut guard) = self.socket_path.lock() {
            if let Some(path) = guard.take() {
                let _ = std::os::unix::net::UnixStream::connect(&path);
                let _ = fs::remove_file(&path);
            }
        }
    }
}

fn consume_one_shot_token(
    leases: &Mutex<HashMap<String, AskpassLease>>,
    token: &str,
) -> Option<String> {
    if token.is_empty() {
        return None;
    }
    let now = Instant::now();
    let mut guard = leases.lock().ok()?;
    guard.retain(|_, v| v.expires_at > now);
    guard
        .remove(token)
        .filter(|l| l.expires_at > now)
        .map(|l| l.secret)
}

pub fn redeem_askpass_endpoint(endpoint: &str, token: &str) -> Option<String> {
    if token.trim().is_empty() {
        return None;
    }
    if let Some(sock_raw) = endpoint.strip_prefix("unix:") {
        #[cfg(unix)]
        {
            use std::os::unix::net::UnixStream;
            let mut stream = UnixStream::connect(sock_raw).ok()?;
            let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
            let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
            stream.write_all(token.as_bytes()).ok()?;
            stream.write_all(b"\n").ok()?;
            stream.flush().ok()?;
            let mut reply = String::new();
            BufReader::new(&stream).read_line(&mut reply).ok()?;
            let secret = reply.trim_end_matches(['\r', '\n']);
            return (!secret.is_empty()).then(|| secret.to_string());
        }
        #[cfg(not(unix))]
        {
            let _ = sock_raw;
            return None;
        }
    }
    if let Some(addr_raw) = endpoint.strip_prefix("tcp:") {
        use std::net::TcpStream;
        let addr: std::net::SocketAddr = addr_raw.parse().ok()?;
        let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).ok()?;
        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
        stream.write_all(token.as_bytes()).ok()?;
        stream.write_all(b"\n").ok()?;
        stream.flush().ok()?;
        let mut reply = String::new();
        BufReader::new(&stream).read_line(&mut reply).ok()?;
        let secret = reply.trim_end_matches(['\r', '\n']);
        return (!secret.is_empty()).then(|| secret.to_string());
    }
    None
}

#[must_use]
pub fn has_askpass_env() -> bool {
    let valid = |key: &str| std::env::var(key).is_ok_and(|val| !val.trim().is_empty());
    valid("AITER_ASKPASS_ENDPOINT") && valid("AITER_ASKPASS_TOKEN")
}

pub fn redeem_askpass_from_env() -> i32 {
    let Ok(endpoint) = std::env::var("AITER_ASKPASS_ENDPOINT") else {
        return 1;
    };
    let Ok(token) = std::env::var("AITER_ASKPASS_TOKEN") else {
        return 1;
    };
    if let Some(secret) = redeem_askpass_endpoint(&endpoint, &token) {
        println!("{secret}");
        0
    } else {
        1
    }
}

pub fn resolve_askpass_ctl_binary() -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    let ctl_name = if cfg!(windows) {
        "aiter-ctl.exe"
    } else {
        "aiter-ctl"
    };
    let clean = |p: &std::path::Path| dunce::simplified(p).to_string_lossy().to_string();
    if let Some(sibling) = exe
        .parent()
        .map(|d| d.join(ctl_name))
        .filter(|p| p.is_file())
    {
        return Some(clean(&sibling));
    }
    #[cfg(any(debug_assertions, test))]
    if let Some(parent_ctl) = exe
        .parent()
        .and_then(|d| d.parent())
        .map(|d| d.join(ctl_name))
        .filter(|p| p.is_file())
    {
        return Some(clean(&parent_ctl));
    }
    let stem = exe.file_stem().and_then(|s| s.to_str()).unwrap_or("");
    if stem.eq_ignore_ascii_case("aiter") || stem.eq_ignore_ascii_case("aiter-ctl") {
        return Some(clean(&exe));
    }
    #[cfg(test)]
    return Some(clean(&exe));
    #[cfg(not(test))]
    None
}

pub fn ensure_askpass_helper() -> Result<(PathBuf, Option<String>), AppError> {
    let bin_dir = crate::services::platform::resolve_app_data_dir().join("bin");
    #[cfg(windows)]
    {
        let _ = fs::remove_file(bin_dir.join("aiter-ssh-askpass.cmd"));
        let helper_exe = resolve_askpass_ctl_binary().ok_or_else(|| {
            AppError::new(
                ErrorCode::SshError,
                "Native SSH askpass helper binary not found",
            )
        })?;
        Ok((PathBuf::from(&helper_exe), Some(helper_exe)))
    }
    #[cfg(not(windows))]
    {
        fs::create_dir_all(&bin_dir)
            .map_err(|err| AppError::new(ErrorCode::SshError, err.to_string()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&bin_dir, fs::Permissions::from_mode(0o700));
        }
        let file_name = "aiter-ssh-askpass.sh";
        let body = "#!/bin/sh\nif [ -n \"${AITER_ASKPASS_BIN:-}\" ] && [ -x \"$AITER_ASKPASS_BIN\" ]; then\n  exec \"$AITER_ASKPASS_BIN\" ctl askpass\nfi\nif command -v nc >/dev/null 2>&1; then\n  SOCK=\"${AITER_ASKPASS_ENDPOINT#unix:}\"\n  OUT=$(printf '%s\\n' \"${AITER_ASKPASS_TOKEN:-}\" | nc -U \"$SOCK\" 2>/dev/null || true)\n  if [ -n \"$OUT\" ]; then\n    printf '%s\\n' \"$OUT\"\n    exit 0\n  fi\nfi\nexit 1\n";
        let helper = bin_dir.join(file_name);
        let is_symlink = fs::symlink_metadata(&helper).is_ok_and(|m| m.file_type().is_symlink());
        let needs_write = is_symlink || fs::read_to_string(&helper).ok().as_deref() != Some(body);
        if needs_write {
            let tmp_helper =
                bin_dir.join(format!("aiter-ssh-askpass.tmp.{}", Uuid::new_v4().simple()));
            let mut opts = OpenOptions::new();
            opts.create_new(true).write(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o700);
            }
            let mut file = opts
                .open(&tmp_helper)
                .map_err(|err| AppError::new(ErrorCode::SshError, err.to_string()))?;
            file.write_all(body.as_bytes())
                .and_then(|()| file.sync_all())
                .map_err(|err| AppError::new(ErrorCode::SshError, err.to_string()))?;
            fs::rename(&tmp_helper, &helper)
                .map_err(|err| AppError::new(ErrorCode::SshError, err.to_string()))?;
        }
        Ok((helper, resolve_askpass_ctl_binary()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn askpass_vault_burns_token_after_single_redemption() -> Result<(), AppError> {
        let vault = AskpassVault::new();
        let (endpoint, token) = vault.issue_token("hunter2-pass".to_string())?;
        assert!(!token.contains("hunter2"));
        assert_eq!(
            redeem_askpass_endpoint(&endpoint, &token).as_deref(),
            Some("hunter2-pass")
        );
        assert_eq!(redeem_askpass_endpoint(&endpoint, &token), None);
        assert!(!has_askpass_env());
        Ok(())
    }
}
