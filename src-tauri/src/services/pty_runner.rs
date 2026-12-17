use std::collections::VecDeque;
use std::io::Read;
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crate::contracts::{
    AgentAttentionKind, AgentStatusState, PaneStatus, PtyExitEvent, PtyOscCwdEvent, PtyStatusEvent,
};
use crate::services::ansi::{strip_ansi, CompiledTrigger, TerminalStreamParser};
use crate::services::ansi_line::{TerminalLineOp, VirtualLine};
#[path = "pty_pacer.rs"]
mod pty_pacer;
#[path = "pty_ports.rs"]
mod pty_ports;
use crate::services::pty_command_blocks::CommandBlockTracker;
use crate::services::pty_screen::PtyScreenState;
use crate::services::shell_integration::shell_quote;
use pty_pacer::AdaptivePacer;
use pty_ports::PortChecks;

const READ_BUF_BYTES: usize = 16 * 1024;
const SILENCE_WAITING_THRESHOLD: Duration = Duration::from_millis(3000);
const TRIGGER_COOLDOWN: Duration = Duration::from_secs(3);
const MAX_DETECTED_PORTS: usize = 8;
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

pub trait PtyOutputSink: Send + Sync + 'static {
    fn send(&self, chunk: Vec<u8>) -> bool;
}

pub trait PtyEventSink: Send + Sync + 'static {
    fn on_status(&self, event: PtyStatusEvent);
    fn on_osc_cwd(&self, event: PtyOscCwdEvent);
    fn on_exit(&self, event: PtyExitEvent);
}

#[derive(Default)]
pub(super) struct RingBufferState {
    pub(super) lines: VecDeque<String>,
    pub(super) total_lines_emitted: u64,
    pub(super) commands: CommandBlockTracker,
}

pub struct PtyStreamState {
    pub(super) ring: Mutex<RingBufferState>,
    pub partial: Mutex<VirtualLine>,
    screen: Mutex<PtyScreenState>,
    pub detected_ports: Mutex<Vec<u16>>,
    pub live_cwd: Mutex<Option<String>>,
    pub last_status: Mutex<PaneStatus>,
    pub last_command_exit_code: Mutex<Option<i32>>,
    pub flow_control: PtyFlowControl,
}

impl Default for PtyStreamState {
    fn default() -> Self {
        Self::new()
    }
}

impl PtyStreamState {
    pub fn new() -> Self {
        Self::with_size(24, 80)
    }

    pub fn with_size(rows: u16, cols: u16) -> Self {
        Self {
            ring: Mutex::new(RingBufferState {
                lines: VecDeque::with_capacity(MAX_RING_LINES),
                total_lines_emitted: 0,
                commands: CommandBlockTracker::default(),
            }),
            partial: Mutex::new(VirtualLine::default()),
            screen: Mutex::new(PtyScreenState::with_size(rows, cols)),
            detected_ports: Mutex::new(Vec::new()),
            live_cwd: Mutex::new(None),
            last_status: Mutex::new(PaneStatus::Running),
            last_command_exit_code: Mutex::new(None),
            flow_control: PtyFlowControl::new(),
        }
    }

    pub fn feed_raw_bytes(&self, raw: &[u8]) -> bool {
        self.screen
            .lock()
            .map_or(true, |mut guard| guard.process_raw(raw))
    }

    pub fn is_tui_active(&self) -> bool {
        self.screen.lock().is_ok_and(|guard| guard.is_tui_active())
    }

    pub fn resize_screen(&self, rows: u16, cols: u16) {
        if let Ok(mut guard) = self.screen.lock() {
            guard.resize(rows, cols);
        }
    }

    pub fn set_live_cwd(&self, cwd: String) {
        if let Ok(mut guard) = self.live_cwd.lock() {
            *guard = Some(cwd);
        }
    }

    pub fn set_status(&self, status: PaneStatus) {
        if let Ok(mut guard) = self.last_status.lock() {
            *guard = status;
        }
    }

    pub fn set_last_command_exit_code(&self, code: i32) {
        if let Ok(mut guard) = self.last_command_exit_code.lock() {
            *guard = Some(code);
        }
    }

