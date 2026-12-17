use super::{
    detect_executable_three_state, find_executable_in_path, merge_fallback_paths, parse_null_env,
    parse_nvm_semver, with_pathext_extension, EnvService,
};
use std::path::Path;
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
    let first = std::env::temp_dir().join("aiter-first");
    let second = std::env::temp_dir().join("aiter-second");
    let paths = std::env::join_paths([&first, &second, &first]).unwrap_or_default();
    let merged = merge_fallback_paths(&paths.to_string_lossy());
    let parts: Vec<_> = std::env::split_paths(&merged).collect();
    assert_eq!(parts.first(), Some(&first));
    assert_eq!(parts.iter().filter(|p| **p == first).count(), 1);
}

#[cfg(windows)]
#[test]
fn windows_reads_native_path_without_invoking_a_login_shell() {
    let inherited = std::env::var("PATH").unwrap_or_default();
    let expected = crate::services::windows_path::refresh_native_path(&inherited);
    for shell in ["cmd.exe", "powershell.exe", "pwsh.exe"] {
        let env = super::probe_blocking(Some(shell));
        assert_eq!(env.source, crate::contracts::EnvProbeSource::Process);
        assert_eq!(env.native_path, expected);
        assert_eq!(
            env.env_map.get("PATH"),
            Some(&merge_fallback_paths(&expected))
        );
        assert_eq!(
            env.env_map
                .keys()
                .filter(|key| key.eq_ignore_ascii_case("PATH"))
                .count(),
            1
        );
    }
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
    let in_native = native_dir.join(if cfg!(windows) {
        "claude.cmd"
    } else {
        "claude"
    });
    let in_extra = extra_dir.join(if cfg!(windows) { "agy.exe" } else { "agy" });
    let _ = fs::write(&in_native, "#!/bin/sh\n");
    let _ = fs::write(&in_extra, "#!/bin/sh\n");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&in_native, fs::Permissions::from_mode(0o755));
        let _ = fs::set_permissions(&in_extra, fs::Permissions::from_mode(0o755));
    }

    let native_path = native_dir.to_string_lossy().to_string();
    let expanded_path = std::env::join_paths([&native_dir, &extra_dir]).unwrap_or_default();
    let expanded_path = expanded_path.to_string_lossy();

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

#[test]
fn get_fast_or_fallback_does_not_block_while_probe_in_flight() {
    let service = EnvService::new();
    if let Ok(mut guard) = service.state.0.lock() {
        guard.in_flight = true;
        guard.cached = None;
    }
    let started = std::time::Instant::now();
    let resolved = service.get_fast_or_fallback();
    assert!(started.elapsed() < std::time::Duration::from_millis(200));
    assert_eq!(resolved.source, crate::contracts::EnvProbeSource::Fallback);
    assert!(resolved.env_map.contains_key("PATH"));
}

#[test]
#[cfg(windows)]
fn locate_existing_rejects_documents_and_extensionless_shims() -> std::io::Result<()> {
    let root = tempfile::tempdir()?;
    for name in ["notes.txt", "opencode"] {
        let file = root.path().join(name);
        std::fs::write(&file, "")?;
        assert!(!detect_executable_three_state(&file.to_string_lossy(), "", "").installed);
    }
    Ok(())
}

#[test]
fn with_pathext_extension_lowercases_uppercase_pathext() {
    let path = Path::new(r"C:\Users\foo\AppData\Roaming\npm\agy");
    assert_eq!(
        with_pathext_extension(path, ".CMD"),
        Path::new(r"C:\Users\foo\AppData\Roaming\npm\agy.cmd")
    );
    assert_eq!(
        with_pathext_extension(path, "EXE"),
        Path::new(r"C:\Users\foo\AppData\Roaming\npm\agy.exe")
    );
}

#[test]
fn windows_default_shell_rejects_posix_shell_env_and_prefers_interactive_shell() {
    use crate::services::platform::resolve_default_shell_for_platform;
    use std::path::PathBuf;

    let resolved_posix_rejected = resolve_default_shell_for_platform(
        true,
        None,
        None,
        Some("/usr/bin/bash"),
        Some(r"C:\Windows\System32\cmd.exe"),
        |_| true,
    );
    assert_eq!(resolved_posix_rejected, r"C:\Windows\System32\cmd.exe");

    let resolved_missing_rejected = resolve_default_shell_for_platform(
        true,
        None,
        None,
        Some(r"C:\missing\bash.exe"),
        None,
        |_| false,
    );
    assert_eq!(resolved_missing_rejected, "cmd.exe");

    let resolved_interactive = resolve_default_shell_for_platform(
        true,
        None,
        Some(PathBuf::from(r"C:\Program Files\Git\bin\bash.exe")),
        Some("/usr/bin/bash"),
        Some(r"C:\Windows\System32\cmd.exe"),
        |_| true,
    );
    assert_eq!(resolved_interactive, r"C:\Program Files\Git\bin\bash.exe");
}
