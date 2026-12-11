use super::cli_args::{is_omni_cli_subcommand, parse_omni_cli_args};

fn argv(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| (*s).to_string()).collect()
}

#[test]
fn parses_symmetric_omni_ctl_subcommands() -> Result<(), String> {
    assert!(is_omni_cli_subcommand("whoami"));
    assert!(is_omni_cli_subcommand("glass"));
    assert!(!is_omni_cli_subcommand("peek"));

    let who = parse_omni_cli_args(&argv(&["whoami", "--json"]))?;
    assert_eq!(who.action, "omni_whoami");

    let snap = parse_omni_cli_args(&argv(&["snapshot", "--window", "main", "--focused-only"]))?;
    assert_eq!(snap.action, "omni_workspace_snapshot");
    assert_eq!(snap.params["windowLabel"], "main");
    assert_eq!(snap.params["includeAllWindows"], false);

    let read = parse_omni_cli_args(&argv(&[
        "pane",
        "read",
        "p-1",
        "--tail",
        "80",
        "--since",
        "12",
        "--grep",
        "ERR",
        "--command-id",
        "cmd-42",
    ]))?;
    assert_eq!(read.action, "omni_pane_read");
    assert_eq!(read.params["paneId"], "p-1");
    assert_eq!(read.params["tailLines"], 80);
    assert_eq!(read.params["sinceCursor"], 12);
    assert_eq!(read.params["grep"], "ERR");
    assert_eq!(read.params["commandId"], "cmd-42");

    let send = parse_omni_cli_args(&argv(&[
        "pane",
        "send",
        "p-2",
        "cargo",
        "test",
        "--no-submit",
        "--until",
        "pattern",
        "--pattern",
        "test result",
        "--timeout",
        "20",
    ]))?;
    assert_eq!(send.params["text"], "cargo test");
    assert_eq!(send.params["submit"], false);
    assert_eq!(send.params["waitUntil"], "pattern");
    assert_eq!(send.params["pattern"], "test result");
    assert_eq!(send.params["timeoutSec"], 20);

    let sig = parse_omni_cli_args(&argv(&["pane", "send", "p-2", "--signal", "SIGINT"]))?;
    assert_eq!(sig.params["signal"], "SIGINT");

    let wait = parse_omni_cli_args(&argv(&[
        "pane",
        "wait",
        "p-2",
        "--until",
        "command",
        "--command-id",
        "cmd-77",
        "--timeout",
        "45",
    ]))?;
    assert_eq!(wait.params["until"], "command");
    assert_eq!(wait.params["commandId"], "cmd-77");
    assert_eq!(wait.params["timeoutSec"], 45);

    let spawn = parse_omni_cli_args(&argv(&[
        "pane",
        "spawn",
        "--preset",
        "codex",
        "--worktree",
        "feat/x",
        "--role",
        "reviewer",
        "--command",
        "echo hi",
        "--until",
        "pattern",
        "--pattern",
        "hi",
        "--timeout",
        "15",
        "--no-wait-ready",
    ]))?;
    assert_eq!(spawn.action, "omni_pane_spawn");
    assert_eq!(spawn.params["worktreeBranch"], "feat/x");
    assert_eq!(spawn.params["role"], "reviewer");
    assert_eq!(spawn.params["command"], "echo hi");
    assert_eq!(spawn.params["waitUntil"], "pattern");
    assert_eq!(spawn.params["pattern"], "hi");
    assert_eq!(spawn.params["timeoutSec"], 15);
    assert_eq!(spawn.params["waitReady"], false);

    let close = parse_omni_cli_args(&argv(&["pane", "close", "p-9", "--remove-worktree"]))?;
    assert_eq!(close.action, "omni_pane_close");
    assert_eq!(close.params["paneId"], "p-9");
    assert_eq!(close.params["removeWorktree"], true);

    Ok(())
}

#[test]
fn parses_glass_and_tab_ctl_subcommands() -> Result<(), String> {
    let tab_zoom = parse_omni_cli_args(&argv(&["tab", "zoom", "p-2"]))?;
    assert_eq!(tab_zoom.action, "omni_tab_control");
    assert_eq!(tab_zoom.params["action"], "zoom");
    assert_eq!(tab_zoom.params["paneId"], "p-2");

    let glass_open = parse_omni_cli_args(&argv(&[
        "glass",
        "open",
        "src/lib.rs:42",
        "--end-line",
        "60",
    ]))?;
    assert_eq!(glass_open.action, "omni_glass_control");
    assert_eq!(glass_open.params["path"], "src/lib.rs");
    assert_eq!(glass_open.params["startLine"], 42);
    assert_eq!(glass_open.params["endLine"], 60);

    let tab_rename =
        parse_omni_cli_args(&argv(&["tab", "rename", "--tab", "t-1", "Backend", "Dev"]))?;
    assert_eq!(tab_rename.params["tabId"], "t-1");
    assert_eq!(tab_rename.params["title"], "Backend Dev");

    Ok(())
}