    pub fn snapshot_stream_meta(&self) -> (Option<String>, PaneStatus, Vec<u16>, Option<i32>, u64) {
        let cwd = self.live_cwd.lock().ok().and_then(|g| g.clone());
        let status = self.last_status.lock().map_or(PaneStatus::Running, |g| *g);
        let ports = snapshot_ports(&self.detected_ports);
        let exit_code = self.last_command_exit_code.lock().ok().and_then(|g| *g);
        let cursor = self
            .screen
            .lock()
            .ok()
            .filter(|s| s.is_tui_active())
            .map_or_else(
                || self.ring.lock().map_or(0, |g| g.total_lines_emitted),
                |s| s.tui_cursor(),
            );
        (cwd, status, ports, exit_code, cursor)
    }

    pub fn append_stripped(&self, raw_bytes: &[u8]) {
        let clean = strip_ansi(&String::from_utf8_lossy(raw_bytes));
        self.append_clean_text(&clean);
    }

    pub fn apply_terminal_ops(&self, ops: &[TerminalLineOp]) {
        // Lock order is always `partial` then `ring` across all methods.
        let Ok(mut partial) = self.partial.lock() else {
            return;
        };
        let Ok(mut ring) = self.ring.lock() else {
            return;
        };
        for op in ops {
            match op {
                TerminalLineOp::CommandStart { cmdline } => {
                    let cursor = ring.total_lines_emitted;
                    ring.commands.on_command_start(
                        cmdline.clone(),
                        cursor,
                        chrono::Utc::now().timestamp_millis(),
                    );
                }
                TerminalLineOp::CommandEnd { exit_code } => {
                    let cursor = ring.total_lines_emitted;
                    let trailing = (!partial.is_empty()).then(|| partial.to_string_line());
                    ring.commands.on_command_end(
                        *exit_code,
                        cursor,
                        trailing,
                        chrono::Utc::now().timestamp_millis(),
                    );
                }
                _ => {
                    if let Some(line) = partial.apply_op(op, MAX_PARTIAL_LINE_BYTES) {
                        if ring.lines.len() >= MAX_RING_LINES {
                            ring.lines.pop_front();
                        }
                        ring.lines.push_back(line);
                        ring.total_lines_emitted = ring.total_lines_emitted.saturating_add(1);
                    }
                }
            }
        }
    }

    pub fn append_clean_text(&self, clean: &str) {
        let ops: Vec<TerminalLineOp> = clean
            .chars()
            .map(|ch| match ch {
                '\r' => TerminalLineOp::CarriageReturn,
                '\n' => TerminalLineOp::Newline,
                '\x08' => TerminalLineOp::CursorLeft(1),
                other => TerminalLineOp::Text(other),
            })
            .collect();
        self.apply_terminal_ops(&ops);
    }

    pub fn tail(&self, count: usize) -> (Vec<String>, usize) {
        if let Ok(screen) = self.screen.lock() {
            if screen.is_tui_active() {
                return screen.tail(count);
            }
        }
        // Lock order is always `partial` then `ring`.
        let Ok(partial) = self.partial.lock() else {
            return (Vec::new(), 0);
        };
        let Ok(ring) = self.ring.lock() else {
            return (Vec::new(), 0);
        };
        let has_partial = !partial.is_empty();
        let total = ring.lines.len() + usize::from(has_partial);
        if count == 0 || total == 0 {
            return (Vec::new(), total);
        }
        let skip = total.saturating_sub(count);
        let mut lines: Vec<String> = ring.lines.iter().skip(skip).cloned().collect();
        if has_partial && lines.len() < count {
            lines.push(partial.to_string_line());
        }
        (lines, total)
    }

