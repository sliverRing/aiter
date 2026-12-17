use super::{
    compile_triggers, parse_osc7_cwd_for_host, scan_terminal_signals,
    scan_terminal_signals_with_triggers, strip_ansi, AgentAttentionKind, AgentStatusState,
    ProgressState, PtyProgress, TerminalStreamParser,
};

#[test]
fn strips_csi_and_osc_sequences() {
    let raw = "\x1b[32mhello\x1b[0m \x1b]0;window title\x07world\r\n";
    assert_eq!(strip_ansi(raw), "hello world\n");
}

#[test]
fn parses_osc_notice_without_triggering_standalone_bell() {
    let raw = b"\x1b]9;Build finished\x07Server at http://localhost:5173/\n";
    let res = scan_terminal_signals(raw);
    assert!(!res.bell);
    assert_eq!(res.notice.as_deref(), Some("Build finished"));
    assert_eq!(res.detected_ports, vec![5173]);
}

#[test]
fn parses_aiter_cli_exit_osc_for_resume_recovery() {
    let res = scan_terminal_signals(b"\x1b]1337;AiterCliExit=1\x07");
    assert_eq!(res.notice.as_deref(), Some("AITER_CLI_EXIT:1"));
    assert!(!res.bell);
    let ok = scan_terminal_signals(b"\x1b]1337;AiterCliExit=0\x07");
    assert_eq!(ok.notice.as_deref(), Some("AITER_CLI_EXIT:0"));
}

#[test]
fn detects_standalone_bell_and_osc777() {
    let raw = b"\x07\x1b]777;notify;Aiter;Task ready\x1b\\Listening on 127.0.0.1:3000";
    let res = scan_terminal_signals(raw);
    assert!(res.bell);
    assert_eq!(res.notice.as_deref(), Some("Aiter — Task ready"));
    assert_eq!(res.detected_ports, vec![3000]);
}

#[test]
fn validates_osc7_hostname_and_matches_lite_triggers() {
    assert_eq!(
        parse_osc7_cwd_for_host(
            "7;file://MacBook.local/Volumes/%E6%A2%B5%E6%83%B3/aiter/",
            Some("MacBook.local")
        ),
        Some("/Volumes/梵想/aiter".to_string())
    );
    assert_eq!(
        parse_osc7_cwd_for_host("7;file://macbook/repo/", Some("MacBook.local")),
        Some("/repo".to_string())
    );
    assert_eq!(
        parse_osc7_cwd_for_host("7;file://remote-prod-host/var/www", Some("MacBook.local")),
        None
    );
    assert_eq!(
        parse_osc7_cwd_for_host("7;file:///", Some("MacBook.local")),
        Some("/".to_string())
    );

    let triggers = compile_triggers(&[
        "Waiting for approval".to_string(),
        "/^error:\\s+fatal/i".to_string(),
        "/([invalid/".to_string(),
        String::new(),
    ]);
    assert_eq!(triggers.len(), 2);

    let res = scan_terminal_signals_with_triggers(
        b"\x1b]7;file://localhost/repo/sub\x07\x1b[31mERROR: fatal build issue\x1b[0m\n",
        &triggers,
    );
    assert_eq!(res.cwd.as_deref(), Some("/repo/sub"));
    assert_eq!(
        res.trigger_notice.as_deref(),
        Some("ERROR: fatal build issue")
    );
}

#[test]
fn streams_split_osc_utf8_and_st_across_chunks_without_false_bell() {
    let triggers = compile_triggers(&["^Ready on".to_string()]);
    let mut parser = TerminalStreamParser::new(Some("devbox.local".to_string()));

    // Chunk 1 ends mid-OSC and mid-UTF8 CJK sequence (\xE6\xA2\xB5 = 梵)
    let part1 = b"\x1b]9;Build\x1b";
    let out1 = parser.feed(part1, &triggers);
    assert!(!out1.signals.bell);
    assert_eq!(out1.signals.notice, None);

    // Chunk 2 closes with ST (`\`), starts OSC 7 with partial UTF-8 bytes
    let part2 = b"\\\x1b]7;file://devbox.local/tmp/\xE6\xA2";
    let out2 = parser.feed(part2, &triggers);
    assert_eq!(out2.signals.notice.as_deref(), Some("Build"));
    assert!(!out2.signals.bell);
    assert_eq!(out2.signals.cwd, None);

    // Chunk 3 completes UTF-8 and OSC 7 with `\x07` (must not emit bell)
    let part3 = b"\xB5\x07Ready\r\x1b[32mhttp://localhost:4321";
    let out3 = parser.feed(part3, &triggers);
    assert_eq!(out3.signals.cwd.as_deref(), Some("/tmp/梵"));
    assert!(!out3.signals.bell);
    assert_eq!(out3.signals.detected_ports, vec![4321]);

    let out4 = parser.feed(b"/\n", &triggers);
    assert_eq!(out4.stripped, "/\n");
    assert!(out4.signals.cwd.is_none());
}

