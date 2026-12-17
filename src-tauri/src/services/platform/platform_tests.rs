use std::fs;
use std::path::PathBuf;

use super::{
    cli_installer::{
        detect_cli_status_in, install_cli_at, render_cli_script, render_finder_document_wflow,
        render_finder_info_plist, uninstall_cli_in, CLI_MARKER,
    },
    encode_query_component, parse_cli_args, parse_open_url, percent_decode_utf8, OpenTarget,
};
use crate::error::AppError;

#[cfg(windows)]
#[test]
fn background_commands_do_not_inherit_the_console() -> std::io::Result<()> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    use windows_sys::Win32::System::Threading::CREATE_NEW_CONSOLE;

    const DRIVER: &str = "AITER_TEST_PRIVATE_CONSOLE";
    const PROBE: &str = "AITER_TEST_CONSOLE_PARENT";
    const ARGS: [&str; 3] = [
        "--exact",
        "services::platform::tests::background_commands_do_not_inherit_the_console",
        "--nocapture",
    ];
    if let Ok(parent) = std::env::var(PROBE) {
        let ids = crate::services::windows_job::console_process_ids()?;
        let shares = ids.iter().any(|pid| pid.to_string() == parent);
        println!("shares parent console: {shares}");
        return Ok(());
    }
    if std::env::var_os(DRIVER).is_none() {
        // Guarantee a console for the positive control, including on a headless Windows runner.
        let output = Command::new(std::env::current_exe()?)
            .args(ARGS)
            .env(DRIVER, "1")
            .creation_flags(CREATE_NEW_CONSOLE)
            .show_window(0)
            .output()?;
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(String::from_utf8_lossy(&output.stdout).contains("private console verified"));
        return Ok(());
    }

    // Check membership directly. Code pages can be reset by the console host.
    let exe = std::env::current_exe()?;
    for (mut command, expected) in [
        (Command::new(&exe), true),
        (super::background_command(&exe), false),
    ] {
        let output = command
            .args(ARGS)
            .env(PROBE, std::process::id().to_string())
            .output()?;
        assert!(output.status.success(), "{output:?}");
        assert!(
            String::from_utf8_lossy(&output.stdout)
                .contains(&format!("shares parent console: {expected}")),
            "{output:?}"
        );
    }
    println!("private console verified");
    Ok(())
}

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("aiter_plat_test_{name}_{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let _ = fs::create_dir_all(&dir);
    dir
}

#[test]
fn decodes_utf8_and_parses_open_urls() {
    let base = temp_dir("urls");
    let cjk_dir = base.join("项目测试");
    let _ = fs::create_dir_all(&cjk_dir);

    assert_eq!(parse_open_url("aiter://scratch"), Some(OpenTarget::Scratch));
    assert_eq!(
        parse_open_url("aiter://scratch?from=cli"),
        Some(OpenTarget::Scratch)
    );
    assert_eq!(
        parse_open_url("aiter://ssh?host=prod-api"),
        Some(OpenTarget::Ssh("prod-api".to_string()))
    );
    assert_eq!(
        parse_open_url("aiter://ssh?host=deploy%40api.example.com"),
        Some(OpenTarget::Ssh("deploy@api.example.com".to_string()))
    );

    let encoded_path = encode_query_component(&cjk_dir.to_string_lossy());
    assert_eq!(
        percent_decode_utf8(&encoded_path),
        cjk_dir.to_string_lossy()
    );
    assert_eq!(
        parse_open_url(&format!("aiter://open?path={encoded_path}")),
        Some(OpenTarget::Project(cjk_dir.clone()))
    );
    assert_eq!(
        parse_open_url(&format!("file://{encoded_path}")),
        Some(OpenTarget::Project(cjk_dir.clone()))
    );
    // A Windows drive requires a slash separating it from the authority.
    let separator = if cfg!(windows) { "/" } else { "" };
    assert_eq!(
        parse_open_url(&format!("file://localhost{separator}{encoded_path}")),
        Some(OpenTarget::Project(cjk_dir.clone()))
    );
    assert_eq!(
        parse_open_url(&format!(
            "file://localhost{separator}{}",
            cjk_dir.to_string_lossy()
        )),
        Some(OpenTarget::Project(cjk_dir.clone()))
    );
    assert_eq!(
        parse_open_url(&format!("file://remote-host{separator}{encoded_path}")),
        None
    );
    assert_eq!(parse_open_url("file:///nonexistent_aiter_xyz_999"), None);

    let _ = fs::remove_dir_all(&base);
}

