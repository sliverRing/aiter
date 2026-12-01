use std::fs;
use std::path::{Path, PathBuf};

use uuid::Uuid;

use super::{
    apply_path_register, apply_path_register_with_zdotdir, plan_path_register,
    plan_path_register_with_zdotdir, registered_dirs_with_zdotdir, resolve_user_zdotdir,
    undo_path_register, undo_path_register_with_zdotdir,
};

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

    let undone = undo_path_register(&bin_str, "/bin/zsh", &home);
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

#[test]
fn undo_preserves_subsequent_edits_and_other_registrations(
) -> Result<(), Box<dyn std::error::Error>> {
    let root = tempfile::tempdir()?;
    let home = root.path();
    let first = home.join("first");
    let second = home.join("second");
    fs::create_dir(&first)?;
    fs::create_dir(&second)?;
    let rc = home.join(".zshrc");
    let original = "export BEFORE=1  \n\n";
    let later = "export AFTER=2  \n";
    fs::write(&rc, original)?;
    apply_path_register(&first.to_string_lossy(), "zsh", home)?;
    let mut content = fs::read_to_string(&rc)?;
    content.push_str(later);
    fs::write(&rc, content)?;
    apply_path_register(&second.to_string_lossy(), "zsh", home)?;
    // Remove the first directory after its executable has already been uninstalled.
    fs::remove_dir(&first)?;
    assert!(plan_path_register(&first.to_string_lossy(), "zsh", home)?.can_undo);
    undo_path_register(&first.to_string_lossy(), "zsh", home)?;
    let after = fs::read_to_string(&rc)?;
    assert!(after.contains(later) && after.contains(second.to_string_lossy().as_ref()));
    assert_eq!(
        super::registered_dirs("zsh", home)?,
        vec![second.display().to_string()]
    );
    undo_path_register(&second.to_string_lossy(), "zsh", home)?;
    assert_eq!(fs::read_to_string(rc)?, format!("{original}{later}"));
    Ok(())
}

#[test]
fn unreadable_shell_text_is_never_used_as_an_empty_file() -> Result<(), Box<dyn std::error::Error>>
{
    let root = tempfile::tempdir()?;
    let home = root.path();
    let rc = home.join(".zshrc");
    let bytes = b"# caf\xe9\nexport IMPORTANT=1\n";
    fs::write(&rc, bytes)?;
    assert!(plan_path_register(&home.to_string_lossy(), "zsh", home).is_err());
    assert!(apply_path_register(&home.to_string_lossy(), "zsh", home).is_err());
    assert_eq!(fs::read(rc)?, bytes);
    assert!(!home.join(".zshrc.aiter.bak").exists());
    Ok(())
}

#[cfg(unix)]
#[test]
fn preserves_symlink_permissions_and_existing_recovery_file(
) -> Result<(), Box<dyn std::error::Error>> {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let root = tempfile::tempdir()?;
    let home = root.path();
    let real = home.join("shell");
    let rc = home.join(".zshrc");
    let backup = home.join(".zshrc.aiter.bak");
    let original = b"# first\r\nexport VALUE=1  ";
    fs::write(&real, original)?;
    fs::set_permissions(&real, fs::Permissions::from_mode(0o640))?;
    symlink(&real, &rc)?;
    fs::write(&backup, b"existing recovery file")?;
    apply_path_register(&home.to_string_lossy(), "zsh", home)?;
    assert_eq!(fs::read(&backup)?, b"existing recovery file");
    fs::write(&backup, b"edited recovery file")?;
    undo_path_register(&home.to_string_lossy(), "zsh", home)?;
    assert_eq!(fs::read(&backup)?, b"edited recovery file");
    assert_eq!(fs::read(&real)?, original);
    assert_eq!(fs::metadata(&real)?.permissions().mode() & 0o777, 0o640);
    assert_eq!(fs::read_link(rc)?, real);
    Ok(())
}

#[test]
fn zsh_uses_custom_zdotdir_and_skips_aiter_integration_dir(
) -> Result<(), Box<dyn std::error::Error>> {
    use std::collections::HashMap;
    let root = tempfile::tempdir()?;
    let home = root.path().join("home");
    let custom_zdotdir = root.path().join("zsh-config");
    let aiter_si_dir = root.path().join("aiter-si");
    let bin_dir = root.path().join("bin");
    fs::create_dir_all(&home)?;
    fs::create_dir_all(&custom_zdotdir)?;
    fs::create_dir_all(&aiter_si_dir)?;
    fs::create_dir_all(&bin_dir)?;
    fs::write(custom_zdotdir.join(".zshrc"), "# user custom zdotdir\n")?;
    fs::write(
        aiter_si_dir.join(".zshrc"),
        "# Aiter shell integration (.zshrc)\n",
    )?;

    let mut si_only = HashMap::new();
    si_only.insert(
        "ZDOTDIR".to_string(),
        aiter_si_dir.to_string_lossy().to_string(),
    );
    assert_eq!(resolve_user_zdotdir(&si_only), None);

    let mut env_map = HashMap::new();
    env_map.insert(
        "ZDOTDIR".to_string(),
        aiter_si_dir.to_string_lossy().to_string(),
    );
    env_map.insert(
        "AITER_ORIG_ZDOTDIR".to_string(),
        custom_zdotdir.to_string_lossy().to_string(),
    );
    let resolved_zdot = resolve_user_zdotdir(&env_map);
    assert_eq!(resolved_zdot.as_deref(), Some(custom_zdotdir.as_path()));

    let bin = bin_dir.to_string_lossy().to_string();
    let plan = plan_path_register_with_zdotdir(&bin, "/bin/zsh", &home, resolved_zdot.as_deref())?;
    assert_eq!(
        Path::new(&plan.config_path),
        custom_zdotdir.join(".zshrc").as_path()
    );

    let applied =
        apply_path_register_with_zdotdir(&bin, "/bin/zsh", &home, resolved_zdot.as_deref())?;
    assert!(applied.applied);
    assert!(!home.join(".zshrc").exists());
    assert!(fs::read_to_string(custom_zdotdir.join(".zshrc"))?.contains(&bin));
    assert_eq!(
        registered_dirs_with_zdotdir("/bin/zsh", &home, resolved_zdot.as_deref())?,
        vec![bin.clone()]
    );

    let undone =
        undo_path_register_with_zdotdir(&bin, "/bin/zsh", &home, resolved_zdot.as_deref())?;
    assert!(undone.applied);
    assert_eq!(
        fs::read_to_string(custom_zdotdir.join(".zshrc"))?,
        "# user custom zdotdir\n"
    );
    Ok(())
}