    pub fn tail_since(
        &self,
        tail_lines: usize,
        since_cursor: Option<u64>,
    ) -> (Vec<String>, u64, bool, usize) {
        if let Ok(screen) = self.screen.lock() {
            if screen.is_tui_active() {
                return screen.tail_since(tail_lines, since_cursor);
            }
        }
        // Lock order is always `partial` then `ring`.
        let Ok(partial) = self.partial.lock() else {
            return (Vec::new(), 0, false, 0);
        };
        let Ok(ring) = self.ring.lock() else {
            return (Vec::new(), 0, false, 0);
        };
        let has_partial = !partial.is_empty();
        let total_emitted = ring.total_lines_emitted;
        let ring_len = ring.lines.len();
        let total_buffered = ring_len + usize::from(has_partial);
        let ring_start_cursor = total_emitted.saturating_sub(ring_len as u64);

        let Some(cursor) = since_cursor.filter(|c| c & super::pty_screen::TUI_CURSOR_FLAG == 0)
        else {
            if tail_lines == 0 || total_buffered == 0 {
                return (Vec::new(), total_emitted, false, total_buffered);
            }
            let skip = total_buffered.saturating_sub(tail_lines);
            let mut lines: Vec<String> = ring.lines.iter().skip(skip).cloned().collect();
            if has_partial && lines.len() < tail_lines {
                lines.push(partial.to_string_line());
            }
            return (lines, total_emitted, false, total_buffered);
        };

        if tail_lines == 0 {
            return (
                Vec::new(),
                total_emitted,
                cursor < ring_start_cursor,
                total_buffered,
            );
        }

        let truncated = cursor < ring_start_cursor;
        let base = if truncated { ring_start_cursor } else { cursor };
        let off = usize::try_from(base.saturating_sub(ring_start_cursor)).unwrap_or(ring_len);
        let mut lines: Vec<String> = ring
            .lines
            .iter()
            .skip(off)
            .take(tail_lines)
            .cloned()
            .collect();
        let completed = u64::try_from(lines.len()).unwrap_or(u64::MAX);
        let next_cursor = base.saturating_add(completed).min(total_emitted);
        if next_cursor >= total_emitted && has_partial && lines.len() < tail_lines {
            lines.push(partial.to_string_line());
        }
        (
            lines,
            next_cursor,
            truncated || next_cursor < total_emitted,
            total_buffered,
        )
    }
}

