use std::fs::{self, File};
use std::io::Write;
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::de::DeserializeOwned;
use serde::Serialize;

use crate::error::{AppError, ErrorCode};
use crate::services::platform::background_command;

static CFG_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

pub fn read_json_or_default<T: DeserializeOwned + Default>(path: &Path) -> Result<T, AppError> {
    if !path.exists() {
        return Ok(T::default());
    }
    let raw = fs::read_to_string(path)
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
    if raw.trim().is_empty() {
        return Ok(T::default());
    }
    serde_json::from_str(&raw)
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, format!("Invalid JSON: {err}")))
}

fn rename_atomic_with_retry(src: &Path, dst: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        for attempt in 0..6_u64 {
            match fs::rename(src, dst) {
                Ok(()) => return Ok(()),
                Err(err)
                    if attempt < 5
                        && (err.kind() == std::io::ErrorKind::PermissionDenied
                            || matches!(err.raw_os_error(), Some(5 | 32 | 33))) =>
                {
                    std::thread::sleep(std::time::Duration::from_millis(15 * (attempt + 1)));
                }
                Err(err) => return Err(err),
            }
        }
        fs::rename(src, dst)
    }
    #[cfg(not(windows))]
    {
        fs::rename(src, dst)
    }
}

pub fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), AppError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
    }
    let seq = CFG_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_name = format!(
        ".{}.tmp.{}.{seq}",
        path.file_name().and_then(|s| s.to_str()).unwrap_or("cfg"),
        std::process::id()
    );
    let tmp_path = path.with_file_name(tmp_name);
    let json = serde_json::to_string_pretty(value)
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
    let mut file = File::create(&tmp_path)
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
    if let Err(err) = file
        .write_all(json.as_bytes())
        .and_then(|()| file.sync_all())
    {
        drop(file);
        let _ = fs::remove_file(&tmp_path);
        return Err(AppError::new(ErrorCode::ConfigIoError, err.to_string()));
    }
    drop(file);
    if let Err(err) = rename_atomic_with_retry(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(AppError::new(ErrorCode::ConfigIoError, err.to_string()));
    }
    Ok(())
}

pub fn detect_git_branch(project_dir: &Path) -> Option<String> {
    detect_git_branch_with_path(project_dir, None)
}

pub fn detect_git_branch_with_path(project_dir: &Path, path_env: Option<&str>) -> Option<String> {
    if !project_dir.is_dir() {
        return None;
    }
    let merged_path = crate::services::env_probe::merge_fallback_paths(path_env.unwrap_or(""));
    let git_bin = crate::services::git_service::resolve_git_bin(Some(&merged_path));
    let sym_out = background_command(&git_bin)
        .arg("-C")
        .arg(project_dir)
        .args(["symbolic-ref", "--quiet", "--short", "HEAD"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok();
    if let Some(out) = sym_out.filter(|o| o.status.success()) {
        let branch = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !branch.is_empty() {
            return Some(branch);
        }
    }
    let output = background_command(&git_bin)
        .arg("-C")
        .arg(project_dir)
        .args(["rev-parse", "--abbrev-ref", "HEAD"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let branch = String::from_utf8_lossy(&output.stdout).trim().to_string();
    (!branch.is_empty()).then_some(branch)
}

#[cfg(test)]
mod tests {
    use serde::{Deserialize, Serialize};
    use uuid::Uuid;

    use super::*;

    #[derive(Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
    struct SampleCfg {
        name: String,
        count: u32,
    }

    #[test]
    fn write_json_atomic_and_read_or_default_handle_roundtrip_empty_and_corrupt_files() {
        let dir = std::env::temp_dir().join(format!("aiter-config-io-{}", Uuid::new_v4()));
        let cfg_path = dir.join("nested/sample.json");

        assert_eq!(
            read_json_or_default::<SampleCfg>(&cfg_path).ok(),
            Some(SampleCfg::default())
        );

        let payload = SampleCfg {
            name: "aiter".to_string(),
            count: 7,
        };
        assert!(write_json_atomic(&cfg_path, &payload).is_ok());
        assert_eq!(
            read_json_or_default::<SampleCfg>(&cfg_path).ok(),
            Some(payload)
        );

        if let Ok(entries) = fs::read_dir(dir.join("nested")) {
            let names: Vec<String> = entries
                .flatten()
                .map(|e| e.file_name().to_string_lossy().to_string())
                .collect();
            assert_eq!(names, vec!["sample.json".to_string()]);
        }

        assert!(fs::write(&cfg_path, "   \n").is_ok());
        assert_eq!(
            read_json_or_default::<SampleCfg>(&cfg_path).ok(),
            Some(SampleCfg::default())
        );

        assert!(fs::write(&cfg_path, "{invalid json").is_ok());
        let err = read_json_or_default::<SampleCfg>(&cfg_path);
        assert!(err.is_err());

        let _ = fs::remove_dir_all(&dir);
    }
}
