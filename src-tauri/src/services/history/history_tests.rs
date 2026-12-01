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