#[test]
fn parses_omni_ui_ctl_subcommands() -> Result<(), String> {
    assert!(is_omni_cli_subcommand("ui"));
    let ui_ask = parse_omni_cli_args(&argv(&[
        "ui",
        "ask",
        "Proceed?",
        "--kind",
        "multi",
        "--option",
        "yes:Ship",
        "--option",
        "no:Abort",
        "--context-file",
        "src/App.tsx",
        "--timeout",
        "120",
    ]))?;
    assert_eq!(ui_ask.action, "omni_ui_ask");
    assert_eq!(ui_ask.params["title"], "Proceed?");
    assert_eq!(ui_ask.params["kind"], "multi");
    assert_eq!(ui_ask.params["contextFile"], "src/App.tsx");
    assert_eq!(ui_ask.params["options"][0]["id"], "yes");
    assert_eq!(ui_ask.params["options"][0]["label"], "Ship");

    let ui_rev = parse_omni_cli_args(&argv(&[
        "ui",
        "review",
        "src/lib.rs",
        "--base",
        "HEAD",
        "--summary",
        "Check diff",
    ]))?;
    assert_eq!(ui_rev.action, "omni_ui_review");
    assert_eq!(ui_rev.params["path"], "src/lib.rs");
    assert_eq!(ui_rev.params["diffMode"], true);

    let ui_notify = parse_omni_cli_args(&argv(&[
        "ui", "notify", "Ready", "--level", "progress", "--step", "2/4", "--os",
    ]))?;
    assert_eq!(ui_notify.action, "omni_ui_notify");
    assert_eq!(ui_notify.params["osNotify"], true);
    assert_eq!(ui_notify.params["stepCurrent"], 2);
    assert_eq!(ui_notify.params["stepTotal"], 4);

    Ok(())
}

#[test]
fn parses_omni_bus_ctl_subcommands() -> Result<(), String> {
    assert!(is_omni_cli_subcommand("agent"));
    assert!(is_omni_cli_subcommand("board"));
    assert!(is_omni_cli_subcommand("lease"));

    let reg = parse_omni_cli_args(&argv(&[
        "agent",
        "register",
        "backend",
        "--cap",
        "rust",
        "--cap",
        "tests",
        "--summary",
        "API work",
    ]))?;
    assert_eq!(reg.action, "omni_agent_register");
    assert_eq!(reg.params["role"], "backend");
    assert_eq!(reg.params["capabilities"][1], "tests");

    let send = parse_omni_cli_args(&argv(&[
        "agent",
        "send",
        "reviewer",
        "Please",
        "check",
        "--kind",
        "review_req",
        "--path",
        "src/lib.rs",
        "--wake",
        "--wait-reply",
        "30",
    ]))?;
    assert_eq!(send.action, "omni_agent_send");
    assert_eq!(send.params["body"], "Please check");
    assert_eq!(send.params["wakeIfIdle"], true);
    assert_eq!(send.params["waitForReplySec"], 30);

    let inbox = parse_omni_cli_args(&argv(&[
        "agent", "inbox", "--all", "--ack", "m-1", "--wait", "10",
    ]))?;
    assert_eq!(inbox.action, "omni_agent_inbox");
    assert_eq!(inbox.params["unreadOnly"], false);
    assert_eq!(inbox.params["ackIds"][0], "m-1");

    let board = parse_omni_cli_args(&argv(&[
        "board",
        "update",
        "task-1",
        "--status",
        "done",
        "--summary",
        "Green",
        "--file",
        "src/a.rs",
        "--version",
        "2",
    ]))?;
    assert_eq!(board.action, "omni_board_task");
    assert_eq!(board.params["taskId"], "task-1");
    assert_eq!(board.params["expectedVersion"], 2);

    let lease = parse_omni_cli_args(&argv(&[
        "lease",
        "acquire",
        "src/features/omni/**",
        "--ttl",
        "180",
    ]))?;
    assert_eq!(lease.action, "omni_file_lease");
    assert_eq!(lease.params["globs"][0], "src/features/omni/**");
    assert_eq!(lease.params["ttlSec"], 180);
    Ok(())
}

