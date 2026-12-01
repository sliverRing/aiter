use std::sync::OnceLock;

use regex::Regex;

static PEM_RE: OnceLock<Option<Regex>> = OnceLock::new();
static BEARER_RE: OnceLock<Option<Regex>> = OnceLock::new();
static SK_KEY_RE: OnceLock<Option<Regex>> = OnceLock::new();
static KV_SECRET_RE: OnceLock<Option<Regex>> = OnceLock::new();
static URI_CREDS_RE: OnceLock<Option<Regex>> = OnceLock::new();
static GH_TOKEN_RE: OnceLock<Option<Regex>> = OnceLock::new();
static AWS_KEY_RE: OnceLock<Option<Regex>> = OnceLock::new();

pub fn redact_secrets(input: &str) -> String {
    let pem_re = PEM_RE.get_or_init(|| {
        Regex::new(
            r"(?s)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?-----END [A-Z0-9 ]*PRIVATE KEY-----",
        )
        .ok()
    });
    let bearer_re =
        BEARER_RE.get_or_init(|| Regex::new(r"(?i)\bBearer\s+[A-Za-z0-9._\-+=]{6,}").ok());
    let sk_re = SK_KEY_RE.get_or_init(|| Regex::new(r"\bsk-(?:ant-)?[A-Za-z0-9_\-]{16,}\b").ok());
    let kv_re = KV_SECRET_RE.get_or_init(|| {
        Regex::new(r#"(?i)\b([A-Z0-9_]*(?:TOKEN|API_KEY|SECRET|PASSWORD|PASSWD|PWD|ASKPASS_VALUE))\s*=\s*([^\s'"]+|'[^']*'|"[^"]*")"#)
            .ok()
    });
    let uri_re = URI_CREDS_RE.get_or_init(|| {
        Regex::new(r"(?i)\b((?:https?|postgres(?:ql)?|mysql|redis|rediss|mongodb(?:\+srv)?|ssh|sftp|ftp)://)([^:\s/@]+):([^\s/@]+)@")
            .ok()
    });
    let gh_re = GH_TOKEN_RE
        .get_or_init(|| Regex::new(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b").ok());
    let aws_re = AWS_KEY_RE.get_or_init(|| Regex::new(r"\bAKIA[0-9A-Z]{16}\b").ok());

    let mut out = input.to_string();
    if let Some(re) = pem_re.as_ref() {
        out = re
            .replace_all(
                &out,
                "-----BEGIN PRIVATE KEY-----\n[REDACTED]\n-----END PRIVATE KEY-----",
            )
            .into_owned();
    }
    if let Some(re) = bearer_re.as_ref() {
        out = re.replace_all(&out, "Bearer [REDACTED]").into_owned();
    }
    if let Some(re) = sk_re.as_ref() {
        out = re.replace_all(&out, "[REDACTED_KEY]").into_owned();
    }
    if let Some(re) = kv_re.as_ref() {
        out = re.replace_all(&out, "$1=[REDACTED]").into_owned();
    }
    if let Some(re) = uri_re.as_ref() {
        out = re.replace_all(&out, "$1$2:[REDACTED]@").into_owned();
    }
    if let Some(re) = gh_re.as_ref() {
        out = re.replace_all(&out, "[REDACTED_GH_TOKEN]").into_owned();
    }
    if let Some(re) = aws_re.as_ref() {
        out = re.replace_all(&out, "[REDACTED_AWS_KEY]").into_owned();
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_tokens_bearer_sk_keys_and_pem_blocks() {
        let raw = concat!(
            "export API_KEY=supersecret123 OPENAI_TOKEN=\"tok_abc\"\n",
            "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig\n",
            "key=sk-ant-1234567890abcdef1234\n",
            "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----"
        );
        let cleaned = redact_secrets(raw);
        assert!(!cleaned.contains("supersecret123"));
        assert!(!cleaned.contains("tok_abc"));
        assert!(!cleaned.contains("eyJhbGci"));
        assert!(!cleaned.contains("1234567890abcdef"));
        assert!(!cleaned.contains("MIIEowIBAAKCAQEA"));
        assert!(cleaned.contains("API_KEY=[REDACTED]"));
        assert!(cleaned.contains("Bearer [REDACTED]"));
        assert!(cleaned.contains("[REDACTED_KEY]"));
    }

    #[test]
    fn redacts_mysql_pwd_askpass_uri_github_and_aws_secrets() {
        let raw = concat!(
            "MYSQL_PWD=secret123 AITER_ASKPASS_VALUE='pass/123'\n",
            "postgres://admin:p@ss:word@db.example.com:5432/prod\n",
            "ghp_1234567890abcdefghij1234567890abcd\n",
            "AKIA1234567890ABCDEF"
        );
        let cleaned = redact_secrets(raw);
        assert!(!cleaned.contains("secret123"));
        assert!(!cleaned.contains("pass/123"));
        assert!(!cleaned.contains("p@ss"));
        assert!(!cleaned.contains("ghp_123456"));
        assert!(!cleaned.contains("AKIA123456"));
        assert!(cleaned.contains("MYSQL_PWD=[REDACTED]"));
        assert!(cleaned.contains("AITER_ASKPASS_VALUE=[REDACTED]"));
        assert!(cleaned.contains("postgres://admin:[REDACTED]@"));
        assert!(cleaned.contains("[REDACTED_GH_TOKEN]"));
        assert!(cleaned.contains("[REDACTED_AWS_KEY]"));
    }
}
