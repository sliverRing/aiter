use std::collections::HashMap;
use std::fmt::Write as _;
use std::fs;
use std::io::Write;
use std::path::PathBuf;
#[cfg(not(windows))]
use std::process::Command;
use std::process::Stdio;
use std::sync::{Arc, Mutex};

use sha2::{Digest, Sha256};
use uuid::Uuid;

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

#[cfg(target_os = "macos")]
#[derive(Debug, Default)]
pub struct MacOsKeychainStore;

#[cfg(any(target_os = "macos", test))]
fn keychain_item_not_found(exit_code: Option<i32>, message: &str) -> bool {
    // The exit code truncates OSStatus. Interactive mode also reports the full signed status.
    exit_code == Some(44)
        && message.lines().last() == Some("find-generic-password: returned -25300")
}

#[cfg(target_os = "macos")]
fn confirm_keychain_item_missing(account: &str) -> Result<bool, AppError> {
    use security_framework::item::{ItemClass, ItemSearchOptions};
    use security_framework::os::macos::keychain::SecKeychain;

    // security(1) can report "item not found" after a failed search. Verify existence
    // without requesting password data. An unavailable default keychain cannot accept a new item.
    let as_app_error = |e: security_framework::base::Error| {
        AppError::new(ErrorCode::SecretStoreError, e.to_string())
    };
    let result = ItemSearchOptions::new()
        .class(ItemClass::generic_password())
        .service(KEYCHAIN_SERVICE)
        .account(account)
        .search();
    match result {
        Ok(_) => Ok(false),
        Err(e) if e.code() == -25300 => SecKeychain::default().map(|_| true).map_err(as_app_error),
        Err(e) => Err(as_app_error(e)),
    }
}

#[cfg(target_os = "macos")]
fn run_keychain_command(script_line: &str) -> Result<std::process::Output, AppError> {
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

    child.wait_with_output().map_err(|err| {
        AppError::new(
            ErrorCode::SecretStoreError,
            format!("Failed waiting for Keychain command: {err}"),
        )
    })
}

