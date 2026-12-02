use super::*;
use crate::contracts::SshHostRole;
use crate::services::platform::secret_store::InMemorySecretStore;

#[test]
fn parses_ssh_config_skips_wildcards_and_reads_fields() {
    let sample = r#"
# global comment
Host *
  ServerAliveInterval 30

Host prod-api prod-alias
  HostName 10.20.30.40
  User deploy
  Port=2222
  IdentityFile "~/.ssh/id_ed25519"
  ProxyJump bastion

Host bastion
  HostName jump.internal
  User ops
"#;
    let parsed = parse_ssh_config_str(sample);
    assert_eq!(parsed.len(), 3);
    assert_eq!(parsed[0].id, "ssh-config:prod-api");
    assert_eq!(parsed[0].host, "10.20.30.40");
    assert_eq!(parsed[0].username, "deploy");
    assert_eq!(parsed[0].port, 2222);
    assert_eq!(
        parsed[0].private_key_path.as_deref(),
        Some("~/.ssh/id_ed25519")
    );
    assert_eq!(
        parsed[0].jump_host_id.as_deref(),
        Some("ssh-config:bastion")
    );
    assert_eq!(parsed[0].auth_method, SshAuthMethod::PrivateKey);
    assert_eq!(parsed[2].auth_method, SshAuthMethod::Agent);
}

#[test]
fn crud_stores_zero_plaintext_secrets_and_cleans_up_secret_store() -> Result<(), AppError> {
    let dir = std::env::temp_dir().join(format!("aiter_ssh_svc_{}", Uuid::new_v4()));
    let secrets = Arc::new(InMemorySecretStore::default());
    let svc = SshHostService::new(dir.clone(), secrets.clone());

    let saved = svc.save_host(SshHostSaveRequest {
        host: SshHostConfig {
            id: String::new(),
            name: "Staging Box".to_string(),
            group: Some("Backend".to_string()),
            host: "staging.example.com".to_string(),
            port: 2222,
            username: "ubuntu".to_string(),
            auth_method: SshAuthMethod::Password,
            private_key_path: None,
            secret_ref_id: None,
            jump_host_id: None,
            default_remote_dir: Some("/srv/app".to_string()),
            env_tag: Some(crate::contracts::SshEnvTag::Staging),
            env: None,
            source: SshHostSource::Aiter,
            role: SshHostRole::Server,
            role_override: None,
            pinned_project_roots: Vec::new(),
            workbench_visible: true,
            last_connected_at_ms: None,
        },
        secret_value: Some("top-secret-password".to_string()),
        clear_secret: false,
    })?;

    let ref_id = saved.secret_ref_id.clone().unwrap_or_default();
    assert_ne!(ref_id, "");
    assert_eq!(
        secrets.get_secret(&ref_id)?.as_deref(),
        Some("top-secret-password")
    );

    let disk_raw = fs::read_to_string(dir.join(SSH_HOSTS_FILE))
        .map_err(|err| AppError::new(ErrorCode::FsError, err.to_string()))?;
    assert!(!disk_raw.contains("top-secret-password"));
    assert!(disk_raw.contains(&ref_id));

    let inv = svc.build_terminal_command_args(&saved.id, None, None)?;
    assert!(!inv.extra_env.contains_key("AITER_ASKPASS_VALUE"));
    let ep = inv
        .extra_env
        .get("AITER_ASKPASS_ENDPOINT")
        .cloned()
        .unwrap_or_default();
    let tok = inv
        .extra_env
        .get("AITER_ASKPASS_TOKEN")
        .cloned()
        .unwrap_or_default();
    assert!(!tok.is_empty() && !tok.contains("top-secret-password"));
    assert_eq!(
        crate::services::ssh_askpass::redeem_askpass_endpoint(&ep, &tok).as_deref(),
        Some("top-secret-password")
    );
    assert_eq!(
        crate::services::ssh_askpass::redeem_askpass_endpoint(&ep, &tok),
        None
    );
    assert!(inv.args.contains(&"2222".to_string()));
    assert!(inv.args.contains(&"ubuntu@staging.example.com".to_string()));

    svc.delete_host(&saved.id)?;
    assert_eq!(secrets.get_secret(&ref_id)?, None);
    let _ = fs::remove_dir_all(&dir);
    Ok(())
}

#[test]
fn detects_jump_host_cycles() -> Result<(), AppError> {
    let dir = std::env::temp_dir().join(format!("aiter_ssh_cycle_{}", Uuid::new_v4()));
    let secrets = Arc::new(InMemorySecretStore::default());
    let svc = SshHostService::new(dir.clone(), secrets);
    let a = svc.save_host(SshHostSaveRequest {
        host: SshHostConfig {
            id: "host-a".to_string(),
            name: "A".to_string(),
            group: None,
            host: "a.local".to_string(),
            port: 22,
            username: "root".to_string(),
            auth_method: SshAuthMethod::Agent,
            private_key_path: None,
            secret_ref_id: None,
            jump_host_id: Some("host-b".to_string()),
            default_remote_dir: None,
            env_tag: None,
            env: None,
            source: SshHostSource::Aiter,
            role: SshHostRole::Server,
            role_override: None,
            pinned_project_roots: Vec::new(),
            workbench_visible: true,
            last_connected_at_ms: None,
        },
        secret_value: None,
        clear_secret: false,
    })?;
    svc.save_host(SshHostSaveRequest {
        host: SshHostConfig {
            id: "host-b".to_string(),
            name: "B".to_string(),
            group: None,
            host: "b.local".to_string(),
            port: 22,
            username: "root".to_string(),
            auth_method: SshAuthMethod::Agent,
            private_key_path: None,
            secret_ref_id: None,
            jump_host_id: Some(a.id.clone()),
            default_remote_dir: None,
            env_tag: None,
            env: None,
            source: SshHostSource::Aiter,
            role: SshHostRole::Server,
            role_override: None,
            pinned_project_roots: Vec::new(),
            workbench_visible: true,
            last_connected_at_ms: None,
        },
        secret_value: None,
        clear_secret: false,
    })?;

    assert!(svc
        .build_invocation(&a.id, SshInvocationMode::InteractivePty, None, None, None)
        .is_err());
    let _ = fs::remove_dir_all(&dir);
    Ok(())
}

