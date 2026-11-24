use super::{
    find_executable_in_path, merge_fallback_paths, parse_null_env, parse_nvm_semver, EnvService,
};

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
    assert!(!summary.shell.is_empty());
    assert!(summary.path_entries > 0);
    let env = service.get_or_probe();
    let path_env = env.env_map.get("PATH").map_or("", String::as_str);
    assert!(
        find_executable_in_path("zsh", path_env).is_some()
            || find_executable_in_path("sh", path_env).is_some()
    );
}
