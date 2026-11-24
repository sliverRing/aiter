use std::collections::VecDeque;
use std::io::Read;
use std::path::Path;
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crate::contracts::{PaneStatus, PtyExitEvent, PtyStatusEvent};
use crate::services::ansi::{scan_terminal_signals, strip_ansi};

const COALESCE_WINDOW: Duration = Duration::from_millis(12);
const COALESCE_MAX_BYTES: usize = 64 * 1024;
const READ_BUF_BYTES: usize = 16 * 1024;
const SILENCE_WAITING_THRESHOLD: Duration = Duration::from_millis(3000);
pub const MAX_RING_LINES: usize = 500;

pub trait PtyOutputSink: Send + Sync + 'static {
    fn send(&self, chunk: Vec<u8>) -> bool;
}

pub trait PtyEventSink: Send + Sync + 'static {
    fn on_status(&self, event: PtyStatusEvent);
    fn on_exit(&self, event: PtyExitEvent);
}

pub struct PtyStreamState {
    pub ring: Mutex<VecDeque<String>>,
    pub partial_line: Mutex<String>,
    pub detected_ports: Mutex<Vec<u16>>,
}

impl Default for PtyStreamState {
    fn default() -> Self {
        Self::new()
    }
}

impl PtyStreamState {
    pub fn new() -> Self {
        Self {
            ring: Mutex::new(VecDeque::with_capacity(MAX_RING_LINES)),
            partial_line: Mutex::new(String::new()),
            detected_ports: Mutex::new(Vec::new()),
        }
    }

    pub fn append_stripped(&self, raw_bytes: &[u8]) {
        let clean = strip_ansi(&String::from_utf8_lossy(raw_bytes));
        let Ok(mut partial) = self.partial_line.lock() else {
            return;
        };
        let Ok(mut ring) = self.ring.lock() else {
            return;
        };
        for ch in clean.chars() {
            if ch == '\n' {
                if ring.len() >= MAX_RING_LINES {
                    ring.pop_front();
                }
                ring.push_back(std::mem::take(&mut *partial));
            } else {
                partial.push(ch);
            }
        }
    }

    pub fn tail(&self, count: usize) -> (Vec<String>, usize) {
        let Ok(ring) = self.ring.lock() else {
            return (Vec::new(), 0);
        };
        let total = ring.len();
        let skip = total.saturating_sub(count);
        (ring.iter().skip(skip).cloned().collect(), total)
    }
}

pub fn build_shell_argv(shell: &str, command: Option<&str>, args: &[String]) -> Vec<String> {
    let clean_cmd = command.map(str::trim).filter(|c| !c.is_empty());
    let Some(bin) = clean_cmd else {
        return vec!["-l".to_string(), "-i".to_string()];
    };

    let mut cmd_parts = Vec::with_capacity(1 + args.len());
    cmd_parts.push(shell_quote(bin));
    for arg in args {
        cmd_parts.push(shell_quote(arg));
    }
    let full_cmd = cmd_parts.join(" ");

    let base = Path::new(shell)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("zsh");
    match base {
        "fish" => vec!["-l".to_string(), "-C".to_string(), full_cmd],
        _ => vec![
            "-l".to_string(),
            "-i".to_string(),
            "-c".to_string(),
            format!("{full_cmd}; exec \"$0\" -l -i"),
        ],
    }
}

fn shell_quote(raw: &str) -> String {
    if raw.is_empty() {
        return "''".to_string();
    }
    if raw
        .bytes()
        .all(|b| matches!(b, b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'_' | b'-' | b'.' | b'/'))
    {
        return raw.to_string();
    }
    format!("'{}'", raw.replace('\'', "'\"'\"'"))
}

pub fn spawn_output_pipeline(
    pty_id: String,
    mut reader: Box<dyn Read + Send>,
    stream_state: Arc<PtyStreamState>,
    output_sink: Arc<dyn PtyOutputSink>,
    event_sink: Arc<dyn PtyEventSink>,
) {
    let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(64);
    thread::spawn(move || {
        let mut buf = vec![0u8; READ_BUF_BYTES];
        while let Ok(read_len) = reader.read(&mut buf) {
            if read_len == 0 {
                break;
            }
            if tx.send(buf[..read_len].to_vec()).is_err() {
                break;
            }
        }
    });

    thread::spawn(move || {
        let mut has_output = false;
        let mut waiting_emitted = false;
        let mut last_state = PaneStatus::Idle;
        let mut last_output_at = Instant::now();

        loop {
            let first = if has_output && !waiting_emitted && last_state != PaneStatus::Attention {
                let elapsed = last_output_at.elapsed();
                if elapsed >= SILENCE_WAITING_THRESHOLD {
                    waiting_emitted = true;
                    last_state = PaneStatus::Waiting;
                    let ports = snapshot_ports(&stream_state.detected_ports);
                    event_sink.on_status(PtyStatusEvent {
                        pty_id: pty_id.clone(),
                        state: PaneStatus::Waiting,
                        bell: false,
                        notice: None,
                        detected_ports: ports,
                    });
                    continue;
                }
                match rx.recv_timeout(SILENCE_WAITING_THRESHOLD.saturating_sub(elapsed)) {
                    Ok(chunk) => chunk,
                    Err(mpsc::RecvTimeoutError::Timeout) => continue,
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
            } else {
                match rx.recv() {
                    Ok(chunk) => chunk,
                    Err(_) => break,
                }
            };

            let mut batch = first;
            let deadline = Instant::now() + COALESCE_WINDOW;
            while batch.len() < COALESCE_MAX_BYTES {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                match rx.recv_timeout(remaining) {
                    Ok(more) => batch.extend_from_slice(&more),
                    Err(_) => break,
                }
            }

            has_output = true;
            waiting_emitted = false;
            last_output_at = Instant::now();
            stream_state.append_stripped(&batch);
            let signals = scan_terminal_signals(&batch);
            let _ = output_sink.send(batch);

            if signals.bell || signals.notice.is_some() || !signals.detected_ports.is_empty() {
                let ports = merge_ports(&stream_state.detected_ports, &signals.detected_ports);
                let next_state = if signals.notice.is_some() || signals.bell {
                    PaneStatus::Attention
                } else {
                    PaneStatus::Running
                };
                last_state = next_state;
                event_sink.on_status(PtyStatusEvent {
                    pty_id: pty_id.clone(),
                    state: next_state,
                    bell: signals.bell,
                    notice: signals.notice,
                    detected_ports: ports,
                });
            } else if last_state != PaneStatus::Running {
                last_state = PaneStatus::Running;
                let ports = snapshot_ports(&stream_state.detected_ports);
                event_sink.on_status(PtyStatusEvent {
                    pty_id: pty_id.clone(),
                    state: PaneStatus::Running,
                    bell: false,
                    notice: None,
                    detected_ports: ports,
                });
            }
        }
        event_sink.on_exit(PtyExitEvent {
            pty_id,
            exit_code: None,
            signal: None,
        });
    });
}

fn snapshot_ports(target: &Mutex<Vec<u16>>) -> Vec<u16> {
    target.lock().map_or_else(|_| Vec::new(), |g| g.clone())
}

fn merge_ports(target: &Mutex<Vec<u16>>, incoming: &[u16]) -> Vec<u16> {
    let Ok(mut guard) = target.lock() else {
        return incoming.to_vec();
    };
    for &port in incoming {
        if !guard.contains(&port) {
            guard.push(port);
        }
    }
    guard.clone()
}
