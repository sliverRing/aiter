use std::collections::HashMap;
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use uuid::Uuid;

use crate::contracts::{SshHostRole, SshTunnelAcquireRequest, SshTunnelInfo, SshTunnelStatus};
use crate::error::{AppError, ErrorCode};
use crate::services::ssh_service::{resolve_ssh_binary, SshHostService, SshInvocationMode};

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct TunnelKey {
    pub host_id: String,
    pub remote_host: String,
    pub remote_port: u16,
}

impl TunnelKey {
    #[must_use]
    pub fn from_request(req: &SshTunnelAcquireRequest) -> Self {
        Self {
            host_id: req.host_id.trim().to_string(),
            remote_host: req.remote_host.trim().to_string(),
            remote_port: req.remote_port,
        }
    }
}

struct TunnelSlot {
    tunnel_id: String,
    key: TunnelKey,
    local_port: u16,
    ctl_socket: PathBuf,
    ref_count: AtomicU32,
    cancelled: AtomicBool,
    reconnect_now: AtomicBool,
    status: Mutex<SshTunnelStatus>,
    last_error: Mutex<Option<String>>,
    child: Mutex<Option<Child>>,
}

impl TunnelSlot {
    fn snapshot(&self) -> SshTunnelInfo {
        let status = self.status.lock().map_or(SshTunnelStatus::Error, |g| *g);
        let last_error = self.last_error.lock().ok().and_then(|g| g.clone());
        SshTunnelInfo {
            tunnel_id: self.tunnel_id.clone(),
            host_id: self.key.host_id.clone(),
            remote_host: self.key.remote_host.clone(),
            remote_port: self.key.remote_port,
            local_host: "127.0.0.1".to_string(),
            local_port: self.local_port,
            ref_count: self.ref_count.load(Ordering::Acquire),
            status,
            last_error,
        }
    }

    fn kill_child(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        let _ = std::fs::remove_file(&self.ctl_socket);
    }
}

pub struct SshTunnelManager {
    ssh_service: Arc<SshHostService>,
    acquire_lock: Mutex<()>,
    slots: Arc<Mutex<HashMap<String, Arc<TunnelSlot>>>>,
    key_index: Arc<Mutex<HashMap<TunnelKey, String>>>,
}

