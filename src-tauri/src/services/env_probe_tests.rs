use super::{
    detect_executable_three_state, find_executable_in_path, merge_fallback_paths, parse_null_env,
    parse_nvm_semver, EnvService,
};
use crate::contracts::DetectStatus;

#[test]
fn parses_null_env_and_strips_ephemeral_keys_and_shell_banner_noise() {
    let raw = b"Welcome to zsh\n__AITER_ENV_BEGIN__\0PATH=/usr/local/bin:/usr/bin\0SHLVL=3\0PWD=/tmp\0OLDPWD=/\0_=env\0FOO=bar=baz\0__AITER_ENV_END__\0trailing=ignore\0";
    let parsed = parse_null_env(raw);
    assert_eq!(
        parsed.get("PATH").map(String::as_str),
        Some("/usr/local/bin:/usr/bin")
    );
    assert_eq!(parsed.get("FOO").map(String::as_str), Some("bar=baz"));
    assert!(!parsed.contains_key("SHLVL"));
    assert!(!parsed.contains_key("PWD"));
    assert!(!parsed.contains_key("OLDPWD"));
    assert!(!parsed.contains_key("_"));
    assert!(!parsed.contains_key("trailing"));
}

#[test]
fn sorts_nvm_versions_by_numeric_semver() {
    let mut raw = vec!["v9.11.2", "v22.11.0", "v20.18.1", "v18.20.4"];
    raw.sort_by_key(|v| std::cmp::Reverse(parse_nvm_semver(v)));
    assert_eq!(raw, vec!["v22.11.0", "v20.18.1", "v18.20.4", "v9.11.2"]);
}

#[test]
fn merge_fallback_paths_preserves_existing_order_and_dedups() {
    let merged = merge_fallback_paths("/usr/local/bin:/usr/bin:/usr/local/bin");
    let parts: Vec<&str> = merged.split(':').collect();
    assert_eq!(parts.first().copied(), Some("/usr/local/bin"));
    assert_eq!(parts.iter().filter(|&&p| p == "/usr/local/bin").count(), 1);
}

#[test]
fn probes_real_login_shell_environment() {
    let service = EnvService::new();
    let summary = service.summary();
    eprintln!("EnvSummary: {summary:?}");
    assert_ne!(summary.shell, "");
    assert!(summary.path_entries > 0);
    let env = service.get_or_probe();
    let path_env = env.env_map.get("PATH").map_or("", String::as_str);
    assert!(
        find_executable_in_path("zsh", path_env).is_some()
            || find_executable_in_path("sh", path_env).is_some()
            || find_executable_in_path("cmd", path_env).is_some()
    );
}

#[test]
fn detects_executable_across_in_path_outside_path_and_not_installed() {
    use std::fs;
    use uuid::Uuid;

    let root = std::env::temp_dir().join(format!("aiter-3state-{}", Uuid::new_v4()));
    let native_dir = root.join("native");
    let extra_dir = root.join("extra");
    let _ = fs::create_dir_all(&native_dir);
    let _ = fs::create_dir_all(&extra_dir);
    let in_native = native_dir.join("claude");
    let in_extra = extra_dir.join("agy");
    let _ = fs::write(&in_native, "#!/bin/sh\n");
    let _ = fs::write(&in_extra, "#!/bin/sh\n");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&in_native, fs::Permissions::from_mode(0o755));
        let _ = fs::set_permissions(&in_extra, fs::Permissions::from_mode(0o755));
    }

    let native_path = native_dir.to_string_lossy().to_string();
    let expanded_path = format!("{native_path}:{}", extra_dir.to_string_lossy());

    let r1 = detect_executable_three_state("claude", &native_path, &expanded_path);
    assert_eq!(r1.status, DetectStatus::InPath);
    assert!(r1.installed);
    assert_eq!(r1.missing_path_dir, None);

    let r2 = detect_executable_three_state("agy", &native_path, &expanded_path);
    assert_eq!(r2.status, DetectStatus::FoundOutsidePath);
    assert!(r2.installed);
    assert_eq!(
        r2.missing_path_dir.as_deref(),
        Some(extra_dir.to_string_lossy().as_ref())
    );

    let r3 = detect_executable_three_state("missing-cli", &native_path, &expanded_path);
    assert_eq!(r3.status, DetectStatus::NotInstalled);
    assert!(!r3.installed);
    assert_eq!(r3.bin_path, None);

    let abs_res = detect_executable_three_state(
        in_extra.to_string_lossy().as_ref(),
        &native_path,
        &expanded_path,
    );
    assert_eq!(abs_res.status, DetectStatus::FoundOutsidePath);
    assert_eq!(
        abs_res.bin_path.as_deref(),
        Some(in_extra.to_string_lossy().as_ref())
    );

    let _ = fs::remove_dir_all(&root);
}
