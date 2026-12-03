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
    };
    let mut waiting_emitted = false;
    let out = next_output_chunk(
        &rx,
        &mut state,
        false,
        &mut waiting_emitted,
        Instant::now(),
        Instant::now(),
    );
    assert_eq!(out, Some(Vec::new()));
    assert!(waiting_emitted);
}
