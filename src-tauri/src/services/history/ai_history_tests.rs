use std::fmt::Write as _;
use std::fs;

use uuid::Uuid;

use crate::contracts::{HistoryScope, SessionCliKind};

use super::*;

#[test]
fn scans_claude_and_codex_filters_scopes_and_preserves_pinned_archives() {
    let base = std::env::temp_dir().join(format!("aiter-ai-hist-{}", Uuid::new_v4()));
    let home = base.join("home");
    let data = base.join("data");

    let claude_dir = home.join(".claude/projects/-repo-app");
    let codex_dir = home.join(".codex/sessions/2026/11/25");
    assert!(fs::create_dir_all(&claude_dir).is_ok());
    assert!(fs::create_dir_all(&codex_dir).is_ok());

    let claude_file = claude_dir.join("sess-claude-1.jsonl");
    let claude_content = concat!(
        "{\"type\":\"user\",\"sessionId\":\"sess-claude-1\",\"cwd\":\"/repo/app\",\"gitBranch\":\"main\",\"timestamp\":\"2026-11-25T08:00:00Z\",\"message\":{\"role\":\"user\",\"content\":\"Refactor split tree layout\"}}\n",
        "{\"type\":\"assistant\",\"sessionId\":\"sess-claude-1\",\"cwd\":\"/repo/app\",\"timestamp\":\"2026-11-25T08:01:00Z\",\"message\":{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"Updated splitTree.ts safely.\"}]}}\n"
    );
    assert!(fs::write(&claude_file, claude_content).is_ok());

    let codex_file = codex_dir.join("rollout-2026-sess-codex-1.jsonl");
    let codex_content = concat!(
        "{\"timestamp\":\"2026-11-25T08:05:00Z\",\"type\":\"session_meta\",\"payload\":{\"id\":\"sess-codex-1\",\"cwd\":\"/repo/app-wt2\",\"git\":{\"branch\":\"feat/db\"}}}\n",
        "{\"timestamp\":\"2026-11-25T08:06:00Z\",\"type\":\"response_item\",\"payload\":{\"role\":\"user\",\"content\":[{\"type\":\"input_text\",\"text\":\"Audit SQLite FTS5 schema\"}]}}\n",
        "{\"timestamp\":\"2026-11-25T08:07:00Z\",\"type\":\"response_item\",\"payload\":{\"role\":\"assistant\",\"content\":[{\"type\":\"output_text\",\"text\":\"FTS5 virtual tables verified.\"}]}}\n"
    );
    assert!(fs::write(&codex_file, codex_content).is_ok());

    let svc_res = HistoryService::new(data.clone());
    assert!(svc_res.is_ok());
    let Ok(svc) = svc_res else {
        return;
    };

    let proj_only = svc
        .scan_and_list_ai_sessions(&AiSessionQuery {
            home_dir: &home,
            scope: HistoryScope::Project,
            project_root: Some("/repo/app"),
            path_env: None,
            cli_filter: None,
            query: "",
            limit: 20,
        })
        .unwrap_or_default();
    assert_eq!(proj_only.len(), 1);
    assert_eq!(proj_only[0].cli_type, SessionCliKind::Claude);
    assert_eq!(proj_only[0].session_id, "sess-claude-1");

    let global = svc
        .scan_and_list_ai_sessions(&AiSessionQuery {
            home_dir: &home,
            scope: HistoryScope::Global,
            project_root: None,
            path_env: None,
            cli_filter: None,
            query: "FTS5",
            limit: 20,
        })
        .unwrap_or_default();
    assert_eq!(global.len(), 1);
    assert_eq!(global[0].cli_type, SessionCliKind::Codex);

    let all_global = svc
        .scan_and_list_ai_sessions(&AiSessionQuery {
            home_dir: &home,
            scope: HistoryScope::Global,
            project_root: None,
            path_env: None,
            cli_filter: None,
            query: "",
            limit: 20,
        })
        .unwrap_or_default();
    assert_eq!(all_global.len(), 2);

    // Pin Claude session -> archives copy, survives original deletion
    let pinned = svc.toggle_pin_ai_session("claude:sess-claude-1");
    assert!(pinned.as_ref().is_ok_and(|s| s.pinned && s.archived));
    assert!(fs::remove_file(&claude_file).is_ok());

    let detail = svc.read_ai_session_detail("claude:sess-claude-1");
    assert!(detail
        .as_ref()
        .is_ok_and(|d| d.messages.len() == 2 && d.messages[0].content.contains("split tree")));

    let _ = fs::remove_dir_all(&base);
}

