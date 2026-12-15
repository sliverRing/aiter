use std::fs;
use std::path::{Path, PathBuf};

use serde::Deserialize;

use crate::services::env_probe::find_executable_in_path;

pub const PORTABLE_GIT_VERSION: &str = "2.56.1.2";
pub const PORTABLE_GIT_TAG: &str = "v2.56.1.windows.2";
pub const PORTABLE_GIT_FILENAME: &str = "PortableGit-2.56.1.2-64-bit.7z.exe";
pub const PORTABLE_GIT_SHA256: &str =
    "61c3b2828a05e801c8b0f70abfd6df3d8af8c25dfd117d96aadb28f6f326f391";

const ACTIVE_MANIFEST_FILE: &str = "active-git-runtime.json";
const READY_MARKER_FILE: &str = ".ready";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowsGitRuntime {
    pub root: PathBuf,
    pub bash_bin: PathBuf,
    pub git_bin: PathBuf,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActiveRuntimeManifest {
    version: String,
    tag: String,
    sha256: String,
    root: PathBuf,
}

pub fn runtime_base_dir() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA")
        .filter(|val| !val.is_empty())
        .map(PathBuf::from)
        .map(|base| base.join("Aiter").join("runtime"))
}

fn validate_runtime_root(root: PathBuf) -> Option<WindowsGitRuntime> {
    if fs::read_to_string(root.join(READY_MARKER_FILE))
        .ok()?
        .trim()
        != PORTABLE_GIT_VERSION
    {
        return None;
    }
    let bash_bin = root.join("bin").join("bash.exe");
    let git_bin = root.join("cmd").join("git.exe");
    if bash_bin.is_file() && git_bin.is_file() {
        Some(WindowsGitRuntime {
            root,
            bash_bin,
            git_bin,
        })
    } else {
        None
    }
}

pub fn detect_runtime_in(base_dir: &Path) -> Option<WindowsGitRuntime> {
    let manifest_path = base_dir.join(ACTIVE_MANIFEST_FILE);
    if let Ok(raw) = fs::read_to_string(&manifest_path) {
        if let Ok(parsed) = serde_json::from_str::<ActiveRuntimeManifest>(&raw) {
            if parsed.version == PORTABLE_GIT_VERSION
                && parsed.tag == PORTABLE_GIT_TAG
                && parsed.sha256 == PORTABLE_GIT_SHA256
                && parsed.root.is_absolute()
            {
                if let Some(rt) = validate_runtime_root(parsed.root) {
                    return Some(rt);
                }
            }
        }
    }
    validate_runtime_root(base_dir.join(format!("git-{PORTABLE_GIT_VERSION}")))
}

fn is_git_bash_executable(path: &Path) -> bool {
    path.is_file()
        && path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| {
                name.eq_ignore_ascii_case("bash.exe") || name.eq_ignore_ascii_case("sh.exe")
            })
}

fn find_registry_git_bash(registry_install_paths: &[PathBuf]) -> Option<PathBuf> {
    for install_root in registry_install_paths {
        for candidate in [
            install_root.join("bin").join("bash.exe"),
            install_root.join("usr").join("bin").join("bash.exe"),
        ] {
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

pub fn resolve_windows_git_bash_with(
    explicit_shell: Option<&Path>,
    runtime_base: Option<&Path>,
    registry_install_paths: &[PathBuf],
) -> Option<PathBuf> {
    if let Some(path) = explicit_shell.filter(|p| is_git_bash_executable(p)) {
        return Some(path.to_path_buf());
    }
    if let Some(bundled) = runtime_base.and_then(detect_runtime_in) {
        return Some(bundled.bash_bin);
    }
    find_registry_git_bash(registry_install_paths)
}

#[must_use]
pub fn resolve_windows_git_bash() -> Option<PathBuf> {
    let explicit = std::env::var_os("AITER_WINDOWS_SHELL")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from);
    let base_dir = runtime_base_dir();
    #[cfg(windows)]
    let reg_paths = read_registry_git_install_paths();
    #[cfg(not(windows))]
    let reg_paths: Vec<PathBuf> = Vec::new();
    resolve_windows_git_bash_with(explicit.as_deref(), base_dir.as_deref(), &reg_paths)
}

pub fn resolve_windows_interactive_shell_with(
    explicit_shell: Option<&Path>,
    runtime_base: Option<&Path>,
    registry_install_paths: &[PathBuf],
    native_path: Option<&str>,
    system_root: Option<&Path>,
) -> Option<PathBuf> {
    if let Some(path) = explicit_shell.filter(|p| p.is_file()) {
        return Some(path.to_path_buf());
    }
    if let Some(bundled) = runtime_base.and_then(detect_runtime_in) {
        return Some(bundled.bash_bin);
    }
    if let Some(reg_bash) = find_registry_git_bash(registry_install_paths) {
        return Some(reg_bash);
    }
    if let Some(path_env) = native_path {
        if let Some(pwsh) = find_executable_in_path("pwsh.exe", path_env) {
            return Some(pwsh);
        }
        if let Some(powershell) = find_executable_in_path("powershell.exe", path_env) {
            return Some(powershell);
        }
    }
    if let Some(sys_root) = system_root {
        let win_ps = sys_root
            .join("System32")
            .join("WindowsPowerShell")
            .join("v1.0")
            .join("powershell.exe");
        if win_ps.is_file() {
            return Some(win_ps);
        }
    }
    None
}

#[must_use]
pub fn resolve_windows_interactive_shell() -> Option<PathBuf> {
    let explicit = std::env::var_os("AITER_WINDOWS_SHELL")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from);
    let base_dir = runtime_base_dir();
    #[cfg(windows)]
    let reg_paths = read_registry_git_install_paths();
    #[cfg(not(windows))]
    let reg_paths: Vec<PathBuf> = Vec::new();
    let native_path = std::env::var("PATH").ok();
    let system_root = std::env::var_os("SystemRoot")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from);
    resolve_windows_interactive_shell_with(
        explicit.as_deref(),
        base_dir.as_deref(),
        &reg_paths,
        native_path.as_deref(),
        system_root.as_deref(),
    )
}

