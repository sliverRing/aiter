use std::fs;

use uuid::Uuid;

use crate::contracts::{
    LayoutDirection, ProjectLastLayout, SavedTabLayout, SavedWindowEntry, SplitLayoutNode,
    WorkspaceKind,
};

use super::*;

fn sample_layout(preset: &str, extra_split: bool, tail: Vec<String>) -> ProjectLastLayout {
    let leaf1 = SplitLayoutNode::Leaf {
        preset_id: Some(preset.to_string()),
        title: Some(preset.to_string()),
        custom_title: false,
        live_cwd: Some("/repo/app".to_string()),
        worktree_root: None,
        worktree_branch: None,
        ai_session_id: Some("sess-1".to_string()),
        ghost_tail_lines: tail,
        workbench_state: None,
    };
    let root = if extra_split {
        SplitLayoutNode::Split {
            direction: LayoutDirection::Horizontal,
            ratio: 0.5,
            first: Box::new(leaf1),
            second: Box::new(SplitLayoutNode::Leaf {
                preset_id: Some("shell".to_string()),
                title: Some("Shell".to_string()),
                custom_title: false,
                live_cwd: Some("/repo/app/src".to_string()),
                worktree_root: None,
                worktree_branch: None,
                ai_session_id: None,
                ghost_tail_lines: vec![],
                workbench_state: None,
            }),
        }
    } else {
        leaf1
    };
    ProjectLastLayout {
        active_tab_id: Some("t1".to_string()),
        tabs: vec![SavedTabLayout {
            id: "t1".to_string(),
            title: "Main".to_string(),
            root,
            custom_title: true,
            focused_leaf_index: Some(0),
            zoomed_leaf_index: None,
        }],
    }
}

#[test]
fn rolling_snapshots_trim_unpinned_to_20_preserve_pinned_and_redact() {
    let dir = std::env::temp_dir().join(format!("aiter-hist-snap-{}", Uuid::new_v4()));
    let svc_res = HistoryService::new(dir.clone());
    assert!(svc_res.is_ok());
    let Ok(svc) = svc_res else {
        return;
    };

    let pinned = svc.save_snapshot(
        "/repo/app",
        Some("Release"),
        true,
        &sample_layout(
            "claude",
            false,
            vec!["export API_KEY=secret999".to_string()],
        ),
    );
    assert!(pinned.is_ok());

    for i in 0..24 {
        let mut layout = sample_layout(&format!("tool-{i}"), i % 2 == 0, vec!["ok".to_string()]);
        layout.tabs[0].title = format!("Tab-{i}");
        let res = svc.save_snapshot("/repo/app", None, false, &layout);
        assert!(res.is_ok());
    }

    let dup_layout = sample_layout("tool-23", false, vec!["Bearer abcdefghij".to_string()]);
    let mut dup_with_same_title = dup_layout;
    dup_with_same_title.tabs[0].title = "Tab-23".to_string();
    let count_before = svc
        .list_snapshots("/repo/app")
        .map(|v| v.len())
        .unwrap_or(0);
    assert!(svc
        .save_snapshot("/repo/app", None, false, &dup_with_same_title)
        .is_ok());

    let listed = svc.list_snapshots("/repo/app").unwrap_or_default();
    assert_eq!(listed.len(), count_before);
    assert_eq!(listed.len(), 21);
    let pinned_found = listed.iter().find(|s| s.pinned);
    assert!(pinned_found.is_some());
    if let Some(p) = pinned_found {
        let raw_json = serde_json::to_string(&p.layout).unwrap_or_default();
        assert!(!raw_json.contains("secret999"));
        assert!(raw_json.contains("API_KEY=[REDACTED]"));
    }

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn named_layout_templates_strip_ghost_tail_and_scope_by_project() {
    let dir = std::env::temp_dir().join(format!("aiter-hist-tpl-{}", Uuid::new_v4()));
    let svc_res = HistoryService::new(dir.clone());
    assert!(svc_res.is_ok());
    let Ok(svc) = svc_res else {
        return;
    };

    let layout = sample_layout("codex", true, vec!["tail output".to_string()]);
    let saved_global = svc.save_layout_template("Global Trio", None, &layout);
    let saved_a = svc.save_layout_template("Proj A", Some("/repo/a"), &layout);
    let saved_b = svc.save_layout_template("Proj B", Some("/repo/b"), &layout);
    assert!(saved_global.is_ok() && saved_a.is_ok() && saved_b.is_ok());

    if let Ok(tpl) = saved_global {
        let json = serde_json::to_string(&tpl.layout).unwrap_or_default();
        assert!(!json.contains("tail output"));
    }

    let for_a = svc
        .list_layout_templates(Some("/repo/a"))
        .unwrap_or_default();
    let names_a: Vec<&str> = for_a.iter().map(|t| t.name.as_str()).collect();
    assert!(names_a.contains(&"Global Trio"));
    assert!(names_a.contains(&"Proj A"));
    assert!(!names_a.contains(&"Proj B"));

    let _ = fs::remove_dir_all(&dir);
}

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