#[test]
fn omni_history_records_redacts_searches_and_dedups_commands_and_drafts() {
    let dir = std::env::temp_dir().join(format!("aiter-omni-hist-{}", Uuid::new_v4()));
    let svc_res = HistoryService::new(dir.clone());
    assert!(svc_res.is_ok());
    let Ok(svc) = svc_res else {
        return;
    };

    let c1 = svc.record_command(
        Some("/repo/a"),
        Some("/repo/a/src"),
        "cargo test --package aiter TOKEN=topsecret123",
        Some(101),
        Some(420),
    );
    let c2 = svc.record_command(
        Some("/repo/a"),
        Some("/repo/a"),
        "pnpm verify",
        Some(0),
        Some(800),
    );
    assert!(c1.is_ok() && c2.is_ok());

    let failed = svc
        .search_commands("cargo/test", Some("/repo/a"), true, 20)
        .unwrap_or_default();
    assert_eq!(failed.len(), 1);
    assert!(failed[0].command.contains("TOKEN=[REDACTED]"));
    assert!(!failed[0].command.contains("topsecret123"));

    let d1 = svc.record_draft(Some("/repo/a"), "Fix API_KEY=abcd1234 in auth.ts", "active");
    let d2 = svc.record_draft(
        Some("/repo/a"),
        "Fix API_KEY=abcd1234 in auth.ts",
        "broadcast",
    );
    assert!(d1.is_ok() && d2.is_ok());

    let drafts = svc
        .search_drafts("auth.ts", Some("/repo/a"), 20)
        .unwrap_or_default();
    assert_eq!(drafts.len(), 1);
    assert_eq!(drafts[0].target_mode, "broadcast");
    assert!(!drafts[0].prompt_text.contains("abcd1234"));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn resolves_native_titles_flags_injected_messages_and_returns_not_found_for_missing_transcript() {
    let base = std::env::temp_dir().join(format!("aiter-ai-titles-{}", Uuid::new_v4()));
    let home = base.join("home");
    let data = base.join("data");

    let claude_dir = home.join(".claude/projects/-repo-demo");
    let codex_dir = home.join(".codex/sessions/2026/11/25");
    assert!(fs::create_dir_all(&claude_dir).is_ok());
    assert!(fs::create_dir_all(&codex_dir).is_ok());

    let codex_idx = home.join(".codex/session_index.jsonl");
    assert!(fs::write(
        &codex_idx,
        "{\"id\":\"sess-codex-title\",\"thread_name\":\"Native Codex Session Title\"}\n",
    )
    .is_ok());

    let codex_file = codex_dir.join("rollout-2026-sess-codex-title.jsonl");
    let codex_content = concat!(
        "{\"timestamp\":\"2026-11-25T09:00:00Z\",\"type\":\"session_meta\",\"payload\":{\"id\":\"sess-codex-title\",\"cwd\":\"/repo/demo\"}}\n",
        "{\"timestamp\":\"2026-11-25T09:00:01Z\",\"type\":\"response_item\",\"payload\":{\"role\":\"user\",\"content\":[{\"type\":\"input_text\",\"text\":\"# AGENTS.md instructions for /repo/demo\\n<INSTRUCTIONS>\\nFollow rules\\n</INSTRUCTIONS>\"}]}}\n",
        "{\"timestamp\":\"2026-11-25T09:00:02Z\",\"type\":\"response_item\",\"payload\":{\"role\":\"user\",\"content\":[{\"type\":\"input_text\",\"text\":\"<environment_context>\\n<cwd>/repo/demo</cwd>\\n</environment_context>\"}]}}\n",
        "{\"timestamp\":\"2026-11-25T09:00:03Z\",\"type\":\"response_item\",\"payload\":{\"role\":\"user\",\"content\":[{\"type\":\"input_text\",\"text\":\"Implement dark glass header\"}]}}\n",
        "{\"timestamp\":\"2026-11-25T09:00:04Z\",\"type\":\"response_item\",\"payload\":{\"role\":\"assistant\",\"content\":[{\"type\":\"output_text\",\"text\":\"Done implementing header.\"}]}}\n"
    );
    assert!(fs::write(&codex_file, codex_content).is_ok());

    let claude_file = claude_dir.join("sess-claude-title.jsonl");
    let claude_content = concat!(
        "{\"type\":\"summary\",\"sessionId\":\"sess-claude-title\",\"summary\":\"Summary fallback\"}\n",
        "{\"type\":\"ai-title\",\"sessionId\":\"sess-claude-title\",\"aiTitle\":\"AI auto title\"}\n",
        "{\"type\":\"custom-title\",\"sessionId\":\"sess-claude-title\",\"customTitle\":\"Custom User Title\"}\n",
        "{\"type\":\"user\",\"sessionId\":\"sess-claude-title\",\"cwd\":\"/repo/demo\",\"timestamp\":\"2026-11-25T09:10:00Z\",\"message\":{\"role\":\"user\",\"content\":\"Fix layout\"}}\n"
    );
    assert!(fs::write(&claude_file, claude_content).is_ok());

    let svc_res = HistoryService::new(data);
    assert!(svc_res.is_ok());
    let Ok(svc) = svc_res else {
        return;
    };
    let list_res = svc.scan_and_list_ai_sessions(&AiSessionQuery {
        home_dir: &home,
        scope: HistoryScope::Project,
        project_root: Some("/repo/demo"),
        path_env: None,
        cli_filter: None,
        query: "",
        limit: 20,
    });
    assert!(list_res.is_ok());
    let Ok(list) = list_res else {
        return;
    };
    assert_eq!(list.len(), 2);

    let codex_summary = list.iter().find(|s| s.session_id == "sess-codex-title");
    assert!(codex_summary.is_some());
    let Some(codex_summary) = codex_summary else {
        return;
    };
    assert_eq!(codex_summary.title, "Native Codex Session Title");
    assert_eq!(codex_summary.message_count, 2);

    let claude_summary = list.iter().find(|s| s.session_id == "sess-claude-title");
    assert!(claude_summary.is_some());
    let Some(claude_summary) = claude_summary else {
        return;
    };
    assert_eq!(claude_summary.title, "Custom User Title");

    let detail_res = svc.read_ai_session_detail(&codex_summary.id);
    assert!(detail_res.is_ok());
    let Ok(codex_detail) = detail_res else {
        return;
    };
    assert_eq!(codex_detail.messages.len(), 4);
    assert!(codex_detail.messages[0].is_injected);
    assert_eq!(
        codex_detail.messages[0].injected_label.as_deref(),
        Some("agents_md")
    );
    assert!(codex_detail.messages[1].is_injected);
    assert_eq!(
        codex_detail.messages[1].injected_label.as_deref(),
        Some("environment_context")
    );
    assert!(!codex_detail.messages[2].is_injected);

    assert!(fs::remove_file(&codex_file).is_ok());
    let missing_res = svc.read_ai_session_detail(&codex_summary.id);
    assert!(matches!(
        missing_res,
        Err(ref err) if err.code == crate::error::ErrorCode::FsError
    ));

    let _ = fs::remove_dir_all(&base);
}

#[test]
fn scans_antigravity_and_opencode_with_full_message_details() {
    let base = std::env::temp_dir().join(format!("aiter-ai-4cli-{}", Uuid::new_v4()));
    let home = base.join("home");
    let data = base.join("data");
    let repo = base.join("repo");
    let repo_str = repo.to_string_lossy().to_string();
    let repo_json = serde_json::json!(repo_str);
    assert!(fs::create_dir_all(&repo).is_ok());

    // 1. Antigravity transcript + history.jsonl workspace hint
    let agy_logs = home.join(".gemini/antigravity-cli/brain/conv-agy-1/.system_generated/logs");
    assert!(fs::create_dir_all(&agy_logs).is_ok());
    let agy_index = home.join(".gemini/antigravity-cli/history.jsonl");
    let index_line = format!(
        "{{\"conversationId\":\"conv-agy-1\",\"workspace\":{repo_json},\"title\":\"Antigravity Auth Audit\"}}\n"
    );
    assert!(fs::write(&agy_index, index_line).is_ok());
    let agy_transcript = concat!(
        "{\"step_index\":0,\"source\":\"USER_EXPLICIT\",\"type\":\"USER_INPUT\",\"status\":\"DONE\",\"created_at\":\"2026-11-26T10:00:00Z\",\"content\":\"<USER_REQUEST>\\nAudit auth flow\\n</USER_REQUEST>\"}\n",
        "{\"step_index\":1,\"source\":\"MODEL\",\"type\":\"PLANNER_RESPONSE\",\"status\":\"DONE\",\"created_at\":\"2026-11-26T10:01:00Z\",\"content\":\"Auth token rotation verified.\"}\n"
    );
    assert!(fs::write(agy_logs.join("transcript.jsonl"), agy_transcript).is_ok());

    // 2. OpenCode SQLite session + message + part tables
    let oc_dir = home.join(".local/share/opencode");
    assert!(fs::create_dir_all(&oc_dir).is_ok());
    let oc_db_path = oc_dir.join("opencode.db");
    let oc_conn = rusqlite::Connection::open(&oc_db_path);
    assert!(oc_conn.is_ok());
    if let Ok(c) = oc_conn {
        assert!(c
            .execute_batch(
                "CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_updated INTEGER);
                 CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
                 CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);"
            )
            .is_ok());
        let _ = c.execute(
            "INSERT INTO session (id, directory, title, time_updated) VALUES ('ses_oc_1', ?1, 'OpenCode DB Refactor', 1764154800000)",
            rusqlite::params![repo_str],
        );
        let _ = c.execute(
            "INSERT INTO message (id, session_id, time_created, data) VALUES ('msg_1', 'ses_oc_1', 1764154800000, '{\"role\":\"user\"}')",
            [],
        );
        let _ = c.execute(
            "INSERT INTO part (id, message_id, session_id, time_created, data) VALUES ('prt_1', 'msg_1', 'ses_oc_1', 1764154800000, '{\"type\":\"text\",\"text\":\"Optimize query index\"}')",
            [],
        );
        let _ = c.execute(
            "INSERT INTO message (id, session_id, time_created, data) VALUES ('msg_2', 'ses_oc_1', 1764154805000, '{\"role\":\"assistant\"}')",
            [],
        );
        let _ = c.execute(
            "INSERT INTO part (id, message_id, session_id, time_created, data) VALUES ('prt_2', 'msg_2', 'ses_oc_1', 1764154805000, '{\"type\":\"text\",\"text\":\"Added composite index on status.\"}')",
            [],
        );
    }

    let Ok(svc) = HistoryService::new(data) else {
        return;
    };
    let sessions = svc
        .scan_and_list_ai_sessions(&AiSessionQuery {
            home_dir: &home,
            scope: HistoryScope::Project,
            project_root: Some(&repo_str),
            path_env: None,
            cli_filter: None,
            query: "",
            limit: 20,
        })
        .unwrap_or_default();

    // 1 Antigravity + 1 OpenCode = 2 sessions in this project
    assert_eq!(sessions.len(), 2);

    let agy_detail = svc.read_ai_session_detail("antigravity:conv-agy-1");
    assert!(agy_detail.as_ref().is_ok_and(|d| {
        d.summary.title == "Antigravity Auth Audit"
            && d.messages.len() == 2
            && d.messages[0].content == "Audit auth flow"
    }));

    let oc_detail = svc.read_ai_session_detail("opencode:ses_oc_1");
    assert!(oc_detail.as_ref().is_ok_and(|d| {
        d.messages.len() == 2 && d.messages[1].content.contains("composite index")
    }));

    let _ = fs::remove_dir_all(&base);
}

