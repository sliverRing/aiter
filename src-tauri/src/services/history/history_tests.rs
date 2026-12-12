use std::fs;

use uuid::Uuid;

use crate::contracts::{SavedWindowEntry, WorkspaceKind};

use super::*;

#[test]
fn window_session_handles_single_close_and_crash_loop_quarantine() {
    let dir = std::env::temp_dir().join(format!("aiter-hist-win-{}", Uuid::new_v4()));
    let entries = vec![
        SavedWindowEntry {
            window_label: "main".to_string(),
            workspace_kind: WorkspaceKind::LocalProject,
            project_root: Some("/repo/a".to_string()),
            scratch_cwd: None,
            remote_host_id: None,
            remote_root: None,
            focused: true,
            x: Some(100),
            y: Some(120),
            width: Some(1240),
            height: Some(820),
            maximized: false,
        },
        SavedWindowEntry {
            window_label: "scratch-1".to_string(),
            workspace_kind: WorkspaceKind::ScratchHome,
            project_root: None,
            scratch_cwd: Some("/Users/dev".to_string()),
            remote_host_id: None,
            remote_root: None,
            focused: false,
            x: None,
            y: None,
            width: None,
            height: None,
            maximized: false,
        },
    ];
    assert!(window_session::save_window_session(&dir, entries, true).is_ok());
    assert!(window_session::remove_window_from_session(&dir, "scratch-1").is_ok());

    let p1 = window_session::begin_boot_and_build_restore_plan(&dir, 1_000).ok();
    assert_eq!(p1.as_ref().map(|p| p.windows.len()), Some(1));
    assert_eq!(p1.as_ref().map(|p| p.quarantined), Some(false));

    let p2 = window_session::begin_boot_and_build_restore_plan(&dir, 1_004).ok();
    assert_eq!(p2.as_ref().map(|p| p.quarantined), Some(false));

    let p3 = window_session::begin_boot_and_build_restore_plan(&dir, 1_008).ok();
    assert_eq!(p3.as_ref().map(|p| p.quarantined), Some(true));
    assert_eq!(
        p3.as_ref().and_then(|p| p.quarantine_reason.as_deref()),
        Some("crash-loop")
    );
    assert!(p3.as_ref().is_some_and(|p| p.windows.is_empty()));

    let _ = fs::remove_dir_all(&dir);
}

fn dummy_window(label: &str) -> SavedWindowEntry {
    SavedWindowEntry {
        window_label: label.to_string(),
        workspace_kind: WorkspaceKind::LocalProject,
        project_root: Some(format!("/repo/{label}")),
        scratch_cwd: None,
        remote_host_id: None,
        remote_root: None,
        focused: true,
        x: Some(10),
        y: Some(20),
        width: Some(1200),
        height: Some(800),
        maximized: false,
    }
}

#[test]
fn ordered_window_session_rejects_stale_and_post_quit_writes() -> Result<(), crate::error::AppError>
{
    let dir = std::env::temp_dir().join(format!("aiter-hist-order-{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).map_err(|e| {
        crate::error::AppError::new(crate::error::ErrorCode::ConfigIoError, e.to_string())
    })?;
    let svc = HistoryService::new(dir.clone())?;

    let seq1 = svc.next_window_session_seq();
    let seq2 = svc.next_window_session_seq();
    let seq3 = svc.next_window_session_seq();
    let seq4 = svc.next_window_session_seq();

    assert!(svc.save_window_session_ordered(seq2, vec![dummy_window("w2")], false)?);
    assert!(!svc.save_window_session_ordered(seq1, vec![dummy_window("w1")], false)?);
    assert!(svc.save_window_session_ordered(seq3, vec![dummy_window("w-final")], true)?);
    assert!(!svc.save_window_session_ordered(seq2, vec![dummy_window("w-stale")], false)?);
    assert!(!svc.save_window_session_ordered(seq4, vec![dummy_window("w-late")], false)?);
    svc.remove_window_from_session("w-final")?;

    let raw = fs::read_to_string(dir.join("windows_session.json")).unwrap_or_default();
    assert!(raw.contains(r#""cleanQuit": true"#));
    assert!(raw.contains("w-final"));
    assert!(!raw.contains("w-stale"));
    assert!(!raw.contains("w-late"));

    let _ = fs::remove_dir_all(&dir);
    Ok(())
}

#[test]
fn stale_scan_cannot_restore_trashed_session() -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempfile::tempdir()?;
    let home = dir.path();
    let project = home.join(".claude/projects/example");
    fs::create_dir_all(&project)?;
    let file = project.join("test.jsonl");
    fs::write(
        &file,
        r#"{"sessionId":"test","cwd":"/repo","type":"user","message":{"content":"example"},"timestamp":"2026-12-03T10:00:00Z"}"#,
    )?;
    let path = home.join("history.db");
    let mut reader = db::open_history_db(&path)?;
    let mut writer = db::open_history_db(&path)?;
    ai_scanner::scan_ai_sessions(&mut reader, home)?;
    reader.execute(
        "UPDATE ai_sessions SET source_mtime = 0 WHERE id = 'claude:test'",
        [],
    )?;
    let snap = ai_scanner::load_scan_snapshot(&reader)?;
    let batch = ai_scanner::collect_changed_ai_sessions(home, &snap);
    assert!(batch.iter().any(|s| s.row_id == "claude:test"));
    ai_delete::delete_ai_session_with_ops(
        &mut writer,
        home,
        home,
        None,
        "claude:test",
        |p| {
            fs::rename(p, home.join("trashed"))
                .map_err(|e| AppError::new(ErrorCode::TrashFailed, e.to_string()))
        },
        |_, _| crate::contracts::AiSessionDeleteOutcome::HiddenLocally,
    )?;
    assert_eq!(
        ai_scanner::apply_staged_ai_sessions(&mut reader, snap.deletion_epoch, &batch)?,
        0
    );
    for table in ["ai_sessions", "ai_sessions_fts"] {
        let count: i64 = reader.query_row(
            &format!("SELECT count(*) FROM {table} WHERE id = 'claude:test'"),
            [],
            |row| row.get(0),
        )?;
        assert_eq!(count, 0);
    }
    fs::rename(home.join("trashed"), file)?;
    assert!(ai_scanner::scan_ai_sessions(&mut reader, home)? > 0);
    Ok(())
}