pub fn build_shell_argv(shell: &str, command: Option<&str>, args: &[String]) -> Vec<String> {
    let base = super::shell_integration::shell_name(shell);
    let is_minimal_posix = matches!(base, "sh" | "dash" | "ash");
    let clean_cmd = command.map(str::trim).filter(|c| !c.is_empty());
    let Some(bin) = clean_cmd else {
        if is_minimal_posix {
            return vec!["-i".to_string()];
        }
        if base == "nu" {
            return Vec::new();
        }
        return vec!["-l".to_string(), "-i".to_string()];
    };

    let mut cmd_parts = Vec::with_capacity(1 + args.len());
    cmd_parts.push(shell_quote(bin));
    for arg in args {
        cmd_parts.push(shell_quote(arg));
    }
    let full_cmd = cmd_parts.join(" ");
    let posix_env_prefix = "\
if [ -n \"${AITER_EXTRA_PATH_DIR:-}\" ]; then export PATH=\"$AITER_EXTRA_PATH_DIR:$PATH\"; fi; \
if [ -n \"${AITER_OMNI_BIN_DIR:-}\" ]; then export PATH=\"$AITER_OMNI_BIN_DIR:$PATH\"; fi; \
if [ -n \"${AITER_COLORFGBG:-}\" ]; then export COLORFGBG=\"$AITER_COLORFGBG\"; fi; ";

    match base {
        "fish" => vec![
            "-l".to_string(),
            "-C".to_string(),
            format!(
                "if set -q AITER_EXTRA_PATH_DIR; and test -n \"$AITER_EXTRA_PATH_DIR\"; set -gx PATH \"$AITER_EXTRA_PATH_DIR\" $PATH; end; \
                 if set -q AITER_OMNI_BIN_DIR; and test -n \"$AITER_OMNI_BIN_DIR\"; set -gx PATH \"$AITER_OMNI_BIN_DIR\" $PATH; end; \
                 if set -q AITER_COLORFGBG; and test -n \"$AITER_COLORFGBG\"; set -gx COLORFGBG \"$AITER_COLORFGBG\"; end; \
                 {full_cmd}; set __aiter_ec $status; printf '\\e]1337;AiterCliExit=%d\\a' $__aiter_ec"
            ),
        ],
        _ if is_minimal_posix => vec![
            "-i".to_string(),
            "-c".to_string(),
            format!(
                "{posix_env_prefix}{full_cmd}; __aiter_ec=$?; printf '\\033]1337;AiterCliExit=%d\\007' \"$__aiter_ec\"; exec \"$0\" -i"
            ),
        ],
        _ => vec![
            "-l".to_string(),
            "-i".to_string(),
            "-c".to_string(),
            format!(
                "{posix_env_prefix}{full_cmd}; __aiter_ec=$?; printf '\\033]1337;AiterCliExit=%d\\007' \"$__aiter_ec\"; exec \"$0\" -l -i"
            ),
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
    port_checks: PortChecks,
}

fn map_agent_state_to_pane_status(state: AgentStatusState) -> PaneStatus {
    match state {
        AgentStatusState::Working => PaneStatus::Running,
        AgentStatusState::Blocked | AgentStatusState::Error => PaneStatus::Attention,
        AgentStatusState::Done | AgentStatusState::Idle => PaneStatus::Idle,
    }
}

struct BatchOutcome {
    sink_alive: bool,
    activity_seen: bool,
}

fn process_batch(state: &mut OutputLoopState<'_>, batch: Vec<u8>) -> BatchOutcome {
    let parsed = state.parser.feed(&batch, state.triggers);
    state.stream_state.apply_terminal_ops(&parsed.ops);
    let visual_changed = state.stream_state.feed_raw_bytes(&batch);
    let is_tui = state.stream_state.is_tui_active();
    let mut signals = parsed.signals;
    state.port_checks.observed(&signals.detected_ports);
    let sink_alive = state.output_sink.send(batch);

    if let Some(next_cwd) = signals.cwd.clone() {
        state.stream_state.set_live_cwd(next_cwd.clone());
        if state.last_cwd.as_deref() != Some(next_cwd.as_str()) {
            state.last_cwd = Some(next_cwd.clone());
            state.event_sink.on_osc_cwd(PtyOscCwdEvent {
                pty_id: state.pty_id.to_string(),
                cwd: next_cwd,
            });
        }
    }
    if let Some(code) = signals.last_command_exit_code {
        state.stream_state.set_last_command_exit_code(code);
    }

    if signals.prompt_started && signals.agent_state.is_none() && state.seen_structured_protocol {
        state.seen_structured_protocol = false;
    }

    let throttled_trigger = if state.seen_structured_protocol || signals.agent_state.is_some() {
        None
    } else {
        signals.trigger_notice.take().filter(|_| {
            let allow = state
                .last_trigger_at
                .is_none_or(|prev| prev.elapsed() >= TRIGGER_COOLDOWN);
            if allow {
                state.last_trigger_at = Some(Instant::now());
            }
            allow
        })
    };
    let notice = signals.notice.take().or(throttled_trigger);
    let has_meaningful_signals = signals.agent_state.is_some()
        || signals.bell
        || notice.is_some()
        || !signals.detected_ports.is_empty()
        || signals.progress.is_some()
        || signals.cwd.is_some()
        || signals.last_command_exit_code.is_some()
        || signals.prompt_started;

    dispatch_status_signals(state, signals, notice, is_tui, visual_changed);
    BatchOutcome {
        sink_alive,
        activity_seen: !is_tui || visual_changed || has_meaningful_signals,
    }
}

fn dispatch_status_signals(
    state: &mut OutputLoopState<'_>,
    signals: crate::services::ansi::ScanSignals,
    notice: Option<String>,
    is_tui: bool,
    visual_changed: bool,
) {
    if let Some(agent_state) = signals.agent_state {
        state.seen_structured_protocol = true;
        let ports = merge_ports(&state.stream_state.detected_ports, &signals.detected_ports);
        let next_state = map_agent_state_to_pane_status(agent_state);
        state.last_state = next_state;
        state.stream_state.set_status(next_state);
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
        } else if state.seen_structured_protocol {
            state.last_state
        } else {
            PaneStatus::Running
        };
        state.last_state = next_state;
        state.stream_state.set_status(next_state);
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
        emit_simple_status(
            state,
            state.last_state,
            None,
            Some(progress),
            state.seen_structured_protocol,
        );
    } else if !state.seen_structured_protocol
        && (!is_tui || visual_changed)
        && state.last_state != PaneStatus::Running
    {
        state.last_state = PaneStatus::Running;
        state.stream_state.set_status(PaneStatus::Running);
        emit_simple_status(
            state,
            PaneStatus::Running,
            None,
            None,
            state.seen_structured_protocol,
        );
    }
}

fn emit_simple_status(
    state: &OutputLoopState<'_>,
    status: PaneStatus,
    ports: Option<Vec<u16>>,
    progress: Option<crate::contracts::PtyProgress>,
    structured_protocol: bool,
) {
    let detected_ports =
        ports.unwrap_or_else(|| snapshot_ports(&state.stream_state.detected_ports));
    state.event_sink.on_status(PtyStatusEvent {
        pty_id: state.pty_id.to_string(),
        state: status,
        bell: false,
        notice: None,
        detected_ports,
        progress,
        attention_kind: None,
        status_detail: None,
        structured_protocol,
    });
}

pub type PtyEofCallback = Box<dyn FnOnce(bool) -> (Option<i32>, Option<String>) + Send>;

fn maybe_recheck_ports(state: &mut OutputLoopState<'_>) {
    if let Some(ports) = state.port_checks.tick(&state.stream_state.detected_ports) {
        emit_simple_status(
            state,
            state.last_state,
            Some(ports),
            None,
            state.seen_structured_protocol,
        );
    }
}

fn next_output_chunk(
    rx: &mpsc::Receiver<Vec<u8>>,
    state: &mut OutputLoopState<'_>,
    has_output: bool,
    waiting_emitted: &mut bool,
    last_output_at: Instant,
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
                state.stream_state.set_status(PaneStatus::Waiting);
                emit_simple_status(state, PaneStatus::Waiting, None, None, false);
                continue;
            }
            wait_timeout = Some(SILENCE_WAITING_THRESHOLD.saturating_sub(elapsed));
        }
        if state
            .stream_state
            .detected_ports
            .lock()
            .is_ok_and(|ports| !ports.is_empty())
        {
            let port_wait = state.port_checks.wait();
            wait_timeout = Some(wait_timeout.map_or(port_wait, |w| w.min(port_wait)));
        }
        let recv_res = match wait_timeout {
            Some(timeout) => rx.recv_timeout(timeout),
            None => rx.recv().map_err(|_| mpsc::RecvTimeoutError::Disconnected),
        };
        match recv_res {
            Ok(chunk) => return Some(chunk),
            Err(mpsc::RecvTimeoutError::Timeout) => return None,
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                *waiting_emitted = true;
                return Some(Vec::new());
            }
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
            port_checks: PortChecks::default(),
        };

        loop {
            state.stream_state.flow_control.wait_if_paused();
            maybe_recheck_ports(&mut state);
            let first = match next_output_chunk(
                &rx,
                &mut state,
                has_output,
                &mut waiting_emitted,
                last_output_at,
            ) {
                None => continue,
                Some(chunk) if chunk.is_empty() => break,
                Some(chunk) => chunk,
            };

            let batch = pacer.coalesce_chunk(&rx, first, Instant::now());
            let batch_len = batch.len();
            let outcome = process_batch(&mut state, batch);
            if !outcome.sink_alive {
                sink_alive = false;
                break;
            }
            if outcome.activity_seen || !has_output {
                has_output = true;
                waiting_emitted = false;
                last_output_at = Instant::now();
            }
            state.stream_state.flow_control.record_sent(batch_len);
        }
        drop(state);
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

pub use super::pty_launch::{agy_log_dir, agy_log_path_for_pty, cleanup_stale_agy_logs};

#[cfg(test)]
#[path = "pty_runner_tests.rs"]
mod tests;
