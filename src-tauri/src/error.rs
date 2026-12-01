use serde::{Deserialize, Serialize};
use thiserror::Error;
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
#[ts(export)]
pub enum ErrorCode {
    InvalidInput,
    EnvProbeTimeout,
    EnvProbeFailed,
    PtyNotFound,
    PtySpawnFailed,
    PtyWriteFailed,
    PtyResizeFailed,
    PtyKillFailed,
    WindowNotFound,
    VibrancyUnsupported,
    PathOutOfBounds,
    FsError,
    ConfigIoError,
    PresetInvalid,
    ProjectNotFound,
    TrashFailed,
    ClipboardError,
    GitError,
    LspError,
    SshError,
    SftpError,
    SecretStoreError,
    TunnelError,
    DbError,
    DbReadOnlyBlocked,
    DbReplaceUnsupported,
    DbUnsafeQueryBlocked,
    DbDriverError,
    Timeout,
    AuthFailed,
    BackgroundMediaTooLarge,
    BackgroundMediaUnsupported,
    PeerLinkError,
    PeerAuthFailed,
    PeerRateLimited,
    PeerPairingIncomplete,
    KvmAccessCheckFailed,
    LoginStartupFailed,
    InternalError,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AppErrorPayload {
    pub code: ErrorCode,
    pub message: String,
    pub params: Option<Vec<(String, String)>>,
}

#[derive(Debug, Error)]
#[error("{message}")]
pub struct AppError {
    pub code: ErrorCode,
    pub message: String,
    pub params: Option<Vec<(String, String)>>,
}

impl AppError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            params: None,
        }
    }

    pub fn with_param(
        code: ErrorCode,
        message: impl Into<String>,
        key: impl Into<String>,
        value: impl Into<String>,
    ) -> Self {
        Self {
            code,
            message: message.into(),
            params: Some(vec![(key.into(), value.into())]),
        }
    }
}

impl Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        AppErrorPayload {
            code: self.code,
            message: self.message.clone(),
            params: self.params.clone(),
        }
        .serialize(serializer)
    }
}