#[test]
#[allow(clippy::too_many_lines)]
fn isolates_multi_pane_antigravity_claude_and_codex_bindings_without_cross_stealing() {
    let base = std::env::temp_dir().join(format!("aiter_ai_bind_test_{}", Uuid::new_v4()));
    let home = base.join("home");
    let data = base.join("data");
    let temp = base.join("temp");
    let repo_dir = base.join("梵想/项目/demo");
    let _ = fs::create_dir_all(&repo_dir);
    let repo_str = repo_dir.to_string_lossy().to_string();
    let repo_json = serde_json::json!(repo_str);

    // 1. Desktop IDE `.gemini/antigravity/brain` session MUST NEVER leak into CLI scan or bind
    let ide_logs = home.join(".gemini/antigravity/brain/ide-conv-34bf/.system_generated/logs");
    let _ = fs::create_dir_all(&ide_logs);
    let _ = fs::write(
        ide_logs.join("transcript.jsonl"),
        "{\"type\":\"USER_INPUT\",\"source\":\"USER_EXPLICIT\",\"content\":\"<USER_REQUEST>IDE conversation should never bind</USER_REQUEST>\",\"created_at\":\"2026-11-27T07:00:00Z\"}\n",
    );

    // 2. Antigravity CLI `conversation_summaries.db` with URL-encoded Chinese path + subagent row
    let agy_cli_root = home.join(".gemini/antigravity-cli");
    let _ = fs::create_dir_all(&agy_cli_root);
    let agy_db = agy_cli_root.join("conversation_summaries.db");
    if let Ok(c) = rusqlite::Connection::open(&agy_db) {
        let _ = c.execute_batch(
            "CREATE TABLE conversation_summaries (
                conversation_id TEXT PRIMARY KEY,
                title TEXT NOT NULL DEFAULT '',
                preview TEXT NOT NULL DEFAULT '',
                workspace_uris TEXT NOT NULL DEFAULT '',
                parent_conversation_id TEXT NOT NULL DEFAULT '',
                nesting_depth INTEGER NOT NULL DEFAULT 0
             );
             CREATE TABLE conversation_parents (conversation_id TEXT PRIMARY KEY, parent_id TEXT NOT NULL);",
        );
        let encoded_uri = format!(
            "[\"file:///{}\"]",
            repo_str
                .replace('\\', "/")
                .trim_start_matches('/')
                .replace("梵想", "%E6%A2%B5%E6%83%B3")
                .replace("项目", "%E9%A1%B9%E7%9B%AE")
        );
        let _ = c.execute(
            "INSERT INTO conversation_summaries VALUES ('agy-pane-1', '皮肤新增讨论', '', ?1, '', 0)",
            rusqlite::params![encoded_uri],
        );
        let _ = c.execute(
            "INSERT INTO conversation_summaries VALUES ('agy-pane-2', '终端卡顿排查', '', ?1, '', 0)",
            rusqlite::params![encoded_uri],
        );
        let _ = c.execute(
            "INSERT INTO conversation_summaries VALUES ('agy-subagent-1', 'Subagent Worker', '', ?1, 'agy-pane-1', 1)",
            rusqlite::params![encoded_uri],
        );
    }

    for (cid, prompt) in [
        ("agy-pane-1", "如果还需要再加一个皮肤你觉得加什么？"),
        ("agy-pane-2", "我感觉终端输入有点卡顿"),
        ("agy-subagent-1", "Subagent internal task"),
    ] {
        let logs_dir = agy_cli_root
            .join("brain")
            .join(cid)
            .join(".system_generated/logs");
        let _ = fs::create_dir_all(&logs_dir);
        let _ = fs::write(
            logs_dir.join("transcript.jsonl"),
            format!(
                "{{\"type\":\"USER_INPUT\",\"source\":\"USER_EXPLICIT\",\"content\":\"<USER_REQUEST>{prompt}</USER_REQUEST>\",\"created_at\":\"2026-11-27T08:00:00Z\"}}\n"
            ),
        );
    }

    // Per-PTY Antigravity `--log-file` logs: Pane 1 -> agy-pane-1, Pane 2 -> agy-pane-2, Pane 3 -> untouched (no conversation yet!)
    let agy_logs_dir = temp.join("aiter-agy-logs");
    let _ = fs::create_dir_all(&agy_logs_dir);
    let _ = fs::write(
        agy_logs_dir.join("pty-1.log"),
        "I1127 16:00:01.000 1 server.go:1269] Created conversation agy-pane-1\n",
    );
    let _ = fs::write(
        agy_logs_dir.join("pty-2.log"),
        "I1127 16:00:02.000 1 server.go:1269] Created conversation agy-pane-2\n",
    );
    let _ = fs::write(
        agy_logs_dir.join("pty-3-untouched.log"),
        "I1127 16:00:03.000 1 server.go:2787] Starting language server process\n",
    );

    // 3. Codex parent + subagent rollout: subagent MUST be ignored
    let codex_dir = home.join(".codex/sessions/2026/11/27");
    let _ = fs::create_dir_all(&codex_dir);
    let _ = fs::write(
        codex_dir.join("rollout-parent.jsonl"),
        format!(
            "{{\"timestamp\":\"2026-11-27T08:01:00Z\",\"type\":\"session_meta\",\"payload\":{{\"id\":\"codex-main-1\",\"cwd\":{repo_json},\"source\":\"cli\"}}}}\n\
             {{\"timestamp\":\"2026-11-27T08:01:01Z\",\"type\":\"event_msg\",\"payload\":{{\"type\":\"user_message\",\"message\":\"Fix split restore order\"}}}}\n"
        ),
    );
    let _ = fs::write(
        codex_dir.join("rollout-subagent.jsonl"),
        format!(
            "{{\"timestamp\":\"2026-11-27T08:02:00Z\",\"type\":\"session_meta\",\"payload\":{{\"id\":\"codex-sub-99\",\"cwd\":{repo_json},\"source\":{{\"subagent\":{{\"parent_thread_id\":\"codex-main-1\"}}}}}}}}\n\
             {{\"timestamp\":\"2026-11-27T08:02:01Z\",\"type\":\"event_msg\",\"payload\":{{\"type\":\"user_message\",\"message\":\"Subagent internal audit\"}}}}\n"
        ),
    );

    let Ok(svc) = HistoryService::new(data) else {
        return;
    };

    // Untouched Pane 3 with empty `--log-file` MUST return None (never steal Pane 1 or Pane 2!)
    let b3 = svc
        .bind_latest_ai_session(
            &home,
            &temp,
            &crate::contracts::AiSessionBindRequest {
                cli_type: SessionCliKind::Antigravity,
                cwd: repo_str.clone(),
                pty_id: Some("pty-3-untouched".to_string()),
                spawned_after_ms: None,
                exclude_session_ids: vec![],
                expected_session_id: None,
                prompt_hint: None,
            },
        )
        .unwrap_or(None);
    assert!(b3.is_none());

    // Pane 1 and Pane 2 each bind strictly to their own `--log-file` conversation ID regardless of mtime order
    let b1 = svc
        .bind_latest_ai_session(
            &home,
            &temp,
            &crate::contracts::AiSessionBindRequest {
                cli_type: SessionCliKind::Antigravity,
                cwd: repo_str.clone(),
                pty_id: Some("pty-1".to_string()),
                spawned_after_ms: None,
                exclude_session_ids: vec![],
                expected_session_id: None,
                prompt_hint: None,
            },
        )
        .unwrap_or(None);
    let b2 = svc
        .bind_latest_ai_session(
            &home,
            &temp,
            &crate::contracts::AiSessionBindRequest {
                cli_type: SessionCliKind::Antigravity,
                cwd: repo_str.clone(),
                pty_id: Some("pty-2".to_string()),
                spawned_after_ms: None,
                exclude_session_ids: vec![],
                expected_session_id: None,
                prompt_hint: None,
            },
        )
        .unwrap_or(None);
    assert_eq!(
        b1.as_ref().map(|s| s.session_id.as_str()),
        Some("agy-pane-1")
    );
    assert_eq!(
        b2.as_ref().map(|s| s.session_id.as_str()),
        Some("agy-pane-2")
    );

    // Codex ignores subagent rollout and respects exclude_session_ids + spawned_after_ms
    let codex_bound = svc
        .bind_latest_ai_session(
            &home,
            &temp,
            &crate::contracts::AiSessionBindRequest {
                cli_type: SessionCliKind::Codex,
                cwd: repo_str.clone(),
                pty_id: None,
                spawned_after_ms: Some(1_000),
                exclude_session_ids: vec![],
                expected_session_id: None,
                prompt_hint: Some("Fix split restore order".to_string()),
            },
        )
        .unwrap_or(None);
    assert_eq!(
        codex_bound.as_ref().map(|s| s.session_id.as_str()),
        Some("codex-main-1")
    );

    // Sibling pane excluding `codex-main-1` gets None instead of stealing `codex-main-1`
    let codex_second = svc
        .bind_latest_ai_session(
            &home,
            &temp,
            &crate::contracts::AiSessionBindRequest {
                cli_type: SessionCliKind::Codex,
                cwd: repo_str,
                pty_id: None,
                spawned_after_ms: Some(1_000),
                exclude_session_ids: vec!["codex-main-1".to_string()],
                expected_session_id: None,
                prompt_hint: None,
            },
        )
        .unwrap_or(None);
    assert!(codex_second.is_none());

    assert!(super::ai_parsers::cwd_matches_root(
        r"d:\work\repo\sub",
        r"\\?\D:\work\repo\"
    ));
    assert!(super::ai_parsers::cwd_matches_root(
        "/d/work/repo/sub",
        r"D:\work\repo"
    ));
    assert!(super::ai_parsers::cwd_matches_root(r"D:\foo", r"D:\"));
    assert!(!super::ai_parsers::cwd_matches_root(
        r"D:\work\repo-other",
        r"D:\work\repo"
    ));

    let _ = fs::remove_dir_all(&base);
}

#[test]
fn handles_windows_history_association_and_empty_cwd_rescan() {
    let base = std::env::temp_dir().join(format!("aiter-win-hist-{}", Uuid::new_v4()));
    let home = base.join("home");
    let data = base.join("data");
    let _ = fs::create_dir_all(home.join(".gemini/antigravity-cli/cache"));
    let _ = fs::create_dir_all(&data);

    assert!(super::ai_parsers::is_absolute_local_path(r"D:\work\repo"));
    assert!(super::ai_parsers::is_absolute_local_path(
        r"\\?\C:\Users\dev\app"
    ));
    assert!(!super::ai_parsers::is_absolute_local_path("relative/path"));

    let _ = fs::write(
        home.join(".gemini/antigravity-cli/cache/last_conversations.json"),
        r#"{"D:\\work\\repo":"conv-win-cache-1"}"#,
    );
    let hints = super::ai_parsers_extra::load_antigravity_hints(&home);
    assert_eq!(
        hints.get("conv-win-cache-1").and_then(|h| h.cwd.as_deref()),
        Some(r"D:\work\repo")
    );

    let agy_log_dir =
        home.join(".gemini/antigravity/brain/conv-win-infer-2/.system_generated/logs");
    let _ = fs::create_dir_all(&agy_log_dir);
    let agy_transcript = agy_log_dir.join("transcript.jsonl");
    let _ = fs::write(
        &agy_transcript,
        concat!(
            "{\"type\":\"USER_INPUT\",\"source\":\"USER_EXPLICIT\",\"created_at\":\"2026-12-01T08:00:00Z\",\"content\":\"check win paths\"}\n",
            "{\"source\":\"MODEL\",\"type\":\"PLANNER_RESPONSE\",\"status\":\"DONE\",\"tool_calls\":[{\"args\":{\"Path\":\"C:\\\\Users\\\\dev\\\\.gemini\\\\antigravity\\\\brain\\\\tmp.md\"}},{\"args\":{\"Path\":\"D:\\\\work\\\\repo\\\\src\\\\main.ts\"}}],\"content\":\"done\"}\n"
        ),
    );
    let empty_hints = std::collections::HashMap::new();
    let inferred = super::ai_parsers_extra::parse_antigravity_jsonl(&agy_transcript, &empty_hints);
    assert_eq!(
        inferred.as_ref().map(|p| p.cwd.as_str()),
        Some("D:/work/repo/src")
    );

    let Ok(svc) = HistoryService::new(data.clone()) else {
        return;
    };
    assert!(svc
        .record_command(
            Some(r"\\?\D:\work\repo\"),
            Some(r"d:\work\repo\src"),
            "cargo check",
            Some(0),
            Some(10),
        )
        .is_ok());
    assert!(svc
        .record_draft(Some(r"D:\work\repo"), "fix windows", "active")
        .is_ok());
    let cmds = svc
        .search_commands("cargo", Some(r"D:\work\repo"), false, 20)
        .unwrap_or_default();
    assert_eq!(cmds.len(), 1);
    let drafts = svc
        .search_drafts("windows", Some(r"d:/work/repo/"), 20)
        .unwrap_or_default();
    assert_eq!(drafts.len(), 1);

    let conn = svc.lock_conn().ok();
    if let Some(conn) = conn {
        let _ = conn.execute(
            "INSERT INTO ai_sessions (id, cli_type, session_id, cwd, git_branch, title, preview, message_count, source_path, archived_path, pinned, updated_at, source_mtime)
             VALUES ('agy:empty-cwd', 'antigravity', 'empty-cwd', '', NULL, 't', 'p', 1, '/tmp/empty.jsonl', NULL, 0, '2026-12-01T00:00:00Z', 123)",
            [],
        );
        let snap = super::ai_scanner::load_scan_snapshot(&conn);
        assert!(snap.is_ok_and(|s| !s.known_files.contains_key("/tmp/empty.jsonl")));
    }

    let _ = fs::remove_dir_all(&base);
}

#[test]
#[allow(clippy::too_many_lines)]
fn deletes_sessions_across_all_4_clis_with_path_guard_and_tombstone() {
    use crate::contracts::AiSessionDeleteOutcome;

    let base = std::env::temp_dir().join(format!("aiter-ai-delete-{}", Uuid::new_v4()));
    let home = base.join("home");
    let data = base.join("data");
    let repo = base.join("repo");
    let repo_str = repo.to_string_lossy().to_string();
    let repo_json = serde_json::json!(repo_str);
    assert!(fs::create_dir_all(&repo).is_ok());

    // Claude session inside ~/.claude/projects/<proj>/claude-1.jsonl
    let claude_dir = home.join(".claude/projects/demo");
    let _ = fs::create_dir_all(&claude_dir);
    let claude_file = claude_dir.join("claude-1.jsonl");
    let _ = fs::write(
        &claude_file,
        format!("{{\"sessionId\":\"claude-1\",\"cwd\":{repo_json},\"type\":\"user\",\"message\":{{\"content\":\"hello claude\"}},\"timestamp\":\"2026-12-03T10:00:00Z\"}}\n"),
    );

    // Antigravity conversation dir inside ~/.gemini/antigravity-cli/brain/conv-del-1
    let agy_conv = home.join(".gemini/antigravity-cli/brain/conv-del-1");
    let agy_logs = agy_conv.join(".system_generated/logs");
    let _ = fs::create_dir_all(&agy_logs);
    let _ = fs::write(
        home.join(".gemini/antigravity-cli/history.jsonl"),
        format!("{{\"conversationId\":\"conv-del-1\",\"workspace\":{repo_json},\"title\":\"Delete Me Agy\"}}\n"),
    );
    let _ = fs::write(
        agy_logs.join("transcript.jsonl"),
        "{\"step_index\":0,\"source\":\"USER_EXPLICIT\",\"type\":\"USER_INPUT\",\"status\":\"DONE\",\"created_at\":\"2026-12-03T10:01:00Z\",\"content\":\"<USER_REQUEST>\\nAgy task\\n</USER_REQUEST>\"}\n",
    );

    // OpenCode SQLite session
    let oc_dir = home.join(".local/share/opencode");
    let _ = fs::create_dir_all(&oc_dir);
    let oc_db = oc_dir.join("opencode.db");
    if let Ok(oc_conn) = rusqlite::Connection::open(&oc_db) {
        let _ = oc_conn.execute_batch(
            "CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_updated INTEGER);
             CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
             CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);",
        );
        let _ = oc_conn.execute(
            "INSERT INTO session VALUES ('oc-cli', ?1, 'OC CLI Delete', 1764154800000)",
            rusqlite::params![repo_str],
        );
        let _ = oc_conn.execute(
            "INSERT INTO message VALUES ('m1', 'oc-cli', 1764154800000, '{\"role\":\"user\"}')",
            [],
        );
        let _ = oc_conn.execute(
            "INSERT INTO part VALUES ('p1', 'm1', 'oc-cli', 1764154800000, '{\"type\":\"text\",\"text\":\"cli delete\"}')",
            [],
        );
        let _ = oc_conn.execute(
            "INSERT INTO session VALUES ('oc-tomb', ?1, 'OC Tombstone', 1764154900000)",
            rusqlite::params![repo_str],
        );
        let _ = oc_conn.execute(
            "INSERT INTO message VALUES ('m2', 'oc-tomb', 1764154900000, '{\"role\":\"user\"}')",
            [],
        );
        let _ = oc_conn.execute(
            "INSERT INTO part VALUES ('p2', 'm2', 'oc-tomb', 1764154900000, '{\"type\":\"text\",\"text\":\"hide me\"}')",
            [],
        );
    }

    let Ok(svc) = HistoryService::new(data.clone()) else {
        return;
    };
    let before = svc
        .scan_and_list_ai_sessions(&AiSessionQuery {
            home_dir: &home,
            scope: HistoryScope::Project,
            project_root: Some(&repo_str),
            path_env: None,
            cli_filter: None,
            query: "",
            limit: 20,
        })
        .unwrap_or_default();
    assert_eq!(before.len(), 4);

    // Out-of-bounds Codex row must be rejected before trashing
    let outside_file = base.join("outside.jsonl");
    let _ = fs::write(&outside_file, "{}");
    if let Ok(mut conn) = svc.lock_conn() {
        let _ = conn.execute(
            "INSERT INTO ai_sessions (id, cli_type, session_id, cwd, git_branch, title, preview, message_count, source_path, archived_path, pinned, updated_at, source_mtime)
             VALUES ('codex:evil', 'codex', 'evil', ?1, NULL, 'Evil', 'Evil', 1, ?2, NULL, 0, '2026-12-03T10:02:00Z', 1)",
            rusqlite::params![repo_str, outside_file.to_string_lossy().to_string()],
        );
        let oob = super::ai_delete::delete_ai_session_with_ops(
            &mut conn,
            &home,
            &data,
            None,
            "codex:evil",
            |_| Ok(()),
            |_, _| AiSessionDeleteOutcome::DeletedViaCli,
        );
        assert!(oob.is_err());
        assert!(outside_file.is_file());

        let mut trashed: Vec<std::path::PathBuf> = Vec::new();
        let claude_res = super::ai_delete::delete_ai_session_with_ops(
            &mut conn,
            &home,
            &data,
            None,
            "claude:claude-1",
            |p| {
                trashed.push(p.to_path_buf());
                fs::remove_file(p).map_err(|e| {
                    crate::error::AppError::new(crate::error::ErrorCode::FsError, e.to_string())
                })
            },
            |_, _| AiSessionDeleteOutcome::DeletedViaCli,
        );
        assert!(claude_res.is_ok_and(|r| r.outcome == AiSessionDeleteOutcome::TrashedSource));
        assert!(!claude_file.exists());

        let agy_res = super::ai_delete::delete_ai_session_with_ops(
            &mut conn,
            &home,
            &data,
            None,
            "antigravity:conv-del-1",
            |p| {
                trashed.push(p.to_path_buf());
                fs::remove_dir_all(p).map_err(|e| {
                    crate::error::AppError::new(crate::error::ErrorCode::FsError, e.to_string())
                })
            },
            |_, _| AiSessionDeleteOutcome::DeletedViaCli,
        );
        assert!(agy_res.is_ok_and(|r| r.outcome == AiSessionDeleteOutcome::TrashedSource));
        assert_eq!(trashed.len(), 2);
        assert!(!agy_conv.exists());

        let oc_cli_res = super::ai_delete::delete_ai_session_with_ops(
            &mut conn,
            &home,
            &data,
            None,
            "opencode:oc-cli",
            |_| Ok(()),
            |sid, _| {
                assert_eq!(sid, "oc-cli");
                AiSessionDeleteOutcome::DeletedViaCli
            },
        );
        assert!(oc_cli_res.is_ok_and(|r| r.outcome == AiSessionDeleteOutcome::DeletedViaCli));

        let oc_tomb_res = super::ai_delete::delete_ai_session_with_ops(
            &mut conn,
            &home,
            &data,
            None,
            "opencode:oc-tomb",
            |_| Ok(()),
            |_, _| AiSessionDeleteOutcome::HiddenLocally,
        );
        assert!(oc_tomb_res.is_ok_and(|r| r.outcome == AiSessionDeleteOutcome::HiddenLocally));
    }

    // Remove oc-cli from SQLite as OpenCode CLI would, leave oc-tomb in SQLite to verify tombstone blocks rescan
    if let Ok(oc_conn) = rusqlite::Connection::open(&oc_db) {
        let _ = oc_conn.execute("DELETE FROM session WHERE id = 'oc-cli'", []);
    }
    let after = svc
        .scan_and_list_ai_sessions(&AiSessionQuery {
            home_dir: &home,
            scope: HistoryScope::Project,
            project_root: Some(&repo_str),
            path_env: None,
            cli_filter: None,
            query: "",
            limit: 20,
        })
        .unwrap_or_default();
    assert!(!after.iter().any(|s| s.id == "claude:claude-1"));
    assert!(!after.iter().any(|s| s.id == "antigravity:conv-del-1"));
    assert!(!after.iter().any(|s| s.id == "opencode:oc-cli"));
    assert!(!after.iter().any(|s| s.id == "opencode:oc-tomb"));

    let _ = fs::remove_dir_all(&base);
}

#[test]
fn codex_incremental_scan_detects_fixed_time_append_and_replacement(
) -> Result<(), Box<dyn std::error::Error>> {
    use std::io::Write;
    let dir = tempfile::tempdir()?;
    let home = dir.path();
    let sessions = home.join(".codex/sessions");
    fs::create_dir_all(&sessions)?;
    let path = sessions.join("test.jsonl");
    let time = std::time::UNIX_EPOCH + std::time::Duration::from_millis(1_800_000_000_100);
    let mut db = db::open_history_db(&home.join("history.db"))?;
    let first = concat!(
        r#"{"type":"session_meta","payload":{"id":"demo","cwd":"/repo"}}"#,
        "\n",
        r#"{"type":"response_item","payload":{"role":"user","content":[{"type":"input_text","text":"first"}]}}"#,
        "\n"
    );
    let second = r#"{"type":"response_item","payload":{"role":"assistant","content":[{"type":"output_text","text":"second"}]}}"#;
    fs::write(&path, first)?;
    fs::File::options()
        .write(true)
        .open(&path)?
        .set_modified(time)?;
    assert_eq!(ai_scanner::scan_ai_sessions(&mut db, home)?, 1);
    let mut file = fs::OpenOptions::new().append(true).open(&path)?;
    file.write_all(second.as_bytes())?;
    file.set_modified(time)?;
    drop(file);
    assert_eq!(ai_scanner::scan_ai_sessions(&mut db, home)?, 1);
    let summary = ai_scanner::read_ai_session_detail(&db, home, "codex:demo")?.summary;
    assert_eq!(
        (summary.message_count, summary.preview.as_str()),
        (2, "second")
    );
    let replacement = sessions.join("tmp");
    fs::write(
        &replacement,
        format!("{first}{}", second.replace("second", "change")),
    )?;
    fs::File::options()
        .write(true)
        .open(&replacement)?
        .set_modified(time)?;
    fs::rename(replacement, &path)?;
    assert_eq!(ai_scanner::scan_ai_sessions(&mut db, home)?, 1);
    assert_eq!(
        ai_scanner::read_ai_session_detail(&db, home, "codex:demo")?
            .summary
            .preview,
        "change"
    );
    assert_eq!(ai_scanner::scan_ai_sessions(&mut db, home)?, 0);
    Ok(())
}

#[test]
fn opencode_reads_only_changed_sessions() -> Result<(), Box<dyn std::error::Error>> {
    use ai_parsers_extra::{OC_OPENS, OC_ROWS};
    let dir = tempfile::tempdir()?;
    let home = dir.path();
    let source = home.join(".local/share/opencode");
    fs::create_dir_all(&source)?;
    let oc = Connection::open(source.join("opencode.db"))?;
    oc.execute_batch(r#"
        CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_updated INTEGER);
        CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
        CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
        CREATE INDEX messages ON message(session_id);
        CREATE INDEX parts ON part(session_id);
        WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<60)
        INSERT INTO session SELECT 's'||i, '', NULL, 1800000000100 FROM n;
        WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<200)
        INSERT INTO message SELECT id||'-'||i, id, i, '{"role":"user"}' FROM session CROSS JOIN n;
        INSERT INTO part SELECT id,id,session_id,time_created,'{"text":"original"}' FROM message;
    "#)?;
    let mut db = db::open_history_db(&home.join("history.db"))?;
    db.execute_batch("CREATE TEMP TABLE writes(id TEXT);
        CREATE TEMP TRIGGER ins AFTER INSERT ON ai_sessions BEGIN INSERT INTO writes VALUES(new.id); END;
        CREATE TEMP TRIGGER upd AFTER UPDATE ON ai_sessions BEGIN INSERT INTO writes VALUES(new.id); END;")?;
    let check = |db: &mut Connection, expected: u32| -> Result<(), Box<dyn std::error::Error>> {
        OC_OPENS.set(0);
        OC_ROWS.set(0);
        db.execute("DELETE FROM writes", [])?;
        assert_eq!(ai_scanner::scan_ai_sessions(db, home)?, expected);
        assert_eq!(OC_OPENS.get(), 1);
        assert_eq!(OC_ROWS.get(), usize::try_from(expected)? * 400);
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM writes", [], |r| r.get::<_, u32>(0))?,
            expected
        );
        Ok(())
    };
    check(&mut db, 60)?;
    check(&mut db, 0)?;
    ai_scanner::toggle_pin_ai_session(&db, home, "opencode:s2")?;
    oc.execute_batch(
        r#"UPDATE session SET time_updated=time_updated+1 WHERE id='s2';
        UPDATE part SET data='{"text":"updated"}' WHERE id='s2-200';"#,
    )?;
    check(&mut db, 1)?;
    let summary = ai_scanner::read_ai_session_detail(&db, home, "opencode:s2")?.summary;
    assert!(summary.pinned && summary.archived);
    assert_eq!(
        (summary.preview.as_str(), summary.message_count),
        ("updated", 200)
    );
    db.execute_batch(
        "DELETE FROM ai_sessions WHERE id='opencode:s3';
        INSERT INTO deleted_ai_sessions VALUES ('opencode','s3','today');",
    )?;
    check(&mut db, 0)?;
    Ok(())
}