#[test]
fn parses_osc9_progress_without_false_notice_and_parses_7501_21337() {
    let p_norm = scan_terminal_signals(b"\x1b]9;4;1;42\x07");
    assert!(!p_norm.bell);
    assert_eq!(p_norm.notice, None);
    assert_eq!(
        p_norm.progress,
        Some(PtyProgress {
            state: ProgressState::Normal,
            percent: Some(42),
        })
    );

    let p_ind = scan_terminal_signals(b"\x1b]9;4;3\x1b\\");
    assert_eq!(p_ind.notice, None);
    assert_eq!(
        p_ind.progress,
        Some(PtyProgress {
            state: ProgressState::Indeterminate,
            percent: None,
        })
    );

    let p_clr = scan_terminal_signals(b"\x1b]9;4;0;150\x07");
    assert_eq!(
        p_clr.progress,
        Some(PtyProgress {
            state: ProgressState::Clear,
            percent: Some(100),
        })
    );

    let q = scan_terminal_signals(b"\x1b]7501;?\x1b\\");
    assert_eq!(q.agent_state, None);

    let blocked =
        scan_terminal_signals(b"\x1b]7501;state=blocked:kind=permission:detail=Run bash\x1b\\");
    assert_eq!(blocked.agent_state, Some(AgentStatusState::Blocked));
    assert_eq!(blocked.attention_kind, Some(AgentAttentionKind::Permission));
    assert_eq!(blocked.status_detail.as_deref(), Some("Run bash"));

    let iterm =
        scan_terminal_signals(b"\x1b]21337;status=working;indicator=busy;msg=Compiling\x07");
    assert_eq!(iterm.agent_state, Some(AgentStatusState::Working));
    assert_eq!(iterm.status_detail.as_deref(), Some("Compiling"));

    let win_cwd = scan_terminal_signals(b"\x1b]9;9;\"C:\\Users\\dev\\repo\"\x07");
    assert_eq!(win_cwd.notice, None);
    assert_eq!(win_cwd.cwd.as_deref(), Some("C:/Users/dev/repo"));
    assert!(!win_cwd.bell);
    assert_eq!(
        parse_osc7_cwd_for_host("7;file://WINHOST/c:/work/app/", Some("WINHOST")).as_deref(),
        Some("C:/work/app")
    );
    assert_eq!(
        parse_osc7_cwd_for_host("7;file:///D:/", None).as_deref(),
        Some("D:/")
    );
    assert_eq!(
        super::normalize_msys_drive_path("/d/work/repo/").as_deref(),
        Some("D:/work/repo")
    );
    assert_eq!(
        super::normalize_msys_drive_path("/c").as_deref(),
        Some("C:/")
    );
    assert_eq!(super::normalize_msys_drive_path("/tmp/work"), None);

    let notify = scan_terminal_signals(b"\x1b]9;Build ready\x07");
    assert_eq!(notify.notice.as_deref(), Some("Build ready"));
}

#[test]
fn parser_ignores_esc_charset_and_private_csi_erase_and_handles_cjk_width() {
    let render_line = |bytes: &[u8]| -> String {
        let mut parser = TerminalStreamParser::new(None);
        let chunk = parser.feed(bytes, &[]);
        crate::services::ansi_line::render_ops_to_string(&chunk.ops, 4_096)
    };

    assert_eq!(render_line(b"\x1b(Bhello\x1b)0\x1b#8"), "hello");
    assert_eq!(render_line(b"abc\x1b[?2K"), "abc");
    assert_eq!(render_line(b"abcd\x1b[2D\x1b[1KX"), "  Xd");
    assert_eq!(render_line(b"abcd\x1b[2D\x1b[2KX"), "  X");
    assert_eq!(render_line("中文\x1b[2D字".as_bytes()), "中字");
}

#[test]
fn parses_osc133_command_exit_codes() {
    let ok = scan_terminal_signals(b"\x1b]133;D;0\x07");
    assert_eq!(ok.last_command_exit_code, Some(0));

    let failed = scan_terminal_signals(b"\x1b]133;D;127;aid=foo\x1b\\");
    assert_eq!(failed.last_command_exit_code, Some(127));

    let bare = scan_terminal_signals(b"\x1b]133;D\x07");
    assert_eq!(bare.last_command_exit_code, None);
}

#[test]
fn strip_ansi_resolves_zsh_syntax_highlight_bs_and_csi_redraws() {
    let raw = "p\x08\x1b[32mprintf 'OMNI-PANE-OK-2026'\x1b[0m\x1b[27D\x1b[0mprintf 'OMNI-PANE-OK-2026'\x1b[K\r\nOMNI-PANE-OK-2026\r\n";
    assert_eq!(
        strip_ansi(raw),
        "printf 'OMNI-PANE-OK-2026'\nOMNI-PANE-OK-2026\n"
    );

    let cr_erase = "prompt> wrong cmd\rprompt> ok\x1b[K\n";
    assert_eq!(strip_ansi(cr_erase), "prompt> ok\n");
}

#[test]
fn strip_ansi_clamps_huge_cursor_columns_without_oom() {
    let cleaned = strip_ansi("\x1b[999999999G!");
    assert!(cleaned.len() <= 4_100);
    assert!(cleaned.trim_end_matches('\n').ends_with('!'));
}

#[test]
fn parses_osc133_command_start_and_end_inline_ops() {
    let mut parser = TerminalStreamParser::default();
    let parsed = parser.feed(
        b"\x1b]133;C;cmdline_url=cargo%20test%20--all%20%E4%B8%AD%E6%96%87\x07out\n\x1b]133;D;42\x07",
        &[],
    );
    assert_eq!(parsed.signals.last_command_exit_code, Some(42));
    assert!(parsed.ops.iter().any(|op| {
        matches!(
            op,
            crate::services::ansi_line::TerminalLineOp::CommandStart { cmdline: Some(cmd) } if cmd == "cargo test --all 中文"
        )
    }));
    assert!(parsed.ops.iter().any(|op| matches!(
        op,
        crate::services::ansi_line::TerminalLineOp::CommandEnd {
            exit_code: Some(42)
        }
    )));
}
