use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::{AppError, ErrorCode};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OmniEndpointRecord {
    pub pid: u32,
    pub socket_path: Option<String>,
    pub http_url: Option<String>,
    pub token: String,
    pub version: String,
}

#[must_use]
pub fn endpoint_file_path(data_dir: &Path) -> PathBuf {
    data_dir.join("runtime").join("omni-endpoint.json")
}

pub fn write_endpoint_record(
    data_dir: &Path,
    record: &OmniEndpointRecord,
) -> Result<PathBuf, AppError> {
    let target = endpoint_file_path(data_dir);
    let runtime_dir = target.parent().ok_or_else(|| {
        AppError::new(
            ErrorCode::InternalError,
            "Invalid Omni endpoint directory path",
        )
    })?;
    fs::create_dir_all(runtime_dir)
        .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(runtime_dir, fs::Permissions::from_mode(0o700));
    }

    let json = serde_json::to_string_pretty(record)
        .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?;
    let tmp_path = runtime_dir.join(format!("omni-endpoint.tmp.{}", Uuid::new_v4().simple()));
    let mut opts = OpenOptions::new();
    opts.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }

    let mut file = opts
        .open(&tmp_path)
        .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    if let Err(err) = file
        .write_all(json.as_bytes())
        .and_then(|()| file.sync_all())
    {
        let _ = fs::remove_file(&tmp_path);
        return Err(AppError::new(ErrorCode::FsError, err.to_string()));
    }
    drop(file);

    if let Err(err) = fs::rename(&tmp_path, &target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(AppError::new(ErrorCode::FsError, err.to_string()));
    }
    Ok(target)
}

#[must_use]
pub fn read_endpoint_record(data_dir: &Path) -> Option<OmniEndpointRecord> {
    let path = endpoint_file_path(data_dir);
    let meta = fs::symlink_metadata(&path).ok()?;
    if !meta.file_type().is_file() {
        return None;
    }
    let raw = fs::read_to_string(&path).ok()?;
    let parsed: OmniEndpointRecord = serde_json::from_str(&raw).ok()?;
    if parsed.token.trim().is_empty() {
        return None;
    }
    Some(parsed)
}

pub fn remove_endpoint_record_if_pid(data_dir: &Path, expected_pid: u32) {
    if read_endpoint_record(data_dir).is_some_and(|rec| rec.pid == expected_pid) {
        let _ = fs::remove_file(endpoint_file_path(data_dir));
    }
}
