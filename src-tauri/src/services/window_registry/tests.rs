use super::*;

#[test]
fn re_registration_invalidates_context_only_when_the_project_changes() {
    let registry = WindowRegistry::new_with_main();
    assert!(!registry.register_local_project("main", "/repo/first"));
    assert!(!registry.register_local_project("main", "/repo/first"));
    assert!(registry.register_local_project("main", "/repo/next"));
    assert!(!registry.register_local_project("main", "/repo/next"));
}

#[test]
fn only_open_workspaces_track_window_geometry() {
    let registry = WindowRegistry::new_with_main();
    assert!(!registry.is_open_workspace("main"));
    assert!(!registry.is_open_workspace("unknown"));
    registry.register_local_project("main", "/repo/project");
    assert!(registry.is_open_workspace("main"));
    registry.set_kind("db", WorkspaceKind::DatabaseWorkbench);
    assert!(registry.is_open_workspace("db"));
    registry.set_kind("main", WorkspaceKind::Welcome);
    assert!(!registry.is_open_workspace("main"));
}

#[test]
fn registers_projects_prunes_dead_windows_and_resolves_fs_provider() {
    let reg = WindowRegistry::new_with_main();
    assert_eq!(reg.window_snapshot("main"), (WorkspaceKind::Welcome, None));
    assert_eq!(
        reg.find_live_welcome_window(|lbl| lbl == "main").as_deref(),
        Some("main")
    );

    reg.register_local_project("win-dead", "/repo/one");
    reg.register_local_project("win-live", "/repo/two");
    assert_eq!(
        reg.find_live_project_window("/repo/two", None, |lbl| lbl == "win-live")
            .as_deref(),
        Some("win-live")
    );
    // Dead window entry was pruned atomically during scan
    assert_eq!(
        reg.window_snapshot("win-dead"),
        (WorkspaceKind::Welcome, None)
    );

    let provider = reg.resolve_fs_provider(Some("win-live"), "/repo/two");
    assert!(matches!(provider, Ok(ref p) if p.root() == "/repo/two"));
    assert!(reg
        .resolve_fs_provider(Some("win-live"), "/repo/other")
        .is_err());
    assert!(reg
        .resolve_fs_provider(Some("peek-unbound"), "/repo/two")
        .is_err());
    assert!(reg.resolve_fs_provider(Some("main"), "/repo/two").is_err());
    assert!(reg.resolve_fs_provider(None, "").is_err());

    reg.set_kind("win-live", WorkspaceKind::ScratchHome);
    assert_eq!(
        reg.window_snapshot("win-live"),
        (WorkspaceKind::ScratchHome, None)
    );
}

#[test]
fn tracks_peek_sources_and_orphan_peeks_per_owner() {
    let reg = WindowRegistry::new_with_main();
    reg.register_peek_source("peek-1", "main");
    reg.register_peek_source("peek-2", "main");
    reg.register_peek_source("peek-3", "other");

    let mut orphans = reg.take_orphan_peeks("main");
    orphans.sort();
    assert_eq!(orphans, vec!["peek-1".to_string(), "peek-2".to_string()]);
    assert_eq!(reg.take_peek_source("peek-1"), None);
    assert_eq!(reg.take_peek_source("peek-3").as_deref(), Some("other"));
}

#[test]
fn authorize_project_root_blocks_sibling_dirs_and_allows_verified_worktrees() {
    let base = std::env::temp_dir().join(format!("aiter_winreg_sibling_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    let project = base.join("my-app");
    let sibling_ssh = base.join(".ssh");
    let sibling_other = base.join("other-repo");
    let managed_wt = base.join("my-app-worktrees").join("feat-a");
    let linked_wt = base.join("ext-wt");
    let wt_gitdir = project.join(".git").join("worktrees").join("ext-wt");
    let _ = std::fs::create_dir_all(&wt_gitdir);
    let _ = std::fs::create_dir_all(&sibling_ssh);
    let _ = std::fs::create_dir_all(&sibling_other);
    let _ = std::fs::create_dir_all(&managed_wt);
    let _ = std::fs::create_dir_all(&linked_wt);
    let _ = std::fs::write(
        linked_wt.join(".git"),
        format!("gitdir: {}\n", wt_gitdir.to_string_lossy()),
    );

    let reg = WindowRegistry::new_with_main();
    reg.register_local_project("main", &project.to_string_lossy());

    assert!(reg
        .authorize_project_root("main", &project.to_string_lossy())
        .is_ok());
    assert!(reg
        .authorize_project_root("main", &managed_wt.to_string_lossy())
        .is_ok());
    assert!(reg
        .authorize_project_root("main", &linked_wt.to_string_lossy())
        .is_ok());
    assert!(reg
        .authorize_project_root("main", &sibling_ssh.to_string_lossy())
        .is_err());
    assert!(reg
        .authorize_project_root("main", &sibling_other.to_string_lossy())
        .is_err());

    let _ = std::fs::remove_dir_all(&base);
}