#[test]
fn queues_multiple_cold_boot_targets_and_rejects_after_boot_consumed() {
    let d1 = temp_dir("boot_q1");
    let d2 = temp_dir("boot_q2");
    let state = super::PlatformState::default();
    assert!(state.enqueue_pending_if_unbooted(vec![
        OpenTarget::Project(d1.clone()),
        OpenTarget::Project(d2.clone()),
        OpenTarget::Project(d1.clone()),
    ]));
    let taken = state.take_pending_and_mark_booted();
    assert_eq!(
        taken,
        vec![
            OpenTarget::Project(d1.clone()),
            OpenTarget::Project(d2.clone())
        ]
    );
    assert!(!state.enqueue_pending_if_unbooted(vec![OpenTarget::Scratch]));
    assert_eq!(
        state.take_pending_and_mark_booted(),
        Vec::<OpenTarget>::new()
    );
    let _ = fs::remove_dir_all(&d1);
    let _ = fs::remove_dir_all(&d2);
}

#[test]
fn parses_cli_args_skipping_macos_psn() {
    let dir = temp_dir("cli_args");
    let args = vec![
        "/Applications/Aiter.app/Contents/MacOS/aiter".to_string(),
        "-psn_0_12345".to_string(),
        "--scratch".to_string(),
        dir.to_string_lossy().to_string(),
    ];
    let parsed = parse_cli_args(&args);
    assert_eq!(
        parsed,
        vec![OpenTarget::Scratch, OpenTarget::Project(dir.clone())]
    );
    let ssh_parsed = parse_cli_args(&[
        "aiter".to_string(),
        "ssh".to_string(),
        "prod-api".to_string(),
    ]);
    assert_eq!(ssh_parsed, vec![OpenTarget::Ssh("prod-api".to_string())]);
    let bare_ssh = parse_cli_args(&["aiter".to_string(), "ssh".to_string()]);
    assert_eq!(bare_ssh, vec![OpenTarget::Ssh(String::new())]);
    assert_eq!(
        parse_open_url("aiter://ssh"),
        Some(OpenTarget::Ssh(String::new()))
    );
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn renders_cli_script_and_finder_workflow_safely() {
    let bundle = PathBuf::from("/Applications/Aiter & Co's.app");
    let script = render_cli_script(&bundle);
    assert!(script.contains("#!/bin/sh"));
    assert!(script.contains(CLI_MARKER));
    assert!(script.contains("open -a \"$APP_TARGET\" \"aiter://scratch\""));
    assert!(script.contains("aiter://ssh?host="));
    assert!(script.contains("Aiter & Co'\\''s.app"));

    let dev_bin = PathBuf::from("/tmp/target/debug/aiter");
    let dev_script = render_cli_script(&dev_bin);
    assert!(!dev_script.contains("open -a"));
    assert!(dev_script.contains("\"$APP_TARGET\" --scratch"));

    let info = render_finder_info_plist();
    assert!(info.contains("<string>public.folder</string>"));
    let wflow = render_finder_document_wflow(&bundle);
    assert!(wflow.contains("com.apple.Automator.fileSystemObject.folder"));
    assert!(wflow.contains("&amp;"));
}

#[test]
fn installs_detects_and_uninstalls_cli_in_temp_dir() -> Result<(), AppError> {
    let root = temp_dir("cli_install");
    let bin_dir = root.join("bin");
    let _ = fs::create_dir_all(&bin_dir);
    let candidate = bin_dir.join("aiter");
    let app_path = PathBuf::from("/Applications/Aiter.app");

    let initial = detect_cli_status_in(std::slice::from_ref(&candidate), Some("/usr/bin"));
    assert!(!initial.installed);

    let installed = install_cli_at(
        std::slice::from_ref(&candidate),
        &candidate,
        &app_path,
        Some("/usr/bin"),
    )?;
    assert!(installed.installed);
    assert!(!installed.in_path);
    assert!(installed.path_hint.is_some());

    let in_path_status = install_cli_at(
        std::slice::from_ref(&candidate),
        &candidate,
        &app_path,
        Some(&bin_dir.to_string_lossy()),
    )?;
    assert!(in_path_status.in_path);
    assert!(in_path_status.path_hint.is_none());

    let login_path = std::env::join_paths([root.join("first"), bin_dir.clone(), root.join("last")])
        .map_err(|e| AppError::new(crate::error::ErrorCode::InvalidInput, e.to_string()))?;
    let resolved_from_login_path = detect_cli_status_in(
        std::slice::from_ref(&candidate),
        Some(&login_path.to_string_lossy()),
    );
    assert!(resolved_from_login_path.installed);
    assert!(resolved_from_login_path.in_path);
    assert!(resolved_from_login_path.path_hint.is_none());

    let after_rm = uninstall_cli_in(std::slice::from_ref(&candidate), Some("/usr/bin"))?;
    assert!(!after_rm.installed);
    assert!(!candidate.exists());

    // Never overwrite foreign executable not created by Aiter
    fs::write(&candidate, "#!/bin/sh\necho custom\n")
        .map_err(|err| AppError::new(crate::error::ErrorCode::FsError, err.to_string()))?;
    match install_cli_at(
        std::slice::from_ref(&candidate),
        &candidate,
        &app_path,
        Some("/usr/bin"),
    ) {
        Err(err) => assert_eq!(err.code, crate::error::ErrorCode::FsError),
        Ok(_) => {
            return Err(AppError::new(
                crate::error::ErrorCode::InternalError,
                "Expected error when overwriting foreign executable",
            ))
        }
    }

    // Windows .cmd install also maintains an extensionless POSIX shim for Git Bash.
    let win_dir = root.join("win_bin");
    let _ = fs::create_dir_all(&win_dir);
    let cmd_candidate = win_dir.join("aiter.cmd");
    let win_app = root.join("Aiter.exe");
    let _ = fs::write(&win_app, "");
    let _ = fs::write(root.join("aiter-ctl.exe"), "");
    let win_installed = install_cli_at(
        std::slice::from_ref(&cmd_candidate),
        &cmd_candidate,
        &win_app,
        Some(&win_dir.to_string_lossy()),
    )?;
    assert!(win_installed.installed);
    let cmd_body = fs::read_to_string(&cmd_candidate).unwrap_or_default();
    assert!(!cmd_body.contains("\n  shift\r"));
    assert!(cmd_body.contains("if /I \"%~1\"==\"ctl\""));
    let posix_shim = win_dir.join("aiter");
    assert!(posix_shim.is_file());
    let shim_body = fs::read_to_string(&posix_shim).unwrap_or_default();
    assert!(shim_body.contains("MSYS_NO_PATHCONV=1"));
    assert!(shim_body.contains("aiter-ctl.exe"));
    uninstall_cli_in(std::slice::from_ref(&cmd_candidate), Some(""))?;
    assert!(!cmd_candidate.exists());
    assert!(!posix_shim.exists());

    let _ = fs::remove_dir_all(&root);
    Ok(())
}

#[test]
fn normalizes_path_keys_and_checks_containment_cross_platform() {
    use super::{is_same_or_child_path_with_case, normalize_path_key_with_case};

    assert_eq!(
        normalize_path_key_with_case(r"\\?\C:\Users\Alice\Repo\", true),
        "c:/users/alice/repo"
    );
    assert_eq!(normalize_path_key_with_case("c:", true), "c:/");
    assert_eq!(
        normalize_path_key_with_case(r"\\?\UNC\Server\Share\Sub\", true),
        "//server/share/sub"
    );
    assert_eq!(
        normalize_path_key_with_case("/Users/Alice/Repo/", false),
        "/Users/Alice/Repo"
    );
    assert_eq!(normalize_path_key_with_case("/", false), "/");

    assert!(is_same_or_child_path_with_case(
        r"\\?\c:\Users\Alice\Repo\src\main.rs",
        r"C:\users\alice\repo\",
        true
    ));
    assert!(!is_same_or_child_path_with_case(
        r"C:\Users\Alice\Repo-Extra",
        r"C:\Users\Alice\Repo",
        true
    ));
    assert!(is_same_or_child_path_with_case(
        r"D:\work\file.ts",
        r"D:\",
        true
    ));
}

#[test]
fn resolves_windows_home_dir_without_msys_or_slash_fallback() {
    use super::resolve_home_dir_from_env;
    use std::ffi::OsStr;

    let exists = |p: &std::path::Path| {
        matches!(
            p.to_string_lossy().as_ref(),
            r"C:\Users\Alice" | r"D:\Users\Bob" | r"C:\Work" | r"C:\Temp" | r"C:\fallback"
        )
    };

    // USERPROFILE wins over MSYS HOME even if HOME is set.
    let p1 = resolve_home_dir_from_env(
        true,
        Some(OsStr::new(r"C:\Users\Alice")),
        Some(OsStr::new("D:")),
        Some(OsStr::new(r"\Users\Bob")),
        Some(OsStr::new("/c/Users/Alice")),
        Some(PathBuf::from(r"C:\Work")),
        PathBuf::from(r"C:\Temp"),
        exists,
    );
    assert_eq!(p1, PathBuf::from(r"C:\Users\Alice"));

    // Empty USERPROFILE falls back to HOMEDRIVE + HOMEPATH.
    let p2 = resolve_home_dir_from_env(
        true,
        Some(OsStr::new("   ")),
        Some(OsStr::new("D:")),
        Some(OsStr::new(r"\Users\Bob")),
        Some(OsStr::new("/home/msys")),
        Some(PathBuf::from(r"C:\Work")),
        PathBuf::from(r"C:\Temp"),
        exists,
    );
    assert_eq!(p2, PathBuf::from(r"D:\Users\Bob"));

    // MSYS HOME (/c/...) is ignored; falls back to current_dir instead of "/".
    let p3 = resolve_home_dir_from_env(
        true,
        None,
        None,
        None,
        Some(OsStr::new("/c/Users/Alice")),
        Some(PathBuf::from(r"C:\Work")),
        PathBuf::from(r"C:\Temp"),
        exists,
    );
    assert_eq!(p3, PathBuf::from(r"C:\Work"));

    // No valid home or current_dir falls back to temp_dir rather than "/".
    let p4 = resolve_home_dir_from_env(
        true,
        None,
        None,
        None,
        None,
        None,
        PathBuf::from(r"C:\fallback"),
        |_| false,
    );
    assert_eq!(p4, PathBuf::from(r"C:\fallback"));
}

#[test]
fn unix_fallback_shell_prefers_bash_or_sh_on_linux_and_zsh_on_macos() {
    use super::resolve_unix_fallback_shell;
    use std::path::Path;

    let linux_bash_only = |p: &Path| matches!(p.to_str(), Some("/bin/bash" | "/bin/sh"));
    assert_eq!(
        resolve_unix_fallback_shell(false, linux_bash_only),
        "/bin/bash"
    );
    assert_eq!(
        resolve_unix_fallback_shell(false, |p| p == Path::new("/bin/sh")),
        "/bin/sh"
    );
    assert_eq!(resolve_unix_fallback_shell(false, |_| false), "/bin/sh");

    let mac_all = |p: &Path| matches!(p.to_str(), Some("/bin/zsh" | "/bin/bash" | "/bin/sh"));
    assert_eq!(resolve_unix_fallback_shell(true, mac_all), "/bin/zsh");
    assert_eq!(
        resolve_unix_fallback_shell(true, linux_bash_only),
        "/bin/bash"
    );
}