#[cfg(target_os = "macos")]
impl SecretStore for MacOsKeychainStore {
    fn set_secret(&self, secret_ref_id: &str, value: &str) -> Result<(), AppError> {
        let acct = escape_security_arg(secret_ref_id)?;
        let svc = escape_security_arg(KEYCHAIN_SERVICE)?;
        let sec = escape_security_arg(value)?;
        let output = run_keychain_command(&format!(
            "add-generic-password -U -s {svc} -a {acct} -w {sec}\n"
        ))?;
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
        let acct = escape_security_arg(secret_ref_id)?;
        let svc = escape_security_arg(KEYCHAIN_SERVICE)?;
        let output =
            run_keychain_command(&format!("find-generic-password -s {svc} -a {acct} -w\n"))?;

        if output.status.success() {
            let secret = String::from_utf8_lossy(&output.stdout)
                .trim_end_matches(&['\r', '\n'][..])
                .to_string();
            return Ok(Some(secret));
        }

        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        if keychain_item_not_found(output.status.code(), &stderr)
            && confirm_keychain_item_missing(secret_ref_id)?
        {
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

#[derive(Debug)]
pub struct FileVaultSecretStore {
    vault_path: PathBuf,
    lock: Mutex<()>,
}

impl FileVaultSecretStore {
    #[must_use]
    pub fn new(vault_path: PathBuf) -> Self {
        Self {
            vault_path,
            lock: Mutex::new(()),
        }
    }

    fn key_file_path(&self) -> PathBuf {
        self.vault_path.with_extension("key")
    }

    fn load_or_init_master_key(&self) -> Result<[u8; 32], AppError> {
        let key_path = self.key_file_path();
        if key_path.exists() {
            if let Ok(hex) = fs::read_to_string(&key_path) {
                if let Some(decoded) = Self::decode_hex(hex.trim()) {
                    if let Ok(arr) = <[u8; 32]>::try_from(decoded) {
                        return Ok(arr);
                    }
                }
            }
        }
        if let Some(parent) = key_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| AppError::new(ErrorCode::SecretStoreError, e.to_string()))?;
        }
        let mut master = [0u8; 32];
        master[..16].copy_from_slice(Uuid::new_v4().as_bytes());
        master[16..].copy_from_slice(Uuid::new_v4().as_bytes());
        let tmp_key = key_path.with_extension("key.tmp");
        {
            let mut opts = fs::OpenOptions::new();
            opts.write(true).create(true).truncate(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            let mut file = opts
                .open(&tmp_key)
                .map_err(|e| AppError::new(ErrorCode::SecretStoreError, e.to_string()))?;
            file.write_all(Self::encode_hex(&master).as_bytes())
                .and_then(|()| file.sync_all())
                .map_err(|e| AppError::new(ErrorCode::SecretStoreError, e.to_string()))?;
        }
        fs::rename(&tmp_key, &key_path)
            .map_err(|e| AppError::new(ErrorCode::SecretStoreError, e.to_string()))?;
        Ok(master)
    }

    fn xor_stream(master_key: &[u8; 32], ref_id: &str, nonce: &[u8; 16], data: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(data.len());
        let mut counter = 0u64;
        while out.len() < data.len() {
            let mut hasher = Sha256::new();
            hasher.update(b"aiter-vault-enc-v1:");
            hasher.update(master_key);
            hasher.update(b":");
            hasher.update(ref_id.as_bytes());
            hasher.update(nonce);
            hasher.update(counter.to_le_bytes());
            let block = hasher.finalize();
            for &b in &block {
                if out.len() >= data.len() {
                    break;
                }
                out.push(data[out.len()] ^ b);
            }
            counter += 1;
        }
        out
    }

    fn compute_mac(
        master_key: &[u8; 32],
        ref_id: &str,
        nonce: &[u8; 16],
        cipher: &[u8],
    ) -> [u8; 32] {
        let mut hasher = Sha256::new();
        hasher.update(b"aiter-vault-mac-v1:");
        hasher.update(master_key);
        hasher.update(b":");
        hasher.update(ref_id.as_bytes());
        hasher.update(nonce);
        hasher.update(cipher);
        hasher.finalize().into()
    }

    fn encode_hex(bytes: &[u8]) -> String {
        let mut s = String::with_capacity(bytes.len() * 2);
        for b in bytes {
            let _ = write!(s, "{b:02x}");
        }
        s
    }

    fn decode_hex(hex: &str) -> Option<Vec<u8>> {
        if !hex.len().is_multiple_of(2) {
            return None;
        }
        let mut out = Vec::with_capacity(hex.len() / 2);
        let bytes = hex.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            let hi = char::from(bytes[i]).to_digit(16)?;
            let lo = char::from(bytes[i + 1]).to_digit(16)?;
            out.push(u8::try_from((hi << 4) | lo).ok()?);
            i += 2;
        }
        Some(out)
    }

    fn load_map(&self) -> Result<HashMap<String, String>, AppError> {
        if !self.vault_path.exists() {
            return Ok(HashMap::new());
        }
        let raw = fs::read_to_string(&self.vault_path)
            .map_err(|e| AppError::new(ErrorCode::SecretStoreError, e.to_string()))?;
        serde_json::from_str(&raw)
            .map_err(|e| AppError::new(ErrorCode::SecretStoreError, e.to_string()))
    }

    fn save_map(&self, map: &HashMap<String, String>) -> Result<(), AppError> {
        if let Some(parent) = self.vault_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| AppError::new(ErrorCode::SecretStoreError, e.to_string()))?;
        }
        let tmp_path = self.vault_path.with_extension("vault.tmp");
        let serialized = serde_json::to_vec(map)
            .map_err(|e| AppError::new(ErrorCode::SecretStoreError, e.to_string()))?;
        {
            let mut opts = fs::OpenOptions::new();
            opts.write(true).create(true).truncate(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            let mut file = opts
                .open(&tmp_path)
                .map_err(|e| AppError::new(ErrorCode::SecretStoreError, e.to_string()))?;
            file.write_all(&serialized)
                .and_then(|()| file.sync_all())
                .map_err(|e| AppError::new(ErrorCode::SecretStoreError, e.to_string()))?;
        }
        fs::rename(&tmp_path, &self.vault_path)
            .map_err(|e| AppError::new(ErrorCode::SecretStoreError, e.to_string()))
    }
}

