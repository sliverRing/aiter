use std::collections::HashMap;
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};

use crate::error::{AppError, ErrorCode};

pub const KEYCHAIN_SERVICE: &str = "com.sliver.aiter.desktop";

pub trait SecretStore: Send + Sync {
    fn set_secret(&self, secret_ref_id: &str, value: &str) -> Result<(), AppError>;
    fn get_secret(&self, secret_ref_id: &str) -> Result<Option<String>, AppError>;
    fn delete_secret(&self, secret_ref_id: &str) -> Result<(), AppError>;
}

pub fn escape_security_arg(raw: &str) -> Result<String, AppError> {
    if raw.contains('\0') || raw.contains('\r') || raw.contains('\n') {
        return Err(AppError::new(
            ErrorCode::SecretStoreError,
            "Secret contains unsupported control characters",
        ));
    }
    let mut out = String::with_capacity(raw.len() + 2);
    out.push('"');
    for ch in raw.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            _ => out.push(ch),
        }
    }
    out.push('"');
    Ok(out)
}

#[derive(Debug, Default)]
pub struct MacOsKeychainStore;

impl SecretStore for MacOsKeychainStore {
    fn set_secret(&self, secret_ref_id: &str, value: &str) -> Result<(), AppError> {
        let acct = escape_security_arg(secret_ref_id)?;
        let svc = escape_security_arg(KEYCHAIN_SERVICE)?;
        let sec = escape_security_arg(value)?;
        let script_line = format!("add-generic-password -U -s {svc} -a {acct} -w {sec}\n");

        let mut child = Command::new("/usr/bin/security")
            .arg("-i")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|err| {
                AppError::new(
                    ErrorCode::SecretStoreError,
                    format!("Failed to launch macOS security tool: {err}"),
                )
            })?;

        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(script_line.as_bytes()).map_err(|err| {
                AppError::new(
                    ErrorCode::SecretStoreError,
                    format!("Failed to write Keychain command: {err}"),
                )
            })?;
        }

        let output = child.wait_with_output().map_err(|err| {
            AppError::new(
                ErrorCode::SecretStoreError,
                format!("Failed waiting for Keychain write: {err}"),
            )
        })?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(AppError::new(
                ErrorCode::SecretStoreError,
                if stderr.is_empty() {
                    "Keychain refused to store credential".to_string()
                } else {
                    stderr
                },
            ));
        }
        Ok(())
    }

    fn get_secret(&self, secret_ref_id: &str) -> Result<Option<String>, AppError> {
        let output = Command::new("/usr/bin/security")
            .args([
                "find-generic-password",
                "-s",
                KEYCHAIN_SERVICE,
                "-a",
                secret_ref_id,
                "-w",
            ])
            .output()
            .map_err(|err| {
                AppError::new(
                    ErrorCode::SecretStoreError,
                    format!("Failed to query Keychain: {err}"),
                )
            })?;

        if output.status.success() {
            let secret = String::from_utf8_lossy(&output.stdout)
                .trim_end_matches(&['\r', '\n'][..])
                .to_string();
            return Ok(Some(secret));
        }

        if output.status.code() == Some(44) {
            return Ok(None);
        }

        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        if stderr.contains("could not be found") {
            return Ok(None);
        }
        Err(AppError::new(
            ErrorCode::SecretStoreError,
            if stderr.is_empty() {
                "Failed to read Keychain credential".to_string()
            } else {
                stderr
            },
        ))
    }

    fn delete_secret(&self, secret_ref_id: &str) -> Result<(), AppError> {
        let output = Command::new("/usr/bin/security")
            .args([
                "delete-generic-password",
                "-s",
                KEYCHAIN_SERVICE,
                "-a",
                secret_ref_id,
            ])
            .output()
            .map_err(|err| {
                AppError::new(
                    ErrorCode::SecretStoreError,
                    format!("Failed to delete Keychain credential: {err}"),
                )
            })?;

        if output.status.success() || output.status.code() == Some(44) {
            return Ok(());
        }
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        if stderr.contains("could not be found") {
            return Ok(());
        }
        Err(AppError::new(
            ErrorCode::SecretStoreError,
            if stderr.is_empty() {
                "Failed to delete Keychain credential".to_string()
            } else {
                stderr
            },
        ))
    }
}

#[derive(Debug, Default)]
pub struct InMemorySecretStore {
    entries: Mutex<HashMap<String, String>>,
}

impl SecretStore for InMemorySecretStore {
    fn set_secret(&self, secret_ref_id: &str, value: &str) -> Result<(), AppError> {
        let mut guard = self.entries.lock().map_err(|_| {
            AppError::new(ErrorCode::SecretStoreError, "Secret store lock poisoned")
        })?;
        guard.insert(secret_ref_id.to_string(), value.to_string());
        Ok(())
    }

    fn get_secret(&self, secret_ref_id: &str) -> Result<Option<String>, AppError> {
        let guard = self.entries.lock().map_err(|_| {
            AppError::new(ErrorCode::SecretStoreError, "Secret store lock poisoned")
        })?;
        Ok(guard.get(secret_ref_id).cloned())
    }

    fn delete_secret(&self, secret_ref_id: &str) -> Result<(), AppError> {
        let mut guard = self.entries.lock().map_err(|_| {
            AppError::new(ErrorCode::SecretStoreError, "Secret store lock poisoned")
        })?;
        guard.remove(secret_ref_id);
        Ok(())
    }
}

#[must_use]
pub fn default_secret_store() -> Arc<dyn SecretStore> {
    #[cfg(target_os = "macos")]
    {
        Arc::new(MacOsKeychainStore)
    }
    #[cfg(not(target_os = "macos"))]
    {
        Arc::new(InMemorySecretStore::default())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn in_memory_secret_store_crud_lifecycle() -> Result<(), AppError> {
        let store = InMemorySecretStore::default();
        assert_eq!(store.get_secret("missing")?, None);
        store.set_secret("ref-1", "s3cr3t\"pass\\word")?;
        assert_eq!(
            store.get_secret("ref-1")?.as_deref(),
            Some("s3cr3t\"pass\\word")
        );
        store.delete_secret("ref-1")?;
        assert_eq!(store.get_secret("ref-1")?, None);
        store.delete_secret("ref-1")?;
        Ok(())
    }

    #[test]
    fn escapes_security_interactive_arguments_and_rejects_newlines() -> Result<(), AppError> {
        assert_eq!(escape_security_arg("abc\"d\\e")?, "\"abc\\\"d\\\\e\"");
        assert!(escape_security_arg("bad\nline").is_err());
        assert!(escape_security_arg("bad\0nul").is_err());
        Ok(())
    }
}
