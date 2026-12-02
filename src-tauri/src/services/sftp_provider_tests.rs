use super::*;

#[test]
fn resolves_remote_paths_and_blocks_traversal() -> Result<(), AppError> {
    assert_eq!(resolve_remote_path("/srv/app", "")?, "/srv/app");
    assert_eq!(
        resolve_remote_path("/srv/app/", "./src/main.rs")?,
        "/srv/app/src/main.rs"
    );
    assert_eq!(resolve_remote_path("/", "etc/hosts")?, "/etc/hosts");
    assert!(resolve_remote_path("/srv/app", "../../etc/passwd").is_err());
    assert!(resolve_remote_path("/srv/app", "/etc/passwd").is_err());
    assert!(resolve_remote_path("/srv/app", "bad\0file").is_err());
    Ok(())
}

#[test]
fn parses_ls_output_and_host_stats() {
    let ls = ".env\nsrc/\nREADME.md\ndist/\n";
    let filtered = parse_ls_output(ls, "app", false);
    assert_eq!(filtered.len(), 3);
    assert!(filtered[0].is_dir);
    assert_eq!(filtered[0].name, "dist");
    assert_eq!(filtered[2].rel_path, "app/README.md");

    let with_hidden = parse_ls_output(ls, "", true);
    assert_eq!(with_hidden.len(), 4);
    assert!(with_hidden.iter().any(|n| n.name == ".env" && n.is_ignored));

    let stats_raw = "\
LOAD:0.42 0.35 0.28 1/312 19402
MEM:MemTotal:=16384000;MemAvailable:=8192000;
DISK:/dev/vda1 41287680 18432000 20755680 47% /
CPU:cpu  100 0 50 850 0 0 0 0 0 0
";
    let stats = parse_host_stats_output(stats_raw);
    assert_eq!(stats.load_avg.as_deref(), Some("0.42"));
    assert_eq!(stats.mem_total_mb, Some(16000));
    assert_eq!(stats.mem_used_mb, Some(8000));
    assert_eq!(stats.disk_used_percent, Some(47));
    assert_eq!(stats.cpu_percent, Some(15.0));
}

#[cfg(not(unix))]
#[test]
fn non_unix_liveness_tracks_recent_transport_activity() {
    let dir = std::env::temp_dir().join(format!("aiter_sftp_live_{}", Uuid::new_v4()));
    let svc = Arc::new(SshHostService::new(
        dir.clone(),
        Arc::new(crate::services::platform::secret_store::InMemorySecretStore::default()),
    ));
    let provider = SftpFsProvider::new("h1".to_string(), "/", svc, None);
    assert!(!provider.has_live_control_socket());
    provider.record_live_state(true);
    assert!(provider.has_live_control_socket());
    provider.record_live_state(false);
    assert!(!provider.has_live_control_socket());
    let _ = fs::remove_dir_all(&dir);
}