impl SecretStore for FileVaultSecretStore {
    fn set_secret(&self, secret_ref_id: &str, value: &str) -> Result<(), AppError> {
        let _guard = self.lock.lock().map_err(|_| {
            AppError::new(ErrorCode::SecretStoreError, "Secret vault lock poisoned")
        })?;
        let master = self.load_or_init_master_key()?;
        let mut map = self.load_map()?;
        let nonce = *Uuid::new_v4().as_bytes();
        let cipher = Self::xor_stream(&master, secret_ref_id, &nonce, value.as_bytes());
        let mac = Self::compute_mac(&master, secret_ref_id, &nonce, &cipher);
        map.insert(
            secret_ref_id.to_string(),
            format!(
                "{}:{}:{}",
                Self::encode_hex(&nonce),
                Self::encode_hex(&cipher),
                Self::encode_hex(&mac)
            ),
        );
        self.save_map(&map)
    }

    fn get_secret(&self, secret_ref_id: &str) -> Result<Option<String>, AppError> {
        let _guard = self.lock.lock().map_err(|_| {
            AppError::new(ErrorCode::SecretStoreError, "Secret vault lock poisoned")
        })?;
        let map = self.load_map()?;
        let Some(encoded) = map.get(secret_ref_id) else {
            return Ok(None);
        };
        let parts: Vec<&str> = encoded.split(':').collect();
        if parts.len() != 3 {
            return Ok(None);
        }
        let Some(nonce_vec) = Self::decode_hex(parts[0]) else {
            return Ok(None);
        };
        let Ok(nonce): Result<[u8; 16], _> = nonce_vec.try_into() else {
            return Ok(None);
        };
        let Some(cipher) = Self::decode_hex(parts[1]) else {
            return Ok(None);
        };
        let Some(mac_vec) = Self::decode_hex(parts[2]) else {
            return Ok(None);
        };
        let master = self.load_or_init_master_key()?;
        let expected_mac = Self::compute_mac(&master, secret_ref_id, &nonce, &cipher);
        let diff = mac_vec
            .iter()
            .zip(expected_mac.iter())
            .fold(mac_vec.len() ^ expected_mac.len(), |acc, (a, b)| {
                acc | usize::from(a ^ b)
            });
        if diff != 0 {
            return Err(AppError::new(
                ErrorCode::SecretStoreError,
                "Secret vault integrity check failed",
            ));
        }
        let plain = Self::xor_stream(&master, secret_ref_id, &nonce, &cipher);
        String::from_utf8(plain)
            .map(Some)
            .map_err(|e| AppError::new(ErrorCode::SecretStoreError, e.to_string()))
    }

    fn delete_secret(&self, secret_ref_id: &str) -> Result<(), AppError> {
        let _guard = self.lock.lock().map_err(|_| {
            AppError::new(ErrorCode::SecretStoreError, "Secret vault lock poisoned")
        })?;
        let mut map = self.load_map()?;
        if map.remove(secret_ref_id).is_some() {
            self.save_map(&map)?;
        }
        Ok(())
    }
}

#[cfg(not(target_os = "macos"))]
#[derive(Debug)]
pub struct SystemWithVaultFallbackStore {
    vault: FileVaultSecretStore,
    #[cfg(target_os = "windows")]
    dpapi_lock: Mutex<()>,
}