fn normalized_cmp_path(path: &Path) -> String {
    let simplified = dunce::simplified(path).to_string_lossy();
    let slashed = simplified.replace('\\', "/");
    slashed.trim_end_matches('/').to_ascii_lowercase()
}

fn path_is_inside_base(candidate: &Path, base_dir: &Path) -> bool {
    let cand = normalized_cmp_path(candidate);
    let base = normalized_cmp_path(base_dir);
    !base.is_empty()
        && (cand == base
            || cand
                .strip_prefix(&base)
                .is_some_and(|rest| rest.starts_with('/')))
}

fn filter_out_runtime_paths(native_path: &str, runtime_base: Option<&Path>) -> String {
    let Some(base_dir) = runtime_base else {
        return native_path.to_string();
    };
    let filtered: Vec<PathBuf> = std::env::split_paths(native_path)
        .filter(|entry| !entry.as_os_str().is_empty() && !path_is_inside_base(entry, base_dir))
        .collect();
    std::env::join_paths(filtered).map_or_else(
        |_| native_path.to_string(),
        |joined| joined.to_string_lossy().into_owned(),
    )
}

#[cfg(windows)]
fn read_registry_git_install_paths() -> Vec<PathBuf> {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use winreg::RegKey;

    let mut out = Vec::new();
    for root in [
        RegKey::predef(HKEY_CURRENT_USER),
        RegKey::predef(HKEY_LOCAL_MACHINE),
    ] {
        if let Ok(key) = root.open_subkey(r"Software\GitForWindows") {
            if let Ok(install_path) = key.get_value::<String, _>("InstallPath") {
                let trimmed = install_path.trim();
                if !trimmed.is_empty() {
                    out.push(PathBuf::from(trimmed));
                }
            }
        }
    }
    out
}

pub fn resolve_preferred_git_bin_with(
    native_path: Option<&str>,
    runtime_base: Option<&Path>,
    registry_install_paths: &[PathBuf],
) -> String {
    if let Some(raw_path) = native_path {
        let filtered = filter_out_runtime_paths(raw_path, runtime_base);
        if let Some(user_git) = find_executable_in_path("git", &filtered) {
            return user_git.to_string_lossy().into_owned();
        }
    }
    for install_root in registry_install_paths {
        let candidate = install_root.join("cmd").join("git.exe");
        if candidate.is_file() {
            return candidate.to_string_lossy().into_owned();
        }
    }
    if let Some(bundled) = runtime_base.and_then(detect_runtime_in) {
        return bundled.git_bin.to_string_lossy().into_owned();
    }
    "git".to_string()
}

pub fn resolve_preferred_git_bin(path_env: Option<&str>) -> String {
    let base_dir = runtime_base_dir();
    #[cfg(windows)]
    let reg_paths = read_registry_git_install_paths();
    #[cfg(not(windows))]
    let reg_paths: Vec<PathBuf> = Vec::new();
    resolve_preferred_git_bin_with(path_env, base_dir.as_deref(), &reg_paths)
}

