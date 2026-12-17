use super::*;

#[test]
fn interactive_keystroke_echo_flushes_immediately_without_coalesce_delay() {
    let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(16);
    let _ = tx.send(b"b".to_vec());
    let mut pacer = AdaptivePacer::new();
    let started = Instant::now();
    let out = pacer.coalesce_chunk(&rx, b"a".to_vec(), started);
    assert_eq!(out, b"ab");
    let mut waited = false;
    let echo = pacer.finish_batch(b"k".to_vec(), started, |_| {
        waited = true;
        None
    });
    assert!(!waited);
    assert_eq!(echo, b"k");
}

#[test]
fn dec2026_open_frame_waits_briefly_and_breaks_immediately_on_frame_end() {
    let mut pacer = AdaptivePacer::new();
    let mut chunks = [
        b"frame-body".to_vec(),
        b"\x1b[?2026l".to_vec(),
        b"next".to_vec(),
    ]
    .into_iter();
    let mut deadlines = Vec::new();
    let started = Instant::now();
    let out = pacer.finish_batch(b"\x1b[?2026hheader-".to_vec(), started, |deadline| {
        deadlines.push(deadline);
        chunks.next()
    });
    assert_eq!(out, b"\x1b[?2026hheader-frame-body\x1b[?2026l");
    assert_eq!(deadlines.len(), 2);
    assert_eq!(deadlines[0], deadlines[1]);
    assert!(deadlines[0] > started);
    assert_eq!(chunks.next(), Some(b"next".to_vec()));
}

#[test]
fn high_throughput_burst_coalesces_stream_and_resets_after_idle_gap() {
    let mut pacer = AdaptivePacer::new();
    let mut tail = Some(b"tail".to_vec());
    let merged = pacer.finish_batch(vec![b'x'; 5 * 1024], Instant::now(), |_| tail.take());
    assert_eq!(merged.len(), 5 * 1024 + 4);
    assert!(merged.ends_with(b"tail"));
    let t1 = Instant::now() + Duration::from_millis(12);
    let mut waited = false;
    let echo = pacer.finish_batch(b"k".to_vec(), t1, |_| {
        waited = true;
        None
    });
    assert_eq!(echo, b"k");
    assert!(!waited);
}