#[test]
fn cli_args_round2_flags_and_double_dash() -> Result<(), String> {
    let send = parse_omni_cli_args(&argv(&["pane", "send", "p1", "--", "-la", "--help"]))?;
    assert_eq!(send.action, "omni_pane_send");
    assert_eq!(send.params["paneId"], "p1");
    assert_eq!(send.params["text"], "-la --help");

    let wait = parse_omni_cli_args(&argv(&["pane", "wait", "p1", "--since", "42"]))?;
    assert_eq!(wait.action, "omni_pane_wait");
    assert_eq!(wait.params["paneId"], "p1");
    assert_eq!(wait.params["sinceCursor"], 42);

    let glass = parse_omni_cli_args(&argv(&[
        "glass", "diff", "src/a.rs", "--base", "HEAD~1", "--window", "main",
    ]))?;
    assert_eq!(glass.action, "omni_glass_control");
    assert_eq!(glass.params["action"], "diff");
    assert_eq!(glass.params["path"], "src/a.rs");
    assert_eq!(glass.params["baseRef"], "HEAD~1");
    assert_eq!(glass.params["windowLabel"], "main");

    let snap_default = parse_omni_cli_args(&argv(&["snapshot"]))?;
    assert_eq!(snap_default.params["includeAllWindows"], false);
    let snap_all = parse_omni_cli_args(&argv(&["snapshot", "--all-windows"]))?;
    assert_eq!(snap_all.params["includeAllWindows"], true);

    let read_cmd = parse_omni_cli_args(&argv(&[
        "pane",
        "read",
        "p-1",
        "--context",
        "3",
        "--last-command",
        "--recent-commands",
        "4",
    ]))?;
    assert_eq!(read_cmd.params["contextLines"], 3);
    assert_eq!(read_cmd.params["lastCommand"], true);
    assert_eq!(read_cmd.params["recentCommands"], 4);

    let presets = parse_omni_cli_args(&argv(&["presets", "--installed-only"]))?;
    assert_eq!(presets.action, "omni_list_presets");
    assert_eq!(presets.params["installedOnly"], true);

    let shared = parse_omni_cli_args(&argv(&[
        "shared",
        "set",
        "api_url",
        "http://127.0.0.1:4000",
        "--ttl",
        "300",
    ]))?;
    assert_eq!(shared.action, "omni_shared_context");
    assert_eq!(shared.params["action"], "set");
    assert_eq!(shared.params["key"], "api_url");
    assert_eq!(shared.params["value"], "http://127.0.0.1:4000");
    assert_eq!(shared.params["ttlSec"], 300);

    let hydrate = parse_omni_cli_args(&argv(&["pane", "hydrate", "p-2", "--no-wait"]))?;
    assert_eq!(hydrate.action, "omni_pane_hydrate");
    assert_eq!(hydrate.params["paneId"], "p-2");
    assert_eq!(hydrate.params["waitReady"], false);

    let wt_merge = parse_omni_cli_args(&argv(&[
        "worktree",
        "merge",
        "feat/api",
        "--remove-worktree",
    ]))?;
    assert_eq!(wt_merge.action, "omni_worktree_manage");
    assert_eq!(wt_merge.params["action"], "merge");
    assert_eq!(wt_merge.params["branch"], "feat/api");
    assert_eq!(wt_merge.params["removeWorktree"], true);

    let lsp_refs = parse_omni_cli_args(&argv(&[
        "lsp",
        "references",
        "src/lib.rs",
        "--line",
        "42",
        "--col",
        "7",
        "--no-start",
    ]))?;
    assert_eq!(lsp_refs.action, "omni_lsp_inspect");
    assert_eq!(lsp_refs.params["action"], "references");
    assert_eq!(lsp_refs.params["path"], "src/lib.rs");
    assert_eq!(lsp_refs.params["line"], 42);
    assert_eq!(lsp_refs.params["column"], 7);
    assert_eq!(lsp_refs.params["startIfStopped"], false);

    let wt_review = parse_omni_cli_args(&argv(&["ui", "review", "--worktree", "feat/ui"]))?;
    assert_eq!(wt_review.action, "omni_ui_review");
    assert_eq!(wt_review.params["worktreeBranch"], "feat/ui");
    assert_eq!(wt_review.params["diffMode"], true);
    Ok(())
}