#[test]
fn opencode_candidate_dirs_prioritize_xdg_data_home_without_duplicates() {
    use std::ffi::OsStr;
    let home = Path::new("/tmp/home-u");
    let dirs = ai_scanner::opencode_candidate_dirs(
        home,
        Some(OsStr::new("/tmp/custom-xdg")),
        Some(OsStr::new("/tmp/local-app")),
    );
    assert_eq!(
        dirs,
        vec![
            PathBuf::from("/tmp/custom-xdg/opencode"),
            home.join(".local/share/opencode"),
            PathBuf::from("/tmp/local-app/opencode"),
        ]
    );
    let dedup = ai_scanner::opencode_candidate_dirs(
        home,
        Some(home.join(".local/share").as_os_str()),
        None,
    );
    assert_eq!(dedup, vec![home.join(".local/share/opencode")]);
}

#[cfg(unix)]
#[test]
fn history_scan_and_cwd_matching_follow_symlinks() -> Result<(), Box<dyn std::error::Error>> {
    use std::os::unix::fs::symlink;

    let tmp = tempfile::tempdir()?;
    let real_repo = tmp.path().join("real-repo");
    fs::create_dir_all(&real_repo)?;
    let link_repo = tmp.path().join("link-repo");
    symlink(&real_repo, &link_repo)?;

    assert!(ai_parsers::cwd_matches_root(
        &link_repo.to_string_lossy(),
        &real_repo.to_string_lossy()
    ));
    assert!(ai_parsers::cwd_matches_root(
        &real_repo.join("sub").to_string_lossy(),
        &link_repo.to_string_lossy()
    ));

    let external_projects = tmp.path().join("external-claude-projects");
    let proj_bucket = external_projects.join("-repo");
    fs::create_dir_all(&proj_bucket)?;
    let jsonl = proj_bucket.join("sess-link.jsonl");
    let line = serde_json::json!({
        "type": "user",
        "sessionId": "sess-link",
        "cwd": real_repo.to_string_lossy(),
        "timestamp": "2026-12-16T00:00:00Z",
        "message": { "role": "user", "content": "hello from symlink" }
    });
    fs::write(&jsonl, format!("{line}\n"))?;

    let home = tmp.path().join("home");
    fs::create_dir_all(home.join(".claude"))?;
    symlink(&external_projects, home.join(".claude/projects"))?;
    // Break .codex path with a directory where state_5.sqlite would be to ensure Claude detail never depends on Codex.
    fs::create_dir_all(home.join(".codex/state_5.sqlite"))?;

    let mut db = db::open_history_db(&tmp.path().join("history.db"))?;
    let upserted = ai_scanner::scan_ai_sessions(&mut db, &home)?;
    assert_eq!(upserted, 1);

    let sessions = ai_scanner::query_ai_sessions(
        &db,
        crate::contracts::HistoryScope::Project,
        Some(&link_repo.to_string_lossy()),
        &[],
        Some(SessionCliKind::Claude),
        "",
        20,
    )?;
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0].session_id, "sess-link");

    let detail = ai_scanner::read_ai_session_detail(&db, &home, &sessions[0].id)?;
    assert_eq!(detail.messages.len(), 1);
    assert_eq!(detail.messages[0].content, "hello from symlink");
    Ok(())
}