#[cfg(not(target_os = "macos"))]
impl SystemWithVaultFallbackStore {
    #[must_use]
    pub fn new(vault_path: PathBuf) -> Self {
        Self {
            vault: FileVaultSecretStore::new(vault_path),
            #[cfg(target_os = "windows")]
            dpapi_lock: Mutex::new(()),
        }
    }

    #[cfg(target_os = "linux")]
    fn try_secret_tool_set(secret_ref_id: &str, value: &str) -> bool {
        if std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_none() {
            return false;
        }
        let Ok(mut child) = Command::new("secret-tool")
            .args([
                "store",
                "--label=Aiter",
                "service",
                KEYCHAIN_SERVICE,
                "account",
                secret_ref_id,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        else {
            return false;
        };
        if let Some(mut stdin) = child.stdin.take() {
            if stdin.write_all(value.as_bytes()).is_err() {
                return false;
            }
        }
        child.wait().is_ok_and(|s| s.success())
    }

    #[cfg(target_os = "linux")]
    fn try_secret_tool_get(secret_ref_id: &str) -> Option<String> {
        if std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_none() {
            return None;
        }
        let out = Command::new("secret-tool")
            .args([
                "lookup",
                "service",
                KEYCHAIN_SERVICE,
                "account",
                secret_ref_id,
            ])
            .output()
            .ok()?;
        out.status.success().then(|| {
            String::from_utf8_lossy(&out.stdout)
                .trim_end_matches(&['\r', '\n'][..])
                .to_string()
        })
    }

    #[cfg(target_os = "linux")]
    fn try_secret_tool_delete(secret_ref_id: &str) {
        if std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_some() {
            let _ = Command::new("secret-tool")
                .args([
                    "clear",
                    "service",
                    KEYCHAIN_SERVICE,
                    "account",
                    secret_ref_id,
                ])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    }
    #[cfg(target_os = "windows")]
    fn dpapi_protect(value: &str) -> Option<String> {
        let mut child = super::background_command("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Add-Type -AssemblyName System.Security; $s = [Console]::In.ReadToEnd(); $b = [System.Text.Encoding]::UTF8.GetBytes($s); $e = [System.Security.Cryptography.ProtectedData]::Protect($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser); [Convert]::ToBase64String($e)",
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        if let Some(mut stdin) = child.stdin.take() {
            if stdin.write_all(value.as_bytes()).is_err() {
                return None;
            }
        }
        let out = child.wait_with_output().ok()?;
        out.status
            .success()
            .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
            .filter(|s| !s.is_empty())
    }

    #[cfg(target_os = "windows")]
    fn dpapi_unprotect(b64_blob: &str) -> Option<String> {
        let mut child = super::background_command("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Add-Type -AssemblyName System.Security; $s = [Console]::In.ReadToEnd().Trim(); $e = [Convert]::FromBase64String($s); $b = [System.Security.Cryptography.ProtectedData]::Unprotect($e, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($b))",
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        if let Some(mut stdin) = child.stdin.take() {
            if stdin.write_all(b64_blob.as_bytes()).is_err() {
                return None;
            }
        }
        let out = child.wait_with_output().ok()?;
        out.status
            .success()
            .then(|| String::from_utf8_lossy(&out.stdout).to_string())
    }

    #[cfg(target_os = "windows")]
    fn dpapi_map_path(&self) -> PathBuf {
        self.vault.vault_path.with_extension("dpapi.json")
    }
}

#[cfg(not(target_os = "macos"))]
impl SecretStore for SystemWithVaultFallbackStore {
    fn set_secret(&self, secret_ref_id: &str, value: &str) -> Result<(), AppError> {
        #[cfg(target_os = "linux")]
        if Self::try_secret_tool_set(secret_ref_id, value) {
            let _ = self.vault.delete_secret(secret_ref_id);
            return Ok(());
        }
        #[cfg(target_os = "windows")]
        if let Some(blob) = Self::dpapi_protect(value) {
            let _guard = self.dpapi_lock.lock().map_err(|_| {
                AppError::new(ErrorCode::SecretStoreError, "DPAPI vault lock poisoned")
            })?;
            let path = self.dpapi_map_path();
            let mut map: HashMap<String, String> = fs::read_to_string(&path)
                .ok()
                .and_then(|raw| serde_json::from_str(&raw).ok())
                .unwrap_or_default();
            map.insert(secret_ref_id.to_string(), blob);
            crate::services::config_io::write_json_atomic(&path, &map)
                .map_err(|e| AppError::new(ErrorCode::SecretStoreError, e.message))?;
            let _ = self.vault.delete_secret(secret_ref_id);
            return Ok(());
        }
        self.vault.set_secret(secret_ref_id, value)
    }

    fn get_secret(&self, secret_ref_id: &str) -> Result<Option<String>, AppError> {
        #[cfg(target_os = "linux")]
        if let Some(val) = Self::try_secret_tool_get(secret_ref_id) {
            return Ok(Some(val));
        }
        #[cfg(target_os = "windows")]
        {
            let path = self.dpapi_map_path();
            if let Ok(raw) = fs::read_to_string(&path) {
                if let Ok(map) = serde_json::from_str::<HashMap<String, String>>(&raw) {
                    if let Some(blob) = map.get(secret_ref_id) {
                        if let Some(plain) = Self::dpapi_unprotect(blob) {
                            return Ok(Some(plain));
                        }
                    }
                }
            }
        }
        self.vault.get_secret(secret_ref_id)
    }

    fn delete_secret(&self, secret_ref_id: &str) -> Result<(), AppError> {
        #[cfg(target_os = "linux")]
        Self::try_secret_tool_delete(secret_ref_id);
        #[cfg(target_os = "windows")]
        if let Ok(_guard) = self.dpapi_lock.lock() {
            let path = self.dpapi_map_path();
            if let Ok(raw) = fs::read_to_string(&path) {
                if let Ok(mut map) = serde_json::from_str::<HashMap<String, String>>(&raw) {
                    if map.remove(secret_ref_id).is_some() {
                        let _ = crate::services::config_io::write_json_atomic(&path, &map);
                    }
                }
            }
        }
        self.vault.delete_secret(secret_ref_id)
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
        let vault_path = crate::services::platform::resolve_app_data_dir().join("secrets.vault");
        Arc::new(SystemWithVaultFallbackStore::new(vault_path))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_missing_keychain_item_allows_creation() {
        assert!(keychain_item_not_found(Some(44), "security: SecKeychainSearchCopyNext: 找不到指定的项目。\nfind-generic-password: returned -25300"));
        for (code, message) in [
            (50, "The specified keychain could not be found.\nfind-generic-password: returned -25294"),
            (37, "A default keychain could not be found.\nfind-generic-password: returned -25307"),
            (44, "find-generic-password: returned -67796"),
            (154, "find-generic-password: returned -60006"),
        ] {
            assert!(!keychain_item_not_found(Some(code), message));
        }
    }

    #[test]
    fn file_vault_secret_store_persists_across_instances() -> Result<(), AppError> {
        let dir = std::env::temp_dir().join(format!("aiter-vault-{}", Uuid::new_v4()));
        let vault_file = dir.join("secrets.vault");
        let writer = FileVaultSecretStore::new(vault_file.clone());
        assert_eq!(writer.get_secret("missing")?, None);
        writer.set_secret("db-ref-1", "p@ss:w0rd!\"\\")?;
        let raw_disk = fs::read_to_string(&vault_file).unwrap_or_default();
        assert!(!raw_disk.contains("p@ss:w0rd!"));

        let reader = FileVaultSecretStore::new(vault_file);
        assert_eq!(
            reader.get_secret("db-ref-1")?.as_deref(),
            Some("p@ss:w0rd!\"\\")
        );
        reader.delete_secret("db-ref-1")?;
        assert_eq!(reader.get_secret("db-ref-1")?, None);
        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }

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