#[cfg(windows)]
pub fn ensure_runtime_extracted_async(
    resource_dir: Option<PathBuf>,
    env_service: crate::services::env_probe::EnvService,
) {
    let Some(res_dir) = resource_dir else {
        return;
    };
    let sfx_path = res_dir.join("win-runtime").join("PortableGit-sfx.exe");
    let Some(base_dir) = runtime_base_dir() else {
        return;
    };
    if detect_runtime_in(&base_dir).is_some() || !sfx_path.is_file() {
        return;
    }
    std::thread::spawn(move || {
        if extract_runtime_into(&sfx_path, &base_dir, PORTABLE_GIT_SHA256).is_ok() {
            let _ = env_service.refresh();
        }
    });
}

#[cfg(any(windows, all(test, unix)))]
fn verified_archive(sfx_path: &Path, expected_sha256: &str) -> std::io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // Keep the handle open through extraction to deny writes and deletes.
        options.share_mode(windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ);
    }
    let mut file = options.open(sfx_path)?;
    if archive_sha256(&mut file)? != expected_sha256 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "PortableGit archive SHA-256 mismatch",
        ));
    }
    Ok(file)
}

#[cfg(any(windows, all(test, unix)))]
fn archive_sha256(file: &mut fs::File) -> std::io::Result<String> {
    use sha2::{Digest, Sha256};
    use std::fmt::Write;
    use std::io::Read;

    let mut hash = Sha256::new();
    let mut buffer = [0_u8; 8192];
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
    }
    let mut hex = String::with_capacity(64);
    for byte in hash.finalize() {
        let _ = write!(hex, "{byte:02x}");
    }
    Ok(hex)
}

#[cfg(any(windows, all(test, unix)))]
fn prepare_runtime(sfx_path: &Path, staging_dir: &Path) -> std::io::Result<()> {
    let run = |exe: &Path, args: &[&str]| -> std::io::Result<()> {
        let status = crate::services::platform::background_command(exe)
            .current_dir(staging_dir)
            .args(args)
            .stdout(std::process::Stdio::null())
            .status()?;
        if status.success() {
            Ok(())
        } else {
            Err(std::io::Error::other(format!(
                "PortableGit {}: {status}",
                exe.display()
            )))
        }
    };
    run(
        sfx_path,
        &[&format!("-o{}", staging_dir.display()), "-y", "-gm2"],
    )?;
    if staging_dir.join("post-install.bat").try_exists()? {
        run(
            &staging_dir.join("git-bash.exe"),
            &[
                "--no-needs-console",
                "--hide",
                "--no-cd",
                "--command=post-install.bat",
            ],
        )?;
    }
    fs::create_dir_all(staging_dir.join("tmp"))?;
    run(&staging_dir.join("bin/bash.exe"), &["--version"])?;
    run(&staging_dir.join("cmd/git.exe"), &["--version"])?;
    fs::write(staging_dir.join(READY_MARKER_FILE), PORTABLE_GIT_VERSION)
}

