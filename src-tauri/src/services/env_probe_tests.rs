use super::{find_executable_in_path, merge_fallback_paths, parse_null_env, EnvService};

#[test]
fn parses_null_env_and_strips_ephemeral_keys() {
    let raw = b"PATH=/usr/local/bin:/usr/bin\0SHLVL=3\0PWD=/tmp\0OLDPWD=/\0_=env\0FOO=bar=baz\0";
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
    assert!(!summary.shell.is_empty());
    assert!(summary.path_entries > 0);
    let env = service.get_or_probe();
    let path_env = env.env_map.get("PATH").map_or("", String::as_str);
    assert!(
        find_executable_in_path("zsh", path_env).is_some()
            || find_executable_in_path("sh", path_env).is_some()
    );
}
