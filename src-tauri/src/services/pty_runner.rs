use std::collections::VecDeque;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crate::contracts::{
    AgentAttentionKind, AgentStatusState, PaneStatus, PtyExitEvent, PtyOscCwdEvent, PtyStatusEvent,
};
use crate::services::ansi::{strip_ansi, CompiledTrigger, TerminalStreamParser};
use crate::services::shell_integration::shell_quote;

const BURST_COALESCE_WINDOW: Duration = Duration::from_micros(2500);
const INTERACTIVE_IDLE_RESET: Duration = Duration::from_millis(8);
const INTERACTIVE_FAST_MAX_BYTES: usize = 4 * 1024;
const BURST_ENTER_THRESHOLD_BYTES: usize = 8 * 1024;
const COALESCE_MAX_BYTES: usize = 64 * 1024;
const READ_BUF_BYTES: usize = 16 * 1024;
const SILENCE_WAITING_THRESHOLD: Duration = Duration::from_millis(3000);
const TRIGGER_COOLDOWN: Duration = Duration::from_secs(3);
const MAX_DETECTED_PORTS: usize = 8;
const PORT_RECHECK_INTERVAL: Duration = Duration::from_secs(5);
const PORT_PROBE_TIMEOUT: Duration = Duration::from_millis(60);
pub const PTY_HIGH_WATERMARK_BYTES: usize = 512 * 1024;
pub const PTY_LOW_WATERMARK_BYTES: usize = 128 * 1024;
const PTY_ACK_STALL_TIMEOUT: Duration = Duration::from_secs(2);
pub const MAX_RING_LINES: usize = 500;
pub const MAX_PARTIAL_LINE_BYTES: usize = 4096;

#[derive(Default)]
struct FlowState {
    unacked_bytes: usize,
    paused: bool,
    closed: bool,
}

#[derive(Default)]
pub struct PtyFlowControl {
    inner: (Mutex<FlowState>, Condvar),
}

impl PtyFlowControl {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn record_sent(&self, bytes: usize) {
        let Ok(mut guard) = self.inner.0.lock() else {
            return;
        };
        if guard.closed {
            return;
        }
        guard.unacked_bytes = guard.unacked_bytes.saturating_add(bytes);
        if guard.unacked_bytes >= PTY_HIGH_WATERMARK_BYTES {
            guard.paused = true;
        }
    }

    pub fn wait_if_paused(&self) {
        let Ok(mut guard) = self.inner.0.lock() else {
            return;
        };
        while guard.paused && !guard.closed {
            let Ok((next, timed_out)) = self.inner.1.wait_timeout(guard, PTY_ACK_STALL_TIMEOUT)
            else {
                return;
            };
            guard = next;
            if timed_out.timed_out() && guard.paused && !guard.closed {
                guard.unacked_bytes = 0;
                guard.paused = false;
                break;
            }
        }
    }

    pub fn ack(&self, bytes: usize) {
        let Ok(mut guard) = self.inner.0.lock() else {
            return;
        };
        guard.unacked_bytes = guard.unacked_bytes.saturating_sub(bytes);
        if guard.paused && guard.unacked_bytes <= PTY_LOW_WATERMARK_BYTES {
            guard.paused = false;
            self.inner.1.notify_all();
        }
    }

    pub fn close(&self) {
        if let Ok(mut guard) = self.inner.0.lock() {
            guard.closed = true;
            guard.paused = false;
        }
        self.inner.1.notify_all();
    }

    #[cfg(test)]
    pub fn is_paused(&self) -> bool {
        self.inner.0.lock().is_ok_and(|g| g.paused)
    }
}

const DEC2026_BEGIN: &[u8] = b"\x1b[?2026h";
const DEC2026_END: &[u8] = b"\x1b[?2026l";

pub trait PtyOutputSink: Send + Sync + 'static {
    fn send(&self, chunk: Vec<u8>) -> bool;
}

pub trait PtyEventSink: Send + Sync + 'static {
    fn on_status(&self, event: PtyStatusEvent);
    fn on_osc_cwd(&self, event: PtyOscCwdEvent);
    fn on_exit(&self, event: PtyExitEvent);
}

#[derive(Default)]
pub struct PartialLineState {
    pub text: String,
    pub cr_pending: bool,
}

