use std::path::Path;

const SENSITIVE_EXACT_NAMES: &[&str] = &[
    ".env",
    ".npmrc",
    ".netrc",
    ".pypirc",
    ".dockercfg",
    "id_rsa",
    "id_ed25519",
    "id_ecdsa",
    "id_dsa",
];

const SENSITIVE_EXTS: &[&str] = &["pem", "key", "p12", "pfx", "jks", "keystore"];

pub fn is_sensitive_path(raw: &str) -> bool {
    let norm = raw.trim().replace('\\', "/").to_ascii_lowercase();
    if norm.is_empty() {
        return false;
    }
    if norm == ".git/config"
        || norm.ends_with("/.git/config")
        || norm.contains("/.ssh/")
        || norm.starts_with(".ssh/")
        || norm.contains("/.gnupg/")
        || norm.starts_with(".gnupg/")
    {
        return true;
    }
    let file_name = Path::new(&norm)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    if file_name.is_empty() {
        return false;
    }
    if SENSITIVE_EXACT_NAMES.contains(&file_name)
        || file_name.starts_with(".env.")
        || file_name.starts_with("id_rsa.")
        || file_name.starts_with("id_ed25519.")
        || file_name.starts_with("id_ecdsa.")
        || file_name.starts_with("id_dsa.")
    {
        return true;
    }
    if let Some(ext) = Path::new(file_name).extension().and_then(|e| e.to_str()) {
        if SENSITIVE_EXTS.contains(&ext) {
            return true;
        }
    }
    file_name.contains("secret")
        || file_name.contains("credential")
        || file_name.contains("private_key")
}

#[cfg(test)]
mod tests {
    use super::is_sensitive_path;

    #[test]
    fn blocks_sensitive_files_and_allows_normal_source_files() {
        assert!(is_sensitive_path(".env"));
        assert!(is_sensitive_path("apps/web/.env.production"));
        assert!(is_sensitive_path("certs/prod.pem"));
        assert!(is_sensitive_path("certs/server.key"));
        assert!(is_sensitive_path(".ssh/id_ed25519"));
        assert!(is_sensitive_path(".git/config"));
        assert!(is_sensitive_path("config/client_secret.json"));
        assert!(is_sensitive_path("credentials.toml"));

        assert!(!is_sensitive_path("src/App.tsx"));
        assert!(!is_sensitive_path("src-tauri/src/lib.rs"));
        assert!(!is_sensitive_path("docs/environment-setup.md"));
    }
}