#[test]
fn project_scope_query_is_not_starved_by_global_recency_limit() -> Result<(), String> {
    let tmp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let db = db::open_history_db(&tmp.path().join("history.db")).map_err(|e| e.to_string())?;
    // 400 newer sessions for another project, then one older target-project session.
    for i in 0..400 {
        let id = format!("claude:noise-{i}");
        let sid = format!("noise-{i}");
        db.execute(
            "INSERT INTO ai_sessions (id, cli_type, session_id, cwd, git_branch, title, preview, message_count, source_path, archived_path, pinned, updated_at, source_mtime)
             VALUES (?1, 'claude', ?2, '/other/proj', NULL, 'noise', 'p', 1, '/tmp/n.jsonl', NULL, 0, ?3, 1)",
            rusqlite::params![
                id,
                sid,
                format!("2026-12-17T12:{:02}:{:02}Z", i / 60, i % 60)
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    db.execute(
        "INSERT INTO ai_sessions (id, cli_type, session_id, cwd, git_branch, title, preview, message_count, source_path, archived_path, pinned, updated_at, source_mtime)
         VALUES ('claude:target', 'claude', 'target', '/repo/app', NULL, 'keep-me', 'p', 1, '/tmp/t.jsonl', NULL, 0, '2026-01-01T00:00:00Z', 1)",
        [],
    )
    .map_err(|e| e.to_string())?;

    let sessions = ai_scanner::query_ai_sessions(
        &db,
        HistoryScope::Project,
        Some("/repo/app"),
        &[],
        Some(SessionCliKind::Claude),
        "",
        20,
    )
    .map_err(|e| e.to_string())?;
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0].session_id, "target");
    Ok(())
}

#[test]
fn parse_claude_jsonl_keeps_tail_window_and_full_count() {
    let dir = std::env::temp_dir().join(format!("aiter-jsonl-tail-{}", Uuid::new_v4()));
    assert!(fs::create_dir_all(&dir).is_ok());
    let path = dir.join("sess-tail.jsonl");
    let mut body = String::new();
    body.push_str(
        "{\"type\":\"user\",\"sessionId\":\"sess-tail\",\"cwd\":\"/repo\",\"timestamp\":\"2026-01-01T00:00:00Z\",\"message\":{\"role\":\"user\",\"content\":\"first prompt forever\"}}\n",
    );
    for i in 0..250 {
        let _ = writeln!(
            body,
            "{{\"type\":\"assistant\",\"sessionId\":\"sess-tail\",\"cwd\":\"/repo\",\"timestamp\":\"2026-01-01T00:00:{i:02}Z\",\"message\":{{\"role\":\"assistant\",\"content\":\"reply-{i}\"}}}}"
        );
    }
    assert!(fs::write(&path, body).is_ok());

    let parsed = super::ai_parsers::parse_claude_jsonl(&path);
    assert!(parsed.is_some());
    let Some(session) = parsed else {
        let _ = fs::remove_dir_all(&dir);
        return;
    };
    assert_eq!(session.title, "first prompt forever");
    assert_eq!(session.message_count, 251);
    assert_eq!(
        session.messages.len(),
        super::ai_parsers::MAX_PARSED_MESSAGES
    );
    assert!(session
        .messages
        .last()
        .is_some_and(|m| m.content == "reply-249"));
    assert!(session
        .messages
        .first()
        .is_some_and(|m| m.content.starts_with("reply-")));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn parse_claude_jsonl_skips_oversized_lines_without_failing() {
    let dir = std::env::temp_dir().join(format!("aiter-jsonl-oversized-{}", Uuid::new_v4()));
    assert!(fs::create_dir_all(&dir).is_ok());
    let path = dir.join("sess-big.jsonl");
    let mut body = String::new();
    body.push_str(
        "{\"type\":\"user\",\"sessionId\":\"sess-big\",\"cwd\":\"/repo\",\"timestamp\":\"2026-01-01T00:00:00Z\",\"message\":{\"role\":\"user\",\"content\":\"before blob\"}}\n",
    );
    // One oversized record that must be skipped without buffering forever.
    let oversize = super::ai_parsers::MAX_JSONL_LINE_BYTES + 64;
    let _ = writeln!(
        body,
        "{{\"type\":\"assistant\",\"pad\":\"{}\"}}",
        "x".repeat(oversize)
    );
    body.push_str(
        "{\"type\":\"assistant\",\"sessionId\":\"sess-big\",\"cwd\":\"/repo\",\"timestamp\":\"2026-01-01T00:01:00Z\",\"message\":{\"role\":\"assistant\",\"content\":\"after blob\"}}\n",
    );
    assert!(fs::write(&path, body).is_ok());

    let parsed = super::ai_parsers::parse_claude_jsonl(&path);
    assert!(parsed.is_some());
    let Some(session) = parsed else {
        let _ = fs::remove_dir_all(&dir);
        return;
    };
    assert_eq!(session.message_count, 2);
    assert_eq!(session.messages.len(), 2);
    assert_eq!(session.messages[0].content, "before blob");
    assert_eq!(session.messages[1].content, "after blob");
    let _ = fs::remove_dir_all(&dir);
}