pub struct PtyStreamState {
    pub ring: Mutex<VecDeque<String>>,
    pub partial: Mutex<PartialLineState>,
    pub detected_ports: Mutex<Vec<u16>>,
    pub flow_control: PtyFlowControl,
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
            partial: Mutex::new(PartialLineState::default()),
            detected_ports: Mutex::new(Vec::new()),
            flow_control: PtyFlowControl::new(),
        }
    }

    pub fn append_stripped(&self, raw_bytes: &[u8]) {
        let clean = strip_ansi(&String::from_utf8_lossy(raw_bytes));
        self.append_clean_text(&clean);
    }

    pub fn append_clean_text(&self, clean: &str) {
        // Lock order is always `partial` then `ring` across all methods.
        let Ok(mut partial) = self.partial.lock() else {
            return;
        };
        let Ok(mut ring) = self.ring.lock() else {
            return;
        };
        for ch in clean.chars() {
            if ch == '\r' {
                partial.cr_pending = true;
            } else if ch == '\n' {
                partial.cr_pending = false;
                if ring.len() >= MAX_RING_LINES {
                    ring.pop_front();
                }
                ring.push_back(std::mem::take(&mut partial.text));
            } else {
                if partial.cr_pending {
                    partial.text.clear();
                    partial.cr_pending = false;
                }
                if partial.text.len() + ch.len_utf8() <= MAX_PARTIAL_LINE_BYTES {
                    partial.text.push(ch);
                }
            }
        }
    }

    pub fn tail(&self, count: usize) -> (Vec<String>, usize) {
        // Lock order is always `partial` then `ring`.
        let Ok(partial) = self.partial.lock() else {
            return (Vec::new(), 0);
        };
        let Ok(ring) = self.ring.lock() else {
            return (Vec::new(), 0);
        };
        let has_partial = !partial.text.is_empty();
        let total = ring.len() + usize::from(has_partial);
        if count == 0 || total == 0 {
            return (Vec::new(), total);
        }
        let skip = total.saturating_sub(count);
        let mut lines: Vec<String> = ring.iter().skip(skip).cloned().collect();
        if has_partial && lines.len() < count {
            lines.push(partial.text.clone());
        }
        (lines, total)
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

    let base = super::shell_integration::shell_name(shell);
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

struct OutputLoopState<'a> {
    pty_id: &'a str,
    stream_state: &'a Arc<PtyStreamState>,
    parser: TerminalStreamParser,
    triggers: &'a [CompiledTrigger],
    output_sink: &'a Arc<dyn PtyOutputSink>,
    event_sink: &'a Arc<dyn PtyEventSink>,
    last_state: PaneStatus,
    last_cwd: Option<String>,
    last_trigger_at: Option<Instant>,
    seen_structured_protocol: bool,
}

fn map_agent_state_to_pane_status(state: AgentStatusState) -> PaneStatus {
    match state {
        AgentStatusState::Working => PaneStatus::Running,
        AgentStatusState::Blocked | AgentStatusState::Error => PaneStatus::Attention,
        AgentStatusState::Done | AgentStatusState::Idle => PaneStatus::Idle,
    }
}

fn rfind_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack
        .windows(needle.len())
        .rposition(|window| window == needle)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Dec2026BatchBoundary {
    None,
    OpenFrame,
    ClosedFrame,
}

fn inspect_dec2026_boundary(buf: &[u8]) -> Dec2026BatchBoundary {
    let last_begin = rfind_subslice(buf, DEC2026_BEGIN);
    let last_end = rfind_subslice(buf, DEC2026_END);
    match (last_begin, last_end) {
        (Some(b), Some(e)) if b > e => Dec2026BatchBoundary::OpenFrame,
        (Some(_), None) => Dec2026BatchBoundary::OpenFrame,
        (_, Some(_)) => Dec2026BatchBoundary::ClosedFrame,
        (None, None) => Dec2026BatchBoundary::None,
    }
}

pub(crate) struct AdaptivePacer {
    burst_window_bytes: usize,
    last_flush_at: Option<Instant>,
}

impl AdaptivePacer {
    pub(crate) fn new() -> Self {
        Self {
            burst_window_bytes: 0,
            last_flush_at: None,
        }
    }

