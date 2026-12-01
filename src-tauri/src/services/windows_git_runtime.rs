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
    root: Option<String>,
}

pub fn runtime_base_dir() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA")
        .filter(|val| !val.is_empty())
        .map(PathBuf::from)
        .map(|base| base.join("Aiter").join("runtime"))
}

fn validate_runtime_root(root: PathBuf) -> Option<WindowsGitRuntime> {
    if !root.join(READY_MARKER_FILE).is_file() {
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
            if let Some(root) = parsed
                .root
                .filter(|r| !r.trim().is_empty())
                .map(PathBuf::from)
            {
                if let Some(rt) = validate_runtime_root(root) {
                    return Some(rt);
                }
            }
        }
    }
    validate_runtime_root(base_dir.join(format!("git-{PORTABLE_GIT_VERSION}")))
}

pub fn resolve_windows_interactive_shell() -> Option<PathBuf> {
    if let Some(explicit) = std::env::var_os("AITER_WINDOWS_SHELL").filter(|v| !v.is_empty()) {
        let explicit_path = PathBuf::from(explicit);
        if explicit_path.is_file() {
            return Some(explicit_path);
        }
    }
    runtime_base_dir()
        .as_deref()
        .and_then(detect_runtime_in)
        .map(|rt| rt.bash_bin)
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
pub fn ensure_runtime_extracted_async(resource_dir: Option<PathBuf>) {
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
        let _ = extract_runtime_into(&sfx_path, &base_dir);
    });
}

#[cfg(windows)]
fn extract_runtime_into(sfx_path: &Path, base_dir: &Path) -> std::io::Result<()> {
    if detect_runtime_in(base_dir).is_some() {
        return Ok(());
    }
    fs::create_dir_all(base_dir)?;
    let target_dir = base_dir.join(format!("git-{PORTABLE_GIT_VERSION}"));
    let staging_dir = base_dir.join(format!("git-{PORTABLE_GIT_VERSION}.staging"));
    let _ = fs::remove_dir_all(&staging_dir);
    fs::create_dir_all(&staging_dir)?;

    let status = crate::services::platform::background_command(sfx_path)
        .arg(format!("-o{}", staging_dir.display()))
        .arg("-y")
        .status()?;
    if !status.success()
        || !staging_dir.join("bin").join("bash.exe").is_file()
        || !staging_dir.join("cmd").join("git.exe").is_file()
    {
        let _ = fs::remove_dir_all(&staging_dir);
        return Err(std::io::Error::other(
            "PortableGit self-extractor validation failed",
        ));
    }
    if target_dir.exists() {
        let _ = fs::remove_dir_all(&target_dir);
    }
    fs::rename(&staging_dir, &target_dir)?;
    fs::write(target_dir.join(READY_MARKER_FILE), PORTABLE_GIT_VERSION)?;
    let manifest = serde_json::json!({
        "version": PORTABLE_GIT_VERSION,
        "tag": PORTABLE_GIT_TAG,
        "sha256": PORTABLE_GIT_SHA256,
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
            serde_json::json!({ "root": custom_root.to_string_lossy() }).to_string(),
        )?;
        assert_eq!(detect_runtime_in(base).map(|r| r.root), Some(custom_root));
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
}
