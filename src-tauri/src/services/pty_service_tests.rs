use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crate::contracts::{PtyExitEvent, PtySpawnRequest, PtyStatusEvent};
use crate::error::AppError;
use crate::services::env_probe::EnvService;
use crate::services::pty_runner::{PtyEventSink, PtyOutputSink};
use crate::services::pty_service::{PortablePtyManager, PtyManager};

struct TestOutputSink {
    chunks: Arc<Mutex<Vec<u8>>>,
}

impl PtyOutputSink for TestOutputSink {
    fn send(&self, chunk: Vec<u8>) -> bool {
        if let Ok(mut guard) = self.chunks.lock() {
            guard.extend_from_slice(&chunk);
            return true;
        }
        false
    }
}

struct TestEventSink;
impl PtyEventSink for TestEventSink {
    fn on_status(&self, _event: PtyStatusEvent) {}
    fn on_exit(&self, _event: PtyExitEvent) {}
}

#[test]
fn spawns_pty_captures_output_and_cleans_up() -> Result<(), AppError> {
    let manager = PortablePtyManager::new(EnvService::new());
    let output = Arc::new(Mutex::new(Vec::new()));
    let resp = manager.spawn(
        &PtySpawnRequest {
            window_label: "main".to_string(),
            cwd: None,
            preset_id: None,
            command: None,
            args: None,
            env: None,
            cols: 80,
            rows: 24,
        },
        Arc::new(TestOutputSink {
            chunks: Arc::clone(&output),
        }),
        Arc::new(TestEventSink),
    )?;

    manager.write(&resp.pty_id, b"echo aicli_m0_ok\r")?;

    let deadline = Instant::now() + Duration::from_secs(4);
    let mut found = false;
    while Instant::now() < deadline {
        let tail = manager.read_tail(&resp.pty_id, 50)?;
        if tail.lines.iter().any(|l| l.contains("aicli_m0_ok")) {
            found = true;
            break;
        }
        if let Ok(raw) = output.lock() {
            if String::from_utf8_lossy(&raw).contains("aicli_m0_ok") {
                found = true;
                break;
            }
        }
        thread::sleep(Duration::from_millis(50));
    }

    assert!(found);
    manager.kill(&resp.pty_id)?;
    Ok(())
}
