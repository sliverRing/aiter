use std::fs;
use std::path::Path;
use std::process::{Command, Stdio};

use serde::de::DeserializeOwned;
use serde::Serialize;

use crate::error::{AppError, ErrorCode};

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

pub fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), AppError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
    }
    let tmp_name = format!(
        ".{}.tmp.{}",
        path.file_name().and_then(|s| s.to_str()).unwrap_or("cfg"),
        std::process::id()
    );
    let tmp_path = path.with_file_name(tmp_name);
    let json = serde_json::to_string_pretty(value)
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
    fs::write(&tmp_path, json)
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
    fs::rename(&tmp_path, path)
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))
}

pub fn detect_git_branch(project_dir: &Path) -> Option<String> {
    if !project_dir.is_dir() {
        return None;
    }
    let output = Command::new("git")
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