    pub(crate) fn coalesce_chunk(
        &mut self,
        rx: &mpsc::Receiver<Vec<u8>>,
        first: Vec<u8>,
        now: Instant,
    ) -> Vec<u8> {
        let mut batch = first;
        while batch.len() < COALESCE_MAX_BYTES {
            match rx.try_recv() {
                Ok(more) => batch.extend_from_slice(&more),
                Err(_) => break,
            }
        }

        if self
            .last_flush_at
            .is_none_or(|prev| now.saturating_duration_since(prev) >= INTERACTIVE_IDLE_RESET)
        {
            self.burst_window_bytes = 0;
        }
        self.burst_window_bytes = self.burst_window_bytes.saturating_add(batch.len());

        let boundary = inspect_dec2026_boundary(&batch);
        let should_coalesce = match boundary {
            Dec2026BatchBoundary::ClosedFrame => false,
            Dec2026BatchBoundary::OpenFrame => batch.len() < COALESCE_MAX_BYTES,
            Dec2026BatchBoundary::None => {
                batch.len() > INTERACTIVE_FAST_MAX_BYTES
                    || self.burst_window_bytes > BURST_ENTER_THRESHOLD_BYTES
            }
        };

        if should_coalesce {
            let deadline = Instant::now() + BURST_COALESCE_WINDOW;
            while batch.len() < COALESCE_MAX_BYTES {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                match rx.recv_timeout(remaining) {
                    Ok(more) => {
                        self.burst_window_bytes =
                            self.burst_window_bytes.saturating_add(more.len());
                        batch.extend_from_slice(&more);
                        if inspect_dec2026_boundary(&batch) == Dec2026BatchBoundary::ClosedFrame {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        }

        self.last_flush_at = Some(Instant::now());
        batch
    }
}

fn process_batch(state: &mut OutputLoopState<'_>, batch: Vec<u8>) -> bool {
    let parsed = state.parser.feed(&batch, state.triggers);
    state.stream_state.append_clean_text(&parsed.stripped);
    let signals = parsed.signals;
    let sink_alive = state.output_sink.send(batch);

    if let Some(next_cwd) = signals.cwd {
        if state.last_cwd.as_deref() != Some(next_cwd.as_str()) {
            state.last_cwd = Some(next_cwd.clone());
            state.event_sink.on_osc_cwd(PtyOscCwdEvent {
                pty_id: state.pty_id.to_string(),
                cwd: next_cwd,
            });
        }
    }

    let throttled_trigger = if state.seen_structured_protocol || signals.agent_state.is_some() {
        None
    } else {
        signals.trigger_notice.filter(|_| {
            let allow = state
                .last_trigger_at
                .is_none_or(|prev| prev.elapsed() >= TRIGGER_COOLDOWN);
            if allow {
                state.last_trigger_at = Some(Instant::now());
            }
            allow
        })
    };
    let notice = signals.notice.or(throttled_trigger);

    if let Some(agent_state) = signals.agent_state {
        state.seen_structured_protocol = true;
        let ports = merge_ports(&state.stream_state.detected_ports, &signals.detected_ports);
        let next_state = map_agent_state_to_pane_status(agent_state);
        state.last_state = next_state;
        state.event_sink.on_status(PtyStatusEvent {
            pty_id: state.pty_id.to_string(),
            state: next_state,
            bell: signals.bell,
            notice: notice.or(signals.status_detail.clone()),
            detected_ports: ports,
            progress: signals.progress,
            attention_kind: signals.attention_kind,
            status_detail: signals.status_detail,
            structured_protocol: true,
        });
    } else if signals.bell || notice.is_some() || !signals.detected_ports.is_empty() {
        let ports = merge_ports(&state.stream_state.detected_ports, &signals.detected_ports);
        let next_state = if notice.is_some() || signals.bell {
            PaneStatus::Attention
        } else {
            PaneStatus::Running
        };
        state.last_state = next_state;
        state.event_sink.on_status(PtyStatusEvent {
            pty_id: state.pty_id.to_string(),
            state: next_state,
            bell: signals.bell,
            notice,
            detected_ports: ports,
            progress: signals.progress,
            attention_kind: signals.bell.then_some(AgentAttentionKind::Generic),
            status_detail: None,
            structured_protocol: state.seen_structured_protocol,
        });
    } else if let Some(progress) = signals.progress {
        // Pure OSC 9;4 progress updates keep current state and must never raise Attention.
        let ports = snapshot_ports(&state.stream_state.detected_ports);
        state.event_sink.on_status(PtyStatusEvent {
            pty_id: state.pty_id.to_string(),
            state: state.last_state,
            bell: false,
            notice: None,
            detected_ports: ports,
            progress: Some(progress),
            attention_kind: None,
            status_detail: None,
            structured_protocol: state.seen_structured_protocol,
        });
    } else if state.last_state != PaneStatus::Running {
        state.last_state = PaneStatus::Running;
        let ports = snapshot_ports(&state.stream_state.detected_ports);
        state.event_sink.on_status(PtyStatusEvent {
            pty_id: state.pty_id.to_string(),
            state: PaneStatus::Running,
            bell: false,
            notice: None,
            detected_ports: ports,
            progress: None,
            attention_kind: None,
            status_detail: None,
            structured_protocol: state.seen_structured_protocol,
        });
    }
    sink_alive
}

pub type PtyEofCallback = Box<dyn FnOnce(bool) -> (Option<i32>, Option<String>) + Send>;

fn maybe_recheck_ports(state: &OutputLoopState<'_>, last_port_check_at: &mut Instant) {
    if snapshot_ports(&state.stream_state.detected_ports).is_empty()
        || last_port_check_at.elapsed() < PORT_RECHECK_INTERVAL
    {
        return;
    }
    let pruned = prune_ports_with(&state.stream_state.detected_ports, probe_local_port_alive);
    *last_port_check_at = Instant::now();
    if let Some(ports) = pruned {
        state.event_sink.on_status(PtyStatusEvent {
            pty_id: state.pty_id.to_string(),
            state: state.last_state,
            bell: false,
            notice: None,
            detected_ports: ports,
            progress: None,
            attention_kind: None,
            status_detail: None,
            structured_protocol: state.seen_structured_protocol,
        });
    }
}

fn next_output_chunk(
    rx: &mpsc::Receiver<Vec<u8>>,
    state: &mut OutputLoopState<'_>,
    has_output: bool,
    waiting_emitted: &mut bool,
    last_output_at: Instant,
    last_port_check_at: Instant,
) -> Option<Vec<u8>> {
    loop {
        let mut wait_timeout: Option<Duration> = None;
        if has_output
            && !*waiting_emitted
            && !state.seen_structured_protocol
            && state.last_state != PaneStatus::Attention
        {
            let elapsed = last_output_at.elapsed();
            if elapsed >= SILENCE_WAITING_THRESHOLD {
                *waiting_emitted = true;
                state.last_state = PaneStatus::Waiting;
                state.event_sink.on_status(PtyStatusEvent {
                    pty_id: state.pty_id.to_string(),
                    state: PaneStatus::Waiting,
                    bell: false,
                    notice: None,
                    detected_ports: snapshot_ports(&state.stream_state.detected_ports),
                    progress: None,
                    attention_kind: None,
                    status_detail: None,
                    structured_protocol: false,
                });
                continue;
            }
            wait_timeout = Some(SILENCE_WAITING_THRESHOLD.saturating_sub(elapsed));
        }
        if !snapshot_ports(&state.stream_state.detected_ports).is_empty() {
            let port_wait = PORT_RECHECK_INTERVAL.saturating_sub(last_port_check_at.elapsed());
            wait_timeout = Some(wait_timeout.map_or(port_wait, |w| w.min(port_wait)));
        }
        match wait_timeout {
            Some(timeout) => match rx.recv_timeout(timeout) {
                Ok(chunk) => return Some(chunk),
                Err(mpsc::RecvTimeoutError::Timeout) => return None,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    *waiting_emitted = true;
                    return Some(Vec::new());
                }
            },
            None => return rx.recv().ok(),
        }
    }
}

pub fn spawn_output_pipeline(
    pty_id: String,
    mut reader: Box<dyn Read + Send>,
    stream_state: Arc<PtyStreamState>,
    triggers: Vec<CompiledTrigger>,
    output_sink: Arc<dyn PtyOutputSink>,
    event_sink: Arc<dyn PtyEventSink>,
    on_eof: PtyEofCallback,
) {
    let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(64);
    thread::spawn(move || {
        let mut buf = vec![0u8; READ_BUF_BYTES];
        while let Ok(read_len) = reader.read(&mut buf) {
            if read_len == 0 {
                break;
            }
            if tx.send(buf[..read_len].to_vec()).is_err() {
                #[cfg(windows)]
                let _ = std::io::copy(&mut reader, &mut std::io::sink());
                break;
            }
        }
    });

    thread::spawn(move || {
        let mut has_output = false;
        let mut waiting_emitted = false;
        let mut last_output_at = Instant::now();
        let mut last_port_check_at = Instant::now();
        let mut sink_alive = true;
        let mut pacer = AdaptivePacer::new();
        let mut state = OutputLoopState {
            pty_id: &pty_id,
            stream_state: &stream_state,
            parser: TerminalStreamParser::default(),
            triggers: &triggers,
            output_sink: &output_sink,
            event_sink: &event_sink,
            last_state: PaneStatus::Idle,
            last_cwd: None,
            last_trigger_at: None,
            seen_structured_protocol: false,
        };

        loop {
            state.stream_state.flow_control.wait_if_paused();
            maybe_recheck_ports(&state, &mut last_port_check_at);
            let first = match next_output_chunk(
                &rx,
                &mut state,
                has_output,
                &mut waiting_emitted,
                last_output_at,
                last_port_check_at,
            ) {
                None => continue,
                Some(chunk) if chunk.is_empty() => break,
                Some(chunk) => chunk,
            };

            let batch = pacer.coalesce_chunk(&rx, first, Instant::now());
            let batch_len = batch.len();
            has_output = true;
            waiting_emitted = false;
            last_output_at = Instant::now();
            if !process_batch(&mut state, batch) {
                sink_alive = false;
                break;
            }
            state.stream_state.flow_control.record_sent(batch_len);
        }
        stream_state.flow_control.close();
        drop(rx);
        let (exit_code, signal) = on_eof(sink_alive);
        if sink_alive {
            event_sink.on_exit(PtyExitEvent {
                pty_id,
                exit_code,
                signal,
            });
        }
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
            if guard.len() >= MAX_DETECTED_PORTS {
                guard.remove(0);
            }
            guard.push(port);
        }
    }
    guard.clone()
}

fn probe_local_port_alive(port: u16) -> bool {
    let v4 = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    if std::net::TcpStream::connect_timeout(&v4, PORT_PROBE_TIMEOUT).is_ok() {
        return true;
    }
    let v6 = std::net::SocketAddr::from(([0, 0, 0, 0, 0, 0, 0, 1], port));
    std::net::TcpStream::connect_timeout(&v6, PORT_PROBE_TIMEOUT).is_ok()
}

fn prune_ports_with<F: Fn(u16) -> bool>(target: &Mutex<Vec<u16>>, is_alive: F) -> Option<Vec<u16>> {
    let snapshot = snapshot_ports(target);
    if snapshot.is_empty() {
        return None;
    }
    let alive: Vec<u16> = snapshot.into_iter().filter(|&p| is_alive(p)).collect();
    let Ok(mut guard) = target.lock() else {
        return None;
    };
    let before_len = guard.len();
    guard.retain(|p| alive.contains(p));
    (guard.len() != before_len).then(|| guard.clone())
}

pub fn agy_log_dir(temp_root: &Path) -> PathBuf {
    temp_root.join("aiter-agy-logs")
}

pub fn agy_log_path_for_pty(temp_root: &Path, pty_id: &str) -> Option<PathBuf> {
    let clean = pty_id.trim();
    if clean.is_empty()
        || !clean
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return None;
    }
    Some(agy_log_dir(temp_root).join(format!("{clean}.log")))
}

pub fn cleanup_stale_agy_logs(temp_root: &Path, max_age: Duration) {
    let dir = agy_log_dir(temp_root);
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return;
    };
    let now = std::time::SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("log") {
            continue;
        }
        let stale = std::fs::metadata(&path)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|mtime| now.duration_since(mtime).ok())
            .is_some_and(|age| age > max_age);
        if stale {
            let _ = std::fs::remove_file(&path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interactive_keystroke_echo_flushes_immediately_without_coalesce_delay() {
        let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(16);
        let _ = tx.send(b"b".to_vec());
        let mut pacer = AdaptivePacer::new();
        let started = Instant::now();
        let out = pacer.coalesce_chunk(&rx, b"a".to_vec(), started);
        assert_eq!(out, b"ab");
        assert!(started.elapsed() < Duration::from_millis(2));
    }

    #[test]
    fn dec2026_open_frame_waits_briefly_and_breaks_immediately_on_frame_end() {
        let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(16);
        thread::spawn(move || {
            thread::sleep(Duration::from_micros(600));
            let _ = tx.send(b"frame-body\x1b[?2026l".to_vec());
        });
        let mut pacer = AdaptivePacer::new();
        let started = Instant::now();
        let out = pacer.coalesce_chunk(&rx, b"\x1b[?2026hheader-".to_vec(), started);
        assert_eq!(out, b"\x1b[?2026hheader-frame-body\x1b[?2026l");
        assert!(started.elapsed() < Duration::from_millis(8));
    }

    #[test]
    fn high_throughput_burst_coalesces_stream_and_resets_after_idle_gap() {
        let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(16);
        let big_first = vec![b'x'; 5 * 1024];
        thread::spawn(move || {
            thread::sleep(Duration::from_micros(500));
            let _ = tx.send(b"tail".to_vec());
        });
        let mut pacer = AdaptivePacer::new();
        let t0 = Instant::now();
        let merged = pacer.coalesce_chunk(&rx, big_first, t0);
        assert_eq!(merged.len(), 5 * 1024 + 4);
        assert!(merged.ends_with(b"tail"));

        // After an idle gap >= 8ms, small interactive echo returns to 0ms fast-lane.
        let t1 = Instant::now() + Duration::from_millis(12);
        let started_fast = Instant::now();
        let echo = pacer.coalesce_chunk(&rx, b"k".to_vec(), t1);
        assert_eq!(echo, b"k");
        assert!(started_fast.elapsed() < Duration::from_millis(2));
    }

    #[test]
    fn detected_ports_cap_and_prune_dead_ports() {
        let ports = Mutex::new(Vec::new());
        let incoming: Vec<u16> = (3000..3012).collect();
        let merged = merge_ports(&ports, &incoming);
        assert_eq!(merged.len(), MAX_DETECTED_PORTS);
        assert_eq!(merged, vec![3004, 3005, 3006, 3007, 3008, 3009, 3010, 3011]);

        let pruned = prune_ports_with(&ports, |p| p == 3006 || p == 3010);
        assert_eq!(pruned, Some(vec![3006, 3010]));
        assert_eq!(prune_ports_with(&ports, |p| p == 3006 || p == 3010), None);
    }

    #[test]
    fn flow_control_pauses_at_high_watermark_and_resumes_at_low_watermark() {
        let fc = Arc::new(PtyFlowControl::new());
        fc.record_sent(PTY_HIGH_WATERMARK_BYTES);
        assert!(fc.is_paused());

        // Acking partial amount that stays above low watermark keeps it paused.
        fc.ack(PTY_HIGH_WATERMARK_BYTES - PTY_LOW_WATERMARK_BYTES - 1);
        assert!(fc.is_paused());

        let fc_bg = Arc::clone(&fc);
        let waiter = thread::spawn(move || {
            fc_bg.wait_if_paused();
        });
        thread::sleep(Duration::from_millis(20));
        assert!(!waiter.is_finished());

        // Acking down to low watermark unblocks waiter.
        fc.ack(1);
        assert!(!fc.is_paused());
        assert!(waiter.join().is_ok());
    }

    #[test]
    fn flow_control_close_unblocks_waiting_thread() {
        let fc = Arc::new(PtyFlowControl::new());
        fc.record_sent(PTY_HIGH_WATERMARK_BYTES);
        assert!(fc.is_paused());

        let fc_bg = Arc::clone(&fc);
        let waiter = thread::spawn(move || {
            fc_bg.wait_if_paused();
        });
        thread::sleep(Duration::from_millis(20));
        fc.close();
        assert!(!fc.is_paused());
        assert!(waiter.join().is_ok());
    }
}