#[cfg(any(windows, all(test, unix)))]
fn extract_runtime_into(
    sfx_path: &Path,
    base_dir: &Path,
    expected_sha256: &str,
) -> std::io::Result<()> {
    if detect_runtime_in(base_dir).is_some() {
        return Ok(());
    }
    let _archive = verified_archive(sfx_path, expected_sha256)?;
    fs::create_dir_all(base_dir)?;
    let target_dir = base_dir.join(format!("git-{PORTABLE_GIT_VERSION}"));
    let staging_dir = base_dir.join(format!(
        "git-{PORTABLE_GIT_VERSION}.staging-{}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&staging_dir);
    fs::create_dir_all(&staging_dir)?;

    if let Err(err) = prepare_runtime(sfx_path, &staging_dir) {
        let _ = fs::remove_dir_all(&staging_dir);
        return Err(err);
    }
    if target_dir.exists() {
        fs::remove_dir_all(&target_dir)?;
    }
    if let Err(err) = fs::rename(&staging_dir, &target_dir) {
        let _ = fs::remove_dir_all(&staging_dir);
        return Err(err);
    }
    let manifest = serde_json::json!({
        "version": PORTABLE_GIT_VERSION,
        "tag": PORTABLE_GIT_TAG,
        "sha256": expected_sha256,
        "root": target_dir.to_string_lossy(),
        "bashBin": target_dir.join("bin").join("bash.exe").to_string_lossy(),
        "gitBin": target_dir.join("cmd").join("git.exe").to_string_lossy(),
    });
    fs::write(
        base_dir.join(ACTIVE_MANIFEST_FILE),
        serde_json::to_string_pretty(&manifest).unwrap_or_default(),
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn post_install_failure_never_publishes_runtime_and_retry_works() -> std::io::Result<()> {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir()?;
        let base = temp.path();
        let sfx = base.join("extract");
        for code in ["", "exit 9", "exit 0"] {
            let setup = if code.is_empty() {
                String::new()
            } else {
                format!("printf '#!/bin/sh\n{code}\n' >git-bash.exe; chmod +x git-bash.exe")
            };
            fs::write(&sfx, format!("#!/bin/sh\nset -e\nmkdir bin cmd; touch post-install.bat; ln -s /usr/bin/true bin/bash.exe; ln -s /usr/bin/true cmd/git.exe; {setup}\n"))?;
            fs::set_permissions(&sfx, fs::Permissions::from_mode(0o700))?;
            let ok = code == "exit 0";
            let expected = archive_sha256(&mut fs::File::open(&sfx)?)?;
            assert_eq!(extract_runtime_into(&sfx, base, &expected).is_ok(), ok);
            assert_eq!(base.join(ACTIVE_MANIFEST_FILE).exists(), ok);
            assert_eq!(detect_runtime_in(base).is_some(), ok);
        }
        Ok(())
    }

    #[cfg(any(windows, unix))]
    #[test]
    fn archive_mismatch_stops_before_staging_or_execution() -> std::io::Result<()> {
        let tmp = tempfile::tempdir()?;
        let sfx = tmp.path().join("PortableGit-sfx.exe");
        let base = tmp.path().join("runtime");
        fs::write(&sfx, b"abc")?;
        let _verified = verified_archive(
            &sfx,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        )?;
        let result = extract_runtime_into(&sfx, &base, PORTABLE_GIT_SHA256);
        assert!(result.is_err_and(|e| e.kind() == std::io::ErrorKind::InvalidData));
        assert!(!base.exists());
        Ok(())
    }

    fn create_mock_runtime(root: &Path, ready: bool) {
        let _ = fs::create_dir_all(root.join("bin"));
        let _ = fs::create_dir_all(root.join("cmd"));
        let _ = fs::write(root.join("bin").join("bash.exe"), b"bash");
        let _ = fs::write(root.join("cmd").join("git.exe"), b"git");
        if ready {
            let _ = fs::write(root.join(READY_MARKER_FILE), PORTABLE_GIT_VERSION);
        }
    }

    #[test]
    fn detects_ready_runtime_from_pointer_or_version_dir() -> std::io::Result<()> {
        let tmp = tempfile::tempdir()?;
        let base = tmp.path();
        let rt_root = base.join(format!("git-{PORTABLE_GIT_VERSION}"));
        create_mock_runtime(&rt_root, false);
        assert!(detect_runtime_in(base).is_none());

        fs::write(rt_root.join(READY_MARKER_FILE), PORTABLE_GIT_VERSION)?;
        let detected = detect_runtime_in(base);
        assert!(detected.is_some());
        assert_eq!(detected.as_ref().map(|r| &r.root), Some(&rt_root));

        let custom_root = base.join("custom-rt");
        create_mock_runtime(&custom_root, true);
        fs::write(
            base.join(ACTIVE_MANIFEST_FILE),
            serde_json::json!({
                "version": PORTABLE_GIT_VERSION,
                "tag": PORTABLE_GIT_TAG,
                "sha256": PORTABLE_GIT_SHA256,
                "root": custom_root,
            })
            .to_string(),
        )?;
        assert_eq!(detect_runtime_in(base).map(|r| r.root), Some(custom_root));
        Ok(())
    }

    #[test]
    fn stale_manifest_cannot_shadow_current_runtime_or_skip_repair() -> std::io::Result<()> {
        let tmp = tempfile::tempdir()?;
        let base = tmp.path();
        let old = base.join("old");
        let current = base.join(format!("git-{PORTABLE_GIT_VERSION}"));
        create_mock_runtime(&old, true);
        let manifest = serde_json::json!({
            "version": PORTABLE_GIT_VERSION,
            "tag": PORTABLE_GIT_TAG,
            "sha256": PORTABLE_GIT_SHA256,
            "root": old,
        });
        for key in ["version", "tag", "sha256"] {
            let mut stale = manifest.clone();
            stale[key] = "obsolete".into();
            fs::write(base.join(ACTIVE_MANIFEST_FILE), stale.to_string())?;
            assert!(detect_runtime_in(base).is_none());
        }
        fs::write(base.join(ACTIVE_MANIFEST_FILE), manifest.to_string())?;
        fs::write(old.join(READY_MARKER_FILE), "obsolete")?;
        assert!(detect_runtime_in(base).is_none());
        create_mock_runtime(&current, true);
        assert_eq!(
            detect_runtime_in(base).map(|rt| rt.root),
            Some(current.clone())
        );
        fs::write(current.join(READY_MARKER_FILE), "")?;
        assert!(detect_runtime_in(base).is_none());
        Ok(())
    }

    #[test]
    fn excludes_private_runtime_dir_from_native_path_scan() {
        let base = Path::new("/tmp/aiter/runtime");
        let bundled = base.join("git-2.56.1.2").join("cmd");
        let user_dir = Path::new("/usr/local/bin");
        let joined = std::env::join_paths([bundled, user_dir.to_path_buf()]).unwrap_or_default();
        let filtered = filter_out_runtime_paths(&joined.to_string_lossy(), Some(base));
        assert!(!filtered.contains("2.56.1.2"));
        assert!(filtered.contains("local"));
    }

    #[test]
    fn resolves_user_git_before_registry_and_bundled_fallback() -> std::io::Result<()> {
        let tmp = tempfile::tempdir()?;
        let base = tmp.path().join("runtime");
        let rt_root = base.join(format!("git-{PORTABLE_GIT_VERSION}"));
        create_mock_runtime(&rt_root, true);

        let reg_root = tmp.path().join("reg-git");
        let _ = fs::create_dir_all(reg_root.join("cmd"));
        let reg_git = reg_root.join("cmd").join("git.exe");
        fs::write(&reg_git, b"reg-git")?;

        // Falls back to bundled cmd\git.exe when PATH and registry have no user Git.
        let bundled = resolve_preferred_git_bin_with(
            Some(&rt_root.join("cmd").to_string_lossy()),
            Some(&base),
            &[],
        );
        assert_eq!(
            bundled,
            rt_root.join("cmd").join("git.exe").to_string_lossy()
        );

        // Prefers registry GitForWindows install over bundled runtime.
        let via_reg = resolve_preferred_git_bin_with(None, Some(&base), &[reg_root]);
        assert_eq!(via_reg, reg_git.to_string_lossy());
        Ok(())
    }

    #[test]
    fn resolves_claude_git_bash_without_leaking_pwsh_and_ranks_interactive_shells(
    ) -> std::io::Result<()> {
        let tmp = tempfile::tempdir()?;
        let base = tmp.path().join("runtime");
        let rt_root = base.join(format!("git-{PORTABLE_GIT_VERSION}"));
        create_mock_runtime(&rt_root, true);

        let reg_root = tmp.path().join("reg-git");
        fs::create_dir_all(reg_root.join("bin"))?;
        let reg_bash = reg_root.join("bin").join("bash.exe");
        fs::write(&reg_bash, b"bash")?;

        let pwsh_dir = tmp.path().join("pwsh-bin");
        fs::create_dir_all(&pwsh_dir)?;
        let pwsh_exe = pwsh_dir.join("pwsh.exe");
        fs::write(&pwsh_exe, b"pwsh")?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&pwsh_exe, fs::Permissions::from_mode(0o755))?;
        }

        // `AITER_WINDOWS_SHELL=pwsh.exe` works for interactive shell but never leaks into CLAUDE_CODE_GIT_BASH_PATH.
        let claude_bash =
            resolve_windows_git_bash_with(Some(&pwsh_exe), None, std::slice::from_ref(&reg_root));
        assert_eq!(claude_bash, Some(reg_bash.clone()));

        let custom_sh_dir = tmp.path().join("custom");
        fs::create_dir_all(&custom_sh_dir)?;
        let custom_bash = custom_sh_dir.join("bash.exe");
        fs::write(&custom_bash, b"bash")?;
        assert_eq!(
            resolve_windows_git_bash_with(Some(&custom_bash), Some(&base), &[]),
            Some(custom_bash)
        );

        let interactive_pwsh = resolve_windows_interactive_shell_with(
            None,
            None,
            &[],
            Some(&pwsh_dir.to_string_lossy()),
            None,
        );
        assert_eq!(interactive_pwsh, Some(pwsh_exe));

        let interactive_reg = resolve_windows_interactive_shell_with(
            None,
            None,
            std::slice::from_ref(&reg_root),
            Some(&pwsh_dir.to_string_lossy()),
            None,
        );
        assert_eq!(interactive_reg, Some(reg_bash));
        Ok(())
    }
}
