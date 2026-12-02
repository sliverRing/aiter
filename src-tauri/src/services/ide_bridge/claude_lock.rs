use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ClaudeIdeLockPayload<'a> {
    pid: u32,
    workspace_folders: &'a [String],
    ide_name: &'static str,
    transport: &'static str,
    running_in_windows: bool,
    auth_token: &'a str,
}

#[derive(Debug, Default)]
pub struct ClaudeLockManager {
    lock_path: Mutex<Option<PathBuf>>,
    port: u16,
    auth_token: String,
    workspaces: Arc<Mutex<Vec<String>>>,
}

impl ClaudeLockManager {
    pub fn new(port: u16, auth_token: String) -> Self {
        Self {
            lock_path: Mutex::new(None),
            port,
            auth_token,
            workspaces: Arc::new(Mutex::new(Vec::new())),
        }
    }

    pub fn sync_workspaces(&self, folders: &[String]) {
        if let Ok(mut guard) = self.workspaces.lock() {
            guard.clone_from(&folders.to_vec());
        }
        if self.port == 0 {
            return;
        }
        let home = crate::services::platform::resolve_home_dir_path();
        let ide_dir = home.join(".claude").join("ide");
        if folders.is_empty() {
            self.remove_lock();
            return;
        }
        let _ = fs::create_dir_all(&ide_dir);
        prune_stale_aiter_locks(&ide_dir);
        let lock_file = ide_dir.join(format!("{}.lock", self.port));
        let payload = ClaudeIdeLockPayload {
            pid: std::process::id(),
            workspace_folders: folders,
            ide_name: "Aiter",
            transport: "ws",
            running_in_windows: cfg!(windows),
            auth_token: &self.auth_token,
        };
        if let Ok(json) = serde_json::to_string_pretty(&payload) {
            if fs::write(&lock_file, json).is_ok() {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = fs::set_permissions(&lock_file, fs::Permissions::from_mode(0o600));
                }
                if let Ok(mut lp) = self.lock_path.lock() {
                    *lp = Some(lock_file);
                }
            }
        }
    }

    pub fn remove_lock(&self) {
        if let Ok(mut lp) = self.lock_path.lock() {
            if let Some(path) = lp.take() {
                let _ = fs::remove_file(path);
            }
        }
    }
}

fn prune_stale_aiter_locks(ide_dir: &Path) {
    let Ok(entries) = fs::read_dir(ide_dir) else {
        return;
    };
    let my_pid = std::process::id();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("lock") {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
            continue;
        };
        if val.get("ideName").and_then(|v| v.as_str()) != Some("Aiter") {
            continue;
        }
        let pid = val.get("pid").and_then(serde_json::Value::as_u64);
        if let Some(raw_pid) = pid {
            if raw_pid != u64::from(my_pid) && !is_process_alive(raw_pid) {
                let _ = fs::remove_file(&path);
            }
        }
    }
}

#[cfg(unix)]
fn is_process_alive(pid: u64) -> bool {
    let Ok(pid_t) = i32::try_from(pid) else {
        return false;
    };
    std::process::Command::new("kill")
        .args(["-0", &pid_t.to_string()])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

#[cfg(windows)]
fn is_process_alive(pid: u64) -> bool {
    u32::try_from(pid).is_ok_and(crate::services::windows_job::is_process_alive)
}

#[cfg(not(any(unix, windows)))]
fn is_process_alive(_pid: u64) -> bool {
    true
}