#[test]
fn classifies_git_hosting_ssh_banners_and_strips_internal_probe_tokens() {
    let gitee_err = "Invaild command: 'printf '__AITER_SSH_OK__:%s' \"$(uname -srm 2>/dev/null || echo remote)\"' You appear to be using ssh to clone a git:// URL.";
    let (ok_gitee, msg_gitee, banner_gitee) =
        classify_ssh_probe_output(false, Some(128), "", gitee_err);
    assert!(ok_gitee);
    assert_eq!(msg_gitee, "Git SSH");
    assert_eq!(banner_gitee.as_deref(), Some("Git SSH"));

    let gh_err =
        "Hi dev! You've successfully authenticated, but GitHub does not provide shell access.";
    let (ok_gh, _, banner_gh) = classify_ssh_probe_output(false, Some(1), "", gh_err);
    assert!(ok_gh);
    assert_eq!(banner_gh.as_deref(), Some("Git SSH"));

    let denied = "Warning: Permanently added '10.0.0.8' (ED25519) to the list of known hosts.\nPermission denied (publickey).";
    let (ok_denied, msg_denied, _) = classify_ssh_probe_output(false, Some(255), "", denied);
    assert!(!ok_denied);
    assert_eq!(msg_denied, "Permission denied (publickey).");

    let leaked = "custom-shell: unknown cmd printf '__AITER_SSH_OK__:%s'";
    let (ok_leak, msg_leak, _) = classify_ssh_probe_output(false, Some(1), "", leaked);
    assert!(!ok_leak);
    assert!(!msg_leak.contains("__AITER_SSH_OK__"));

    let sftp_err = "This service allows sftp connections only.";
    let (ok_sftp, _, banner_sftp) = classify_ssh_probe_output(false, Some(1), "", sftp_err);
    assert!(ok_sftp);
    assert_eq!(banner_sftp.as_deref(), Some("SFTP Only"));
}

#[test]
fn infers_four_ssh_roles_and_scopes_hosts_by_project() -> Result<(), AppError> {
    let sample = r"
Host github-work
  HostName github.com
  User git

Host corp-gitlab
  HostName 10.168.80.106
  User git

Host jump-box
  HostName 10.0.0.1
  User ops
  RequestTTY no

Host sftp-vault
  HostName files.example.com
  User transfer
  RemoteCommand internal-sftp

Host app-prod
  HostName 10.0.1.9
  User ubuntu
  ProxyJump jump-box
";
    let parsed = parse_ssh_config_str(sample);
    assert_eq!(parsed.len(), 5);
    assert_eq!(parsed[0].role, SshHostRole::GitIdentity);
    assert_eq!(parsed[1].role, SshHostRole::GitIdentity);
    assert_eq!(parsed[2].role, SshHostRole::Bastion);
    assert_eq!(parsed[3].role, SshHostRole::SftpOnly);
    assert_eq!(parsed[4].role, SshHostRole::Server);

    let proj_dir = std::env::temp_dir().join(format!("aiter_ssh_proj_{}", Uuid::new_v4()));
    fs::create_dir_all(proj_dir.join(".git"))
        .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    fs::write(
        proj_dir.join(".git/config"),
        "[remote \"origin\"]\n\turl = git@github-work:org/repo.git\n",
    )
    .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    fs::write(
        proj_dir.join(".env.deploy"),
        "DEPLOY_HOST=deploy@10.0.2.55:2222\nSSH_HOST=-oProxyCommand=evil\n",
    )
    .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;

    let proj_str = proj_dir.to_string_lossy().to_string();
    let discovered = discover_project_ssh_hosts(&proj_str, &parsed)?;
    assert_eq!(discovered.len(), 1);
    assert_eq!(discovered[0].id, "ssh-config:github-work");
    assert_eq!(discovered[0].role, SshHostRole::GitIdentity);

    fs::write(
        proj_dir.join(".env.deploy"),
        "DEPLOY_HOST=deploy@10.0.2.55:2222\n",
    )
    .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    let discovered2 = discover_project_ssh_hosts(&proj_str, &parsed)?;
    assert_eq!(discovered2.len(), 2);
    assert_eq!(discovered2[1].host, "10.0.2.55");
    assert_eq!(discovered2[1].port, 2222);
    assert_eq!(discovered2[1].username, "deploy");
    assert_eq!(discovered2[1].role, SshHostRole::Server);

    let _ = fs::remove_dir_all(&proj_dir);
    Ok(())
}