impl SshTunnelManager {
    #[must_use]
    pub fn new(ssh_service: Arc<SshHostService>) -> Self {
        Self {
            ssh_service,
            acquire_lock: Mutex::new(()),
            slots: Arc::new(Mutex::new(HashMap::new())),
            key_index: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn acquire(
        &self,
        req: &SshTunnelAcquireRequest,
        path_env: Option<String>,
    ) -> Result<SshTunnelInfo, AppError> {
        let env_map = path_env.map(|p| HashMap::from([("PATH".to_string(), p)]));
        self.acquire_with_env(req, env_map)
    }

    pub fn acquire_with_env(
        &self,
        req: &SshTunnelAcquireRequest,
        env_map: Option<HashMap<String, String>>,
    ) -> Result<SshTunnelInfo, AppError> {
        let _acquire_guard = self
            .acquire_lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::TunnelError, "SSH tunnel lock poisoned"))?;
        let key = TunnelKey::from_request(req);
        if key.host_id.is_empty() || key.remote_host.is_empty() || key.remote_port == 0 {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Tunnel hostId, remoteHost and non-zero remotePort are required",
            ));
        }

        if let Some(existing_id) = self
            .key_index
            .lock()
            .ok()
            .and_then(|idx| idx.get(&key).cloned())
        {
            if let Some(slot) = self
                .slots
                .lock()
                .ok()
                .and_then(|map| map.get(&existing_id).cloned())
            {
                if !slot.cancelled.load(Ordering::Acquire) {
                    slot.ref_count.fetch_add(1, Ordering::AcqRel);
                    return Ok(slot.snapshot());
                }
            }
        }

        let host_meta = self.ssh_service.find_host(&key.host_id)?;
        if matches!(
            host_meta.role,
            SshHostRole::GitIdentity | SshHostRole::SftpOnly
        ) {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "SSH port forwarding is not supported for Git identity or SFTP-only hosts",
            ));
        }

        let local_port = allocate_local_port(req.local_port)?;
        let short_id = &Uuid::new_v4().simple().to_string()[..16];
        let ctl_socket = if cfg!(unix) {
            PathBuf::from(format!("/tmp/aiter-tun-{short_id}.sock"))
        } else {
            std::env::temp_dir().join(format!("aiter-tun-{short_id}.sock"))
        };
        let child = spawn_tunnel_process(
            &self.ssh_service,
            &key,
            local_port,
            &ctl_socket,
            env_map.as_ref(),
        )?;

        let tunnel_id = format!("tun-{}", Uuid::new_v4().simple());
        let slot = Arc::new(TunnelSlot {
            tunnel_id: tunnel_id.clone(),
            key: key.clone(),
            local_port,
            ctl_socket,
            ref_count: AtomicU32::new(1),
            cancelled: AtomicBool::new(false),
            reconnect_now: AtomicBool::new(false),
            status: Mutex::new(SshTunnelStatus::Active),
            last_error: Mutex::new(None),
            child: Mutex::new(Some(child)),
        });

        {
            let mut idx = self
                .key_index
                .lock()
                .map_err(|_| AppError::new(ErrorCode::TunnelError, "Tunnel index lock poisoned"))?;
            let mut map = self.slots.lock().map_err(|_| {
                AppError::new(ErrorCode::TunnelError, "Tunnel registry lock poisoned")
            })?;
            idx.insert(key, tunnel_id.clone());
            map.insert(tunnel_id, Arc::clone(&slot));
        }

        spawn_tunnel_monitor(Arc::clone(&slot), Arc::clone(&self.ssh_service), env_map);

        Ok(slot.snapshot())
    }

    pub fn release(&self, tunnel_id: &str) -> Result<bool, AppError> {
        let slot = self
            .slots
            .lock()
            .ok()
            .and_then(|map| map.get(tunnel_id).cloned())
            .ok_or_else(|| {
                AppError::with_param(
                    ErrorCode::TunnelError,
                    "SSH tunnel not found",
                    "tunnelId",
                    tunnel_id,
                )
            })?;

        let prev = slot.ref_count.fetch_sub(1, Ordering::AcqRel);
        if prev <= 1 {
            slot.ref_count.store(0, Ordering::Release);
            slot.cancelled.store(true, Ordering::Release);
            if let Ok(mut st) = slot.status.lock() {
                *st = SshTunnelStatus::Closed;
            }
            slot.kill_child();
            if let Ok(mut idx) = self.key_index.lock() {
                idx.remove(&slot.key);
            }
            if let Ok(mut map) = self.slots.lock() {
                map.remove(tunnel_id);
            }
            return Ok(true);
        }
        Ok(false)
    }

    #[must_use]
    pub fn list_status(&self) -> Vec<SshTunnelInfo> {
        self.slots
            .lock()
            .ok()
            .map(|map| map.values().map(|s| s.snapshot()).collect())
            .unwrap_or_default()
    }

    #[must_use]
    pub fn reconnect_for_host(&self, host_id: &str) -> Vec<SshTunnelInfo> {
        let matching: Vec<Arc<TunnelSlot>> = self
            .slots
            .lock()
            .ok()
            .map(|map| {
                map.values()
                    .filter(|s| s.key.host_id == host_id && !s.cancelled.load(Ordering::Acquire))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();

        for slot in &matching {
            slot.reconnect_now.store(true, Ordering::Release);
            slot.kill_child();
        }
        matching.iter().map(|s| s.snapshot()).collect()
    }

    pub fn stop_all(&self) {
        let all: Vec<Arc<TunnelSlot>> = self
            .slots
            .lock()
            .ok()
            .map(|mut map| {
                let list: Vec<Arc<TunnelSlot>> = map.values().cloned().collect();
                map.clear();
                list
            })
            .unwrap_or_default();
        if let Ok(mut idx) = self.key_index.lock() {
            idx.clear();
        }
        for slot in all {
            slot.cancelled.store(true, Ordering::Release);
            if let Ok(mut st) = slot.status.lock() {
                *st = SshTunnelStatus::Closed;
            }
            slot.kill_child();
        }
    }
}

pub fn allocate_local_port(preferred: Option<u16>) -> Result<u16, AppError> {
    if let Some(port) = preferred.filter(|p| *p > 0) {
        let listener = TcpListener::bind(("127.0.0.1", port)).map_err(|err| {
            AppError::new(
                ErrorCode::TunnelError,
                format!("Preferred local port {port} is unavailable: {err}"),
            )
        })?;
        drop(listener);
        return Ok(port);
    }
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|err| {
        AppError::new(
            ErrorCode::TunnelError,
            format!("Failed to bind local loopback port: {err}"),
        )
    })?;
    let port = listener
        .local_addr()
        .map_err(|err| AppError::new(ErrorCode::TunnelError, err.to_string()))?
        .port();
    drop(listener);
    Ok(port)
}