#[test]
fn detected_ports_cap_keeps_most_recent() {
    let ports = Mutex::new(Vec::new());
    let incoming: Vec<u16> = (3000..3012).collect();
    let merged = merge_ports(&ports, &incoming);
    assert_eq!(merged.len(), MAX_DETECTED_PORTS);
    assert_eq!(merged, vec![3004, 3005, 3006, 3007, 3008, 3009, 3010, 3011]);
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

#[test]
fn tail_since_supports_initial_incremental_empty_and_ring_wraparound() {
    let stream = PtyStreamState::new();
    stream.append_clean_text("line1\nline2\nline3\n");

    let (init_lines, c1, trunc1, total1) = stream.tail_since(2, None);
    assert_eq!(init_lines, vec!["line2", "line3"]);
    assert_eq!(c1, 3);
    assert!(!trunc1);
    assert_eq!(total1, 3);

    let (empty_lines, c2, trunc2, _) = stream.tail_since(10, Some(c1));
    assert_eq!(empty_lines, Vec::<String>::new());
    assert_eq!(c2, c1);
    assert!(!trunc2);

    stream.append_clean_text("line4\nline5\n");
    let (inc_lines, c3, trunc3, _) = stream.tail_since(10, Some(c2));
    assert_eq!(inc_lines, vec!["line4", "line5"]);
    assert_eq!(c3, 5);
    assert!(!trunc3);

    for i in 6..=560 {
        stream.append_clean_text(&format!("line{i}\n"));
    }
    let (wrapped_lines, c4, trunc4, total4) = stream.tail_since(3, Some(c3));
    assert!(trunc4);
    assert_eq!(total4, MAX_RING_LINES);
    assert_eq!(c4, 63);
    assert_eq!(wrapped_lines, vec!["line61", "line62", "line63"]);
    let (next_page, c5, more5, _) = stream.tail_since(3, Some(c4));
    assert!(more5);
    assert_eq!(c5, 66);
    assert_eq!(next_page, vec!["line64", "line65", "line66"]);
}

#[test]
fn apply_terminal_ops_handles_zsh_redraw_across_chunks() {
    use crate::services::ansi::TerminalStreamParser;

    let stream = PtyStreamState::new();
    let mut parser = TerminalStreamParser::new(None);
    let chunk1 = parser.feed(b"p\x08\x1b[32mprintf 'OMNI-PANE-OK-2026'", &[]);
    let chunk2 = parser.feed(
        b"\x1b[0m\x1b[27D\x1b[0mprintf 'OMNI-PANE-OK-2026'\x1b[K\r\nOMNI-PANE-OK-2026\r\n",
        &[],
    );
    stream.apply_terminal_ops(&chunk1.ops);
    stream.apply_terminal_ops(&chunk2.ops);

    let (lines, total) = stream.tail(10);
    assert_eq!(total, 2);
    assert_eq!(
        lines,
        vec![
            "printf 'OMNI-PANE-OK-2026'".to_string(),
            "OMNI-PANE-OK-2026".to_string()
        ]
    );
}

#[test]
fn next_output_chunk_returns_eof_marker_when_reader_disconnects() {
    struct NoopOutputSink;
    impl PtyOutputSink for NoopOutputSink {
        fn send(&self, _: Vec<u8>) -> bool {
            true
        }
    }
    struct NoopEventSink;
    impl PtyEventSink for NoopEventSink {
        fn on_status(&self, _: PtyStatusEvent) {}
        fn on_osc_cwd(&self, _: crate::contracts::PtyOscCwdEvent) {}
        fn on_exit(&self, _: crate::contracts::PtyExitEvent) {}
    }

    let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(1);
    drop(tx);
    let stream_state = Arc::new(PtyStreamState::new());
    let output_sink: Arc<dyn PtyOutputSink> = Arc::new(NoopOutputSink);
    let event_sink: Arc<dyn PtyEventSink> = Arc::new(NoopEventSink);
    let mut state = OutputLoopState {
        pty_id: "pty-eof",
        parser: crate::services::ansi::TerminalStreamParser::default(),
        stream_state: &stream_state,
        triggers: &[],
        output_sink: &output_sink,
        event_sink: &event_sink,
        last_state: PaneStatus::Running,
        last_cwd: None,
        last_trigger_at: None,
        seen_structured_protocol: false,
        port_checks: PortChecks::default(),
    };
    let mut waiting_emitted = false;
    let out = next_output_chunk(&rx, &mut state, false, &mut waiting_emitted, Instant::now());
    assert_eq!(out, Some(Vec::new()));
    assert!(waiting_emitted);
}

#[test]
fn structured_osc7501_idle_status_survives_redraws_and_resets_on_shell_prompt() {
    struct NoopOutputSink;
    impl PtyOutputSink for NoopOutputSink {
        fn send(&self, _: Vec<u8>) -> bool {
            true
        }
    }
    struct CollectEventSink(Mutex<Vec<PaneStatus>>);
    impl PtyEventSink for CollectEventSink {
        fn on_status(&self, ev: PtyStatusEvent) {
            if let Ok(mut g) = self.0.lock() {
                g.push(ev.state);
            }
        }
        fn on_osc_cwd(&self, _: crate::contracts::PtyOscCwdEvent) {}
        fn on_exit(&self, _: crate::contracts::PtyExitEvent) {}
    }

    let stream_state = Arc::new(PtyStreamState::new());
    let output_sink: Arc<dyn PtyOutputSink> = Arc::new(NoopOutputSink);
    let collector = Arc::new(CollectEventSink(Mutex::new(Vec::new())));
    let event_sink: Arc<dyn PtyEventSink> = collector.clone();
    let mut state = OutputLoopState {
        pty_id: "pty-codex",
        parser: crate::services::ansi::TerminalStreamParser::default(),
        stream_state: &stream_state,
        triggers: &[],
        output_sink: &output_sink,
        event_sink: &event_sink,
        last_state: PaneStatus::Running,
        last_cwd: None,
        last_trigger_at: None,
        seen_structured_protocol: false,
        port_checks: PortChecks::default(),
    };

    // 1. Codex reports working -> Running
    let o1 = process_batch(&mut state, b"\x1b]7501;state=working\x1b\\".to_vec());
    assert!(o1.sink_alive);
    assert!(state.seen_structured_protocol);
    assert_eq!(state.last_state, PaneStatus::Running);
    assert_eq!(stream_state.snapshot_stream_meta().1, PaneStatus::Running);

    // 2. Codex reports idle -> Idle, then draws prompt/TUI redraw chunk without OSC 7501
    let _ = process_batch(&mut state, b"\x1b]7501;state=idle\x1b\\".to_vec());
    assert_eq!(state.last_state, PaneStatus::Idle);
    assert_eq!(stream_state.snapshot_stream_meta().1, PaneStatus::Idle);

    let _ = process_batch(
        &mut state,
        b"\x1b[?1049h\x1b[1;1H> Ask Codex to do anything\x1b[?25h".to_vec(),
    );
    assert_eq!(state.last_state, PaneStatus::Idle);
    assert_eq!(stream_state.snapshot_stream_meta().1, PaneStatus::Idle);

    // 3. Codex transitions back to working via OSC 7501, then done -> Idle
    let _ = process_batch(&mut state, b"\x1b]7501;state=working\x1b\\".to_vec());
    assert_eq!(state.last_state, PaneStatus::Running);
    let _ = process_batch(&mut state, b"\x1b]7501;state=done\x1b\\".to_vec());
    assert_eq!(state.last_state, PaneStatus::Idle);

    // 4. Child CLI exits back to shell prompt (OSC 133;A) -> structured protocol resets
    let _ = process_batch(&mut state, b"\x1b[?1049l\x1b]133;A\x07$ ".to_vec());
    assert!(!state.seen_structured_protocol);
    assert_eq!(state.last_state, PaneStatus::Running);

    let recorded = collector.0.lock().map_or_default(|g| g.clone());
    assert_eq!(
        recorded,
        vec![
            PaneStatus::Running,
            PaneStatus::Idle,
            PaneStatus::Running,
            PaneStatus::Idle,
            PaneStatus::Running
        ]
    );
}

#[test]
fn non_structured_tui_ignores_visual_noop_frames_while_waiting() {
    struct NoopOutputSink;
    impl PtyOutputSink for NoopOutputSink {
        fn send(&self, _: Vec<u8>) -> bool {
            true
        }
    }
    struct CollectEventSink(Mutex<Vec<PaneStatus>>);
    impl PtyEventSink for CollectEventSink {
        fn on_status(&self, ev: PtyStatusEvent) {
            if let Ok(mut g) = self.0.lock() {
                g.push(ev.state);
            }
        }
        fn on_osc_cwd(&self, _: crate::contracts::PtyOscCwdEvent) {}
        fn on_exit(&self, _: crate::contracts::PtyExitEvent) {}
    }

    let stream_state = Arc::new(PtyStreamState::with_size(24, 80));
    let output_sink: Arc<dyn PtyOutputSink> = Arc::new(NoopOutputSink);
    let collector = Arc::new(CollectEventSink(Mutex::new(Vec::new())));
    let event_sink: Arc<dyn PtyEventSink> = collector.clone();
    let mut state = OutputLoopState {
        pty_id: "pty-tui",
        parser: crate::services::ansi::TerminalStreamParser::default(),
        stream_state: &stream_state,
        triggers: &[],
        output_sink: &output_sink,
        event_sink: &event_sink,
        last_state: PaneStatus::Waiting,
        last_cwd: None,
        last_trigger_at: None,
        seen_structured_protocol: false,
        port_checks: PortChecks::default(),
    };

    // Enter TUI and render initial visible content -> activity_seen = true
    let first = process_batch(&mut state, b"\x1b[?1049h\x1b[1;1H> Prompt".to_vec());
    assert!(first.activity_seen);
    assert_eq!(state.last_state, PaneStatus::Running);

    // Silence timer moves it to Waiting
    state.last_state = PaneStatus::Waiting;
    stream_state.set_status(PaneStatus::Waiting);

    // Cursor blink / no-op redraw produces zero visible screen change -> stays Waiting
    let blink = process_batch(&mut state, b"\x1b[?25l\x1b[1;9H\x1b[?25h".to_vec());
    assert!(!blink.activity_seen);
    assert_eq!(state.last_state, PaneStatus::Waiting);
    assert_eq!(stream_state.snapshot_stream_meta().1, PaneStatus::Waiting);
}

#[test]
fn tracks_osc133_command_blocks_across_completed_partial_and_running_batches() -> Result<(), String>
{
    struct NoopOutputSink;
    impl PtyOutputSink for NoopOutputSink {
        fn send(&self, _: Vec<u8>) -> bool {
            true
        }
    }
    struct NoopSink;
    impl PtyEventSink for NoopSink {
        fn on_status(&self, _: PtyStatusEvent) {}
        fn on_osc_cwd(&self, _: crate::contracts::PtyOscCwdEvent) {}
        fn on_exit(&self, _: crate::contracts::PtyExitEvent) {}
    }

    let stream_state = Arc::new(PtyStreamState::with_size(24, 80));
    let output_sink: Arc<dyn PtyOutputSink> = Arc::new(NoopOutputSink);
    let event_sink: Arc<dyn PtyEventSink> = Arc::new(NoopSink);
    let mut state = OutputLoopState {
        pty_id: "pty-cmd",
        parser: crate::services::ansi::TerminalStreamParser::default(),
        stream_state: &stream_state,
        triggers: &[],
        output_sink: &output_sink,
        event_sink: &event_sink,
        last_state: PaneStatus::Running,
        last_cwd: None,
        last_trigger_at: None,
        seen_structured_protocol: false,
        port_checks: PortChecks::default(),
    };

    let _ = process_batch(
        &mut state,
        b"prompt% echo one\n\x1b]133;C;cmdline_url=echo%20one\x07line-1\nno-eol\x1b]133;D;0\x07\nprompt% "
            .to_vec(),
    );
    let first = stream_state
        .read_last_command(50)
        .ok_or("missing completed command block")?;
    assert_eq!(first.0.cmdline.as_deref(), Some("echo one"));
    assert_eq!(first.0.exit_code, Some(0));
    assert!(!first.0.running);
    assert_eq!(first.1, vec!["line-1".to_string(), "no-eol".to_string()]);
    let last = stream_state.read_last_command(1).ok_or("missing tail")?;
    assert_eq!(last.1, vec!["no-eol"]);
    assert!(last.3);
    let metadata = stream_state
        .read_last_command(0)
        .ok_or("missing metadata")?;
    assert!(metadata.1.is_empty() && metadata.3);
    assert_eq!(metadata.2, first.2);

    let _ = process_batch(
        &mut state,
        b"cargo build\n\x1b]133;C;cmdline_url=cargo%20build\x07compiling\nwarning: x".to_vec(),
    );
    let live = stream_state
        .read_last_command(50)
        .ok_or("missing running command block")?;
    assert!(live.0.running);
    assert_eq!(live.0.cmdline.as_deref(), Some("cargo build"));
    assert_eq!(
        live.1,
        vec!["compiling".to_string(), "warning: x".to_string()]
    );

    let recent = stream_state.recent_commands(5);
    assert_eq!(recent.len(), 2);
    assert_eq!(recent[0].cmdline.as_deref(), Some("echo one"));
    assert_eq!(recent[1].cmdline.as_deref(), Some("cargo build"));

    // Explicit commandId correlation: human command interleaved before queued cmd-custom must not steal it
    stream_state.enqueue_command_id("cmd-target".to_string(), Some("echo target".to_string()));
    assert!(stream_state.has_pending_command_id("cmd-target"));
    let _ = process_batch(
        &mut state,
        b"echo noise\n\x1b]133;C;cmdline_url=echo%20noise\x07noise\x1b]133;D;0\x07\n".to_vec(),
    );
    assert!(stream_state.has_pending_command_id("cmd-target"));
    let _ = process_batch(
        &mut state,
        b"echo target\n\x1b]133;C;cmdline_url=echo%20target\x07hit-line\x1b]133;D;7\x07\n".to_vec(),
    );
    assert!(!stream_state.has_pending_command_id("cmd-target"));
    let by_id = stream_state
        .read_command_by_id("cmd-target", 50)
        .ok_or("missing correlated command block")?;
    assert_eq!(by_id.0.command_id.as_deref(), Some("cmd-target"));
    assert_eq!(by_id.0.exit_code, Some(7));
    assert_eq!(by_id.1, vec!["hit-line".to_string()]);
    Ok(())
}

#[test]
fn command_id_matches_crlf_compound_bash_and_truncated_lines_atomically() {
    use crate::services::ansi_line::TerminalLineOp;
    use crate::services::pty_command_blocks::CommandBlockLookup;

    let stream_state = PtyStreamState::with_size(24, 80);

    stream_state.enqueue_command_id(
        "cmd-compound".to_string(),
        Some("  cd /tmp &&\r\n echo compound ".to_string()),
    );
    assert!(matches!(
        stream_state.lookup_command_by_id("cmd-compound", 20),
        CommandBlockLookup::Pending
    ));
    stream_state.apply_terminal_ops(&[
        TerminalLineOp::CommandStart {
            cmdline: Some("cd /tmp".to_string()),
        },
        TerminalLineOp::CommandEnd { exit_code: Some(0) },
    ]);
    assert!(matches!(
        stream_state.lookup_command_by_id("cmd-compound", 20),
        CommandBlockLookup::Found { ref command, .. } if command.command_id.as_deref() == Some("cmd-compound")
    ));

    let long_cmd = format!("echo {}", "a".repeat(600));
    let trunc = long_cmd[..512].to_string();
    stream_state.enqueue_command_id("cmd-long".to_string(), Some(long_cmd));
    stream_state.apply_terminal_ops(&[
        TerminalLineOp::CommandStart {
            cmdline: Some(trunc),
        },
        TerminalLineOp::CommandEnd { exit_code: Some(0) },
    ]);
    assert!(matches!(
        stream_state.lookup_command_by_id("cmd-long", 20),
        CommandBlockLookup::Found { ref command, .. } if command.command_id.as_deref() == Some("cmd-long")
    ));
    assert!(matches!(
        stream_state.lookup_command_by_id("cmd-missing", 20),
        CommandBlockLookup::NotFound
    ));
}

#[test]
fn tail_since_returns_current_text_when_switching_between_screen_and_ring() {
    let stream = PtyStreamState::new();
    stream.feed_raw_bytes(b"\x1b[Aprogress");
    let (lines, frame, _, _) = stream.tail_since(2, None);
    assert_eq!(lines, ["progress"]);
    let logs = "done\r\n".repeat(100) + "last\r\n";
    stream.append_clean_text(&logs);
    stream.feed_raw_bytes(logs.as_bytes());
    assert!(!stream.is_tui_active());
    let (tail, cursor, more, _) = stream.tail_since(2, Some(frame));
    assert_eq!(tail, ["done", "last"]);
    assert_eq!(cursor, 101);
    assert!(!more);
    assert_eq!(stream.tail_since(2, Some(cursor)).0, Vec::<String>::new());
    stream.feed_raw_bytes(b"\x1b[?1049h\x1b[1;1Hfresh");
    assert_eq!(stream.tail_since(2, Some(cursor)).0, ["fresh"]);
}

#[test]
fn build_shell_argv_handles_minimal_posix_shells_and_preserves_aiter_env() {
    assert_eq!(build_shell_argv("/bin/dash", None, &[]), vec!["-i"]);
    assert_eq!(build_shell_argv("/bin/sh", None, &[]), vec!["-i"]);
    assert_eq!(
        build_shell_argv("/usr/bin/nu", None, &[]),
        Vec::<String>::new()
    );

    let dash_cmd = build_shell_argv("/bin/dash", Some("claude"), &["--resume".into()]);
    assert_eq!(&dash_cmd[..2], &["-i", "-c"]);
    assert!(dash_cmd[2].contains("AITER_EXTRA_PATH_DIR"));
    assert!(dash_cmd[2].contains("AITER_OMNI_BIN_DIR"));
    assert!(dash_cmd[2].contains("AITER_COLORFGBG"));
    assert!(dash_cmd[2].ends_with("exec \"$0\" -i"));
}
