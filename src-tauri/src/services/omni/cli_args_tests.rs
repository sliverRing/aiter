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
        "pane", "read", "p-1", "--tail", "80", "--since", "12", "--grep", "ERR",
    ]))?;
    assert_eq!(read.action, "omni_pane_read");
    assert_eq!(read.params["paneId"], "p-1");
    assert_eq!(read.params["tailLines"], 80);
    assert_eq!(read.params["sinceCursor"], 12);
    assert_eq!(read.params["grep"], "ERR");

    let send = parse_omni_cli_args(&argv(&[
        "pane",
        "send",
        "p-2",
        "cargo",
        "test",
        "--no-submit",
    ]))?;
    assert_eq!(send.params["text"], "cargo test");
    assert_eq!(send.params["submit"], false);

    let sig = parse_omni_cli_args(&argv(&["pane", "send", "p-2", "--signal", "SIGINT"]))?;
    assert_eq!(sig.params["signal"], "SIGINT");

    let wait = parse_omni_cli_args(&argv(&[
        "pane",
        "wait",
        "p-2",
        "--until",
        "pattern",
        "--pattern",
        "ready",
        "--timeout",
        "45",
    ]))?;
    assert_eq!(wait.params["until"], "pattern");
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
    ]))?;
    assert_eq!(spawn.action, "omni_pane_spawn");
    assert_eq!(spawn.params["worktreeBranch"], "feat/x");
    assert_eq!(spawn.params["role"], "reviewer");

    let close = parse_omni_cli_args(&argv(&["pane", "close", "p-9"]))?;
    assert_eq!(close.action, "omni_pane_close");
    assert_eq!(close.params["paneId"], "p-9");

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
        "choice",
        "--option",
        "yes:Ship",
        "--option",
        "no:Abort",
        "--timeout",
        "120",
    ]))?;
    assert_eq!(ui_ask.action, "omni_ui_ask");
    assert_eq!(ui_ask.params["title"], "Proceed?");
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
        "ui", "notify", "Ready", "--level", "success", "--os",
    ]))?;
    assert_eq!(ui_notify.action, "omni_ui_notify");
    assert_eq!(ui_notify.params["osNotify"], true);

    Ok(())
}