fn spawn_tunnel_process(
    ssh_service: &SshHostService,
    key: &TunnelKey,
    local_port: u16,
    ctl_socket: &Path,
    env_map: Option<&HashMap<String, String>>,
) -> Result<Child, AppError> {
    let _ = std::fs::remove_file(ctl_socket);
    let path_env = env_map.and_then(|m| m.get("PATH").map(String::as_str));
    let inv = ssh_service.build_invocation(
        &key.host_id,
        SshInvocationMode::ControlMasterProbe,
        None,
        None,
        path_env,
    )?;
    crate::services::ssh_service::validate_ssh_token("remoteHost", &key.remote_host)?;
    let forward_spec = format!(
        "127.0.0.1:{local_port}:{}:{}",
        key.remote_host, key.remote_port
    );
    let mut cmd = Command::new(&inv.binary_path);
    cmd.args(["-o", "ExitOnForwardFailure=yes", "-L", &forward_spec]);
    #[cfg(unix)]
    cmd.args(["-M", "-S", &ctl_socket.to_string_lossy()]);
    cmd.args(&inv.args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    crate::services::env_probe::apply_env_map(&mut cmd, env_map);
    for (k, v) in &inv.extra_env {
        cmd.env(k, v);
    }

    let mut child = cmd.spawn().map_err(|err| {
        AppError::new(
            ErrorCode::TunnelError,
            format!("Failed to spawn SSH tunnel: {err}"),
        )
    })?;

    let stderr_handle = child.stderr.take().map(|err_pipe| {
        std::thread::spawn(move || {
            use std::io::Read;
            let mut buf = Vec::new();
            let _ = err_pipe.take(64 * 1024).read_to_end(&mut buf);
            String::from_utf8_lossy(&buf).trim().to_string()
        })
    });

    let ssh_check_bin = resolve_ssh_binary("ssh", path_env);
    let addr = SocketAddr::from(([127, 0, 0, 1], local_port));
    let deadline = Instant::now() + Duration::from_secs(8);
    while Instant::now() < deadline {
        if let Ok(Some(status)) = child.try_wait() {
            let _ = std::fs::remove_file(ctl_socket);
            let stderr = stderr_handle
                .and_then(|h| h.join().ok())
                .unwrap_or_default();
            return Err(AppError::new(
                ErrorCode::TunnelError,
                if stderr.is_empty() {
                    format!("SSH tunnel exited early with status {status}")
                } else {
                    stderr
                },
            ));
        }
        let ctl_ready = if cfg!(unix) {
            ctl_socket.exists()
                && Command::new(&ssh_check_bin)
                    .args([
                        "-O",
                        "check",
                        "-o",
                        &format!("ControlPath={}", ctl_socket.to_string_lossy()),
                        "--",
                        "localhost",
                    ])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()
                    .is_ok_and(|s| s.success())
        } else {
            true
        };
        if ctl_ready
            && TcpStream::connect_timeout(&addr, Duration::from_millis(120)).is_ok()
            && matches!(child.try_wait(), Ok(None))
        {
            return Ok(child);
        }
        std::thread::sleep(Duration::from_millis(80));
    }

    let _ = child.kill();
    let _ = child.wait();
    let _ = std::fs::remove_file(ctl_socket);
    if let Some(h) = stderr_handle {
        let _ = h.join();
    }
    Err(AppError::new(
        ErrorCode::TunnelError,
        "Timed out waiting for SSH port forward to bind",
    ))
}

fn spawn_tunnel_monitor(
    slot: Arc<TunnelSlot>,
    ssh_service: Arc<SshHostService>,
    env_map: Option<HashMap<String, String>>,
) {
    let _ = std::thread::Builder::new()
        .name(format!("aiter-tun-{}", slot.local_port))
        .spawn(move || {
            let mut backoff_secs = 1_u64;
            while !slot.cancelled.load(Ordering::Acquire) {
                std::thread::sleep(Duration::from_millis(750));
                if slot.cancelled.load(Ordering::Acquire)
                    || slot.ref_count.load(Ordering::Acquire) == 0
                {
                    break;
                }
                let exited = slot
                    .child
                    .lock()
                    .ok()
                    .and_then(|mut g| g.as_mut().and_then(|c| c.try_wait().ok().flatten()))
                    .is_some();
                let no_child = slot.child.lock().ok().is_some_and(|g| g.is_none());
                if !exited && !no_child {
                    continue;
                }
                if slot.reconnect_now.swap(false, Ordering::AcqRel) {
                    backoff_secs = 1;
                } else {
                    std::thread::sleep(Duration::from_secs(backoff_secs));
                    backoff_secs = (backoff_secs * 2).min(8);
                }
                if slot.cancelled.load(Ordering::Acquire) {
                    break;
                }
                if let Ok(mut st) = slot.status.lock() {
                    *st = SshTunnelStatus::Reconnecting;
                }
                match spawn_tunnel_process(
                    &ssh_service,
                    &slot.key,
                    slot.local_port,
                    &slot.ctl_socket,
                    env_map.as_ref(),
                ) {
                    Ok(mut new_child) => {
                        if slot.cancelled.load(Ordering::Acquire) {
                            let _ = new_child.kill();
                            let _ = new_child.wait();
                            break;
                        }
                        if let Ok(mut g) = slot.child.lock() {
                            *g = Some(new_child);
                        }
                        if slot.cancelled.load(Ordering::Acquire) {
                            slot.kill_child();
                            break;
                        }
                        if let Ok(mut st) = slot.status.lock() {
                            *st = SshTunnelStatus::Active;
                        }
                        if let Ok(mut err) = slot.last_error.lock() {
                            *err = None;
                        }
                        backoff_secs = 1;
                    }
                    Err(e) => {
                        if let Ok(mut st) = slot.status.lock() {
                            *st = SshTunnelStatus::Error;
                        }
                        if let Ok(mut err) = slot.last_error.lock() {
                            *err = Some(e.message);
                        }
                    }
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::platform::secret_store::InMemorySecretStore;

    #[test]
    fn allocates_ephemeral_loopback_port_and_tracks_tunnel_keys() -> Result<(), AppError> {
        let p1 = allocate_local_port(None)?;
        let p2 = allocate_local_port(None)?;
        assert!(p1 > 0);
        assert!(p2 > 0);

        let dir = std::env::temp_dir().join(format!("aiter_tun_test_{}", Uuid::new_v4()));
        let svc = Arc::new(SshHostService::new(
            dir.clone(),
            Arc::new(InMemorySecretStore::default()),
        ));
        let mgr = SshTunnelManager::new(svc);
        assert!(mgr
            .acquire(
                &SshTunnelAcquireRequest {
                    host_id: String::new(),
                    remote_host: "127.0.0.1".to_string(),
                    remote_port: 5432,
                    local_port: None,
                },
                None,
            )
            .is_err());
        assert!(mgr.list_status().is_empty());
        assert!(mgr.release("missing-tun").is_err());
        let _ = std::fs::remove_dir_all(&dir);
        Ok(())
    }
}
