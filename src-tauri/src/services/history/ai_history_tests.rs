use std::fs;

use uuid::Uuid;

use crate::contracts::{HistoryScope, SessionCliKind};

use super::*;

#[test]
fn scans_claude_codex_gemini_filters_scopes_and_preserves_pinned_archives() {
    let base = std::env::temp_dir().join(format!("aiter-ai-hist-{}", Uuid::new_v4()));
    let home = base.join("home");
    let data = base.join("data");

    let claude_dir = home.join(".claude/projects/-repo-app");
    let codex_dir = home.join(".codex/sessions/2026/11/25");
    let gemini_dir = home.join(".gemini/tmp/hash1/chats");
    assert!(fs::create_dir_all(&claude_dir).is_ok());
    assert!(fs::create_dir_all(&codex_dir).is_ok());
    assert!(fs::create_dir_all(&gemini_dir).is_ok());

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

    let gemini_file = gemini_dir.join("session-gem-1.json");
    let gemini_content = "{\"sessionId\":\"sess-gemini-1\",\"cwd\":\"/other/proj\",\"lastUpdated\":\"2026-11-25T08:10:00Z\",\"messages\":[{\"type\":\"user\",\"content\":\"Design icon pack\"},{\"type\":\"gemini\",\"content\":\"6 SVG packs ready.\"}]}";
    assert!(fs::write(&gemini_file, gemini_content).is_ok());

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
    assert_eq!(all_global.len(), 3);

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
