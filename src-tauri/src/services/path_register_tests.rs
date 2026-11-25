use std::fs;
use std::path::PathBuf;

use uuid::Uuid;

use super::{apply_path_register, plan_path_register, undo_path_register};

fn temp_home(tag: &str) -> (PathBuf, PathBuf) {
    let root = std::env::temp_dir().join(format!("aiter-path-reg-{tag}-{}", Uuid::new_v4()));
    let home = root.join("home");
    let bin_dir = root.join("custom bin/tools");
    let _ = fs::create_dir_all(&home);
    let _ = fs::create_dir_all(&bin_dir);
    (root, home)
}

#[test]
fn plans_applies_idempotently_and_undoes_zsh_path_registration() {
    let (root, home) = temp_home("zsh");
    let bin_dir = root.join("custom bin/tools");
    let bin_str = bin_dir.to_string_lossy().to_string();
    let zshrc = home.join(".zshrc");
    let _ = fs::write(&zshrc, "export EDITOR=nvim\n");

    let plan = plan_path_register(&bin_str, "/bin/zsh", &home);
    assert!(plan.as_ref().is_ok_and(|p| {
        !p.already_registered && !p.can_undo && p.snippet.contains("# >>> Aiter managed PATH >>>")
    }));

    let applied = apply_path_register(&bin_str, "/bin/zsh", &home);
    assert!(applied.as_ref().is_ok_and(|r| r.applied && r.can_undo));
    let content = fs::read_to_string(&zshrc).unwrap_or_default();
    assert!(content.contains("export EDITOR=nvim"));
    assert!(content.contains("# >>> Aiter managed PATH >>>"));
    assert!(content.contains("custom bin/tools"));

    let plan_after = plan_path_register(&bin_str, "/bin/zsh", &home);
    assert!(plan_after
        .as_ref()
        .is_ok_and(|p| p.already_registered && p.can_undo));

    let applied_again = apply_path_register(&bin_str, "/bin/zsh", &home);
    assert!(applied_again.as_ref().is_ok_and(|r| !r.applied));

    let undone = undo_path_register("/bin/zsh", &home);
    assert!(undone.as_ref().is_ok_and(|r| r.applied && !r.can_undo));
    assert_eq!(
        fs::read_to_string(&zshrc).unwrap_or_default(),
        "export EDITOR=nvim\n"
    );

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn supports_fish_config_and_rejects_nonexistent_dir() {
    let (root, home) = temp_home("fish");
    let missing = root.join("does-not-exist");
    assert!(
        plan_path_register(&missing.to_string_lossy(), "/opt/homebrew/bin/fish", &home).is_err()
    );

    let bin_dir = root.join("custom bin/tools");
    let bin_str = bin_dir.to_string_lossy().to_string();
    let res = apply_path_register(&bin_str, "/opt/homebrew/bin/fish", &home);
    assert!(res.as_ref().is_ok_and(|r| r.applied));
    let fish_cfg = fs::read_to_string(home.join(".config/fish/config.fish")).unwrap_or_default();
    assert!(fish_cfg.contains("set -gx PATH "));

    let _ = fs::remove_dir_all(&root);
}
