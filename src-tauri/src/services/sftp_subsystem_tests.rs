use super::*;

#[test]
fn parses_openssh_sftp_ls_output_with_full_and_relative_entries() {
    let sample = "sftp> ls -1ap \"/srv/app\"\n/srv/app/.\n/srv/app/..\n/srv/app/.env\n/srv/app/conf/\n/srv/app/nginx.conf\n";
    let hidden_off = parse_sftp_ls_output(sample, "/srv/app", "", false);
    assert_eq!(hidden_off.len(), 2);
    assert_eq!(hidden_off[0].name, "conf");
    assert!(hidden_off[0].is_dir);
    assert_eq!(hidden_off[1].name, "nginx.conf");
    assert!(!hidden_off[1].is_dir);

    let hidden_on = parse_sftp_ls_output(sample, "/srv/app", "sub", true);
    assert_eq!(hidden_on.len(), 3);
    assert_eq!(hidden_on[1].rel_path, "sub/.env");
}

#[test]
fn quotes_sftp_batch_paths_escapes_globs_and_rejects_control_chars() {
    assert_eq!(
        sftp_batch_quote_literal("/srv/my \"dir\"/a\\b")
            .ok()
            .as_deref(),
        Some("\"/srv/my \\\"dir\\\"/a\\\\b\"")
    );
    assert_eq!(
        sftp_batch_quote_glob_safe("/srv/app/[id]/page-?.tsx*")
            .ok()
            .as_deref(),
        Some("\"/srv/app/\\[id\\]/page-\\?.tsx\\*\"")
    );
    assert!(sftp_batch_quote("/srv/bad\npath").is_err());
}

#[test]
fn build_remote_temp_image_path_sanitizes_filename() -> Result<(), AppError> {
    assert_eq!(
        build_remote_temp_image_path(Path::new("/tmp/.aiter/clip-123.png"))?,
        "/tmp/aiter-paste-clip-123.png"
    );
    assert_eq!(
        build_remote_temp_image_path(Path::new("/tmp/..weird name?.png"))?,
        "/tmp/aiter-paste-weird_name_.png"
    );
    assert_eq!(
        build_remote_temp_image_path(Path::new("/tmp/..."))?,
        "/tmp/aiter-paste-paste.png"
    );
    assert!(build_remote_temp_image_path(Path::new("/")).is_err());
    Ok(())
}

#[test]
fn normalizes_windows_local_paths_for_sftp_batch_without_backslash_doubling() -> Result<(), AppError>
{
    let win_space_glob = normalize_sftp_local_path(r"C:\Users\alice\my file [1].txt", true);
    assert_eq!(win_space_glob, "C:/Users/alice/my file [1].txt");
    assert_eq!(
        sftp_batch_quote_glob_safe(&win_space_glob)?,
        "\"C:/Users/alice/my file \\[1\\].txt\""
    );
    assert_eq!(
        sftp_batch_quote_local_path(r"\\?\D:\docs\shot.png")?,
        "\"D:/docs/shot.png\""
    );
    Ok(())
}
