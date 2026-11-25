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
