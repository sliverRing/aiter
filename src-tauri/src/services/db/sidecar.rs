use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::contracts::{
    CellMutation, DbConnectionConfig, DbConnectionTestResult, DbDriverStatusItem, DbDriverTier,
    DbEngine, DbQueryExecResult, DbSchemaTree, DriverCapabilities, ExecOptions, MutationReceipt,
    QueryResultSet, TablePageRequest,
};
use crate::error::{AppError, ErrorCode};
use crate::services::config_io::{read_json_or_default, write_json_atomic};
use crate::services::db::guard::{detect_unsafe_query_for_engine, is_write_sql_for_engine};
use crate::services::db::DbDriver;
use crate::services::platform::{background_command, canonicalize_clean};

const DRIVERS_MANIFEST_FILE: &str = "manifest.json";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SidecarManifest {
    #[serde(default)]
    installed: HashMap<String, InstalledSidecarRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InstalledSidecarRecord {
    engine: DbEngine,
    version: String,
    binary_path: String,
    sha256: String,
}

#[must_use]
pub fn engine_slug(engine: DbEngine) -> &'static str {
    match engine {
        DbEngine::Sqlite => "sqlite",
        DbEngine::Postgres => "postgres",
        DbEngine::Mysql => "mysql",
        DbEngine::Redis => "redis",
        DbEngine::Mongodb => "mongodb",
        DbEngine::Duckdb => "duckdb",
        DbEngine::Clickhouse => "clickhouse",
        DbEngine::Mssql => "mssql",
    }
}

#[must_use]
pub fn capabilities_for_engine(engine: DbEngine) -> DriverCapabilities {
    match engine {
        DbEngine::Redis => DriverCapabilities {
            supports_sql: false,
            supports_schemas: false,
            supports_explain: false,
            supports_mutations: false,
            supports_atomic_replace: false,
            supports_ddl: false,
            supports_redis: true,
            supports_cancel: false,
        },
        DbEngine::Mongodb => DriverCapabilities {
            supports_sql: false,
            supports_schemas: true,
            supports_explain: true,
            supports_mutations: true,
            supports_atomic_replace: false,
            supports_ddl: false,
            supports_redis: false,
            supports_cancel: true,
        },
        DbEngine::Sqlite | DbEngine::Postgres | DbEngine::Mysql => DriverCapabilities {
            supports_sql: true,
            supports_schemas: engine != DbEngine::Sqlite,
            supports_explain: true,
            supports_mutations: true,
            supports_atomic_replace: true,
            supports_ddl: true,
            supports_redis: false,
            supports_cancel: true,
        },
        DbEngine::Duckdb | DbEngine::Clickhouse | DbEngine::Mssql => DriverCapabilities {
            supports_sql: true,
            supports_schemas: true,
            supports_explain: true,
            supports_mutations: true,
            supports_atomic_replace: false,
            supports_ddl: true,
            supports_redis: false,
            supports_cancel: true,
        },
    }
}

pub fn compute_file_sha256(path: &Path) -> Result<String, AppError> {
    let mut file = File::open(path)
        .map_err(|e| AppError::new(ErrorCode::DbDriverError, format!("Cannot open driver: {e}")))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 65_536];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| AppError::new(ErrorCode::DbDriverError, e.to_string()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let mut hex = String::with_capacity(64);
    for byte in hasher.finalize() {
        let _ = std::fmt::Write::write_fmt(&mut hex, format_args!("{byte:02x}"));
    }
    Ok(hex)
}

pub struct SidecarRegistry {
    drivers_dir: PathBuf,
}

impl SidecarRegistry {
    #[must_use]
    pub fn new(data_dir: &Path) -> Self {
        Self {
            drivers_dir: data_dir.join("drivers"),
        }
    }

    fn manifest_path(&self) -> PathBuf {
        self.drivers_dir.join(DRIVERS_MANIFEST_FILE)
    }

    pub fn list_status(&self) -> Result<Vec<DbDriverStatusItem>, AppError> {
        let manifest: SidecarManifest = read_json_or_default(&self.manifest_path())?;
        let all_engines = [
            DbEngine::Sqlite,
            DbEngine::Postgres,
            DbEngine::Mysql,
            DbEngine::Redis,
            DbEngine::Duckdb,
            DbEngine::Mongodb,
            DbEngine::Clickhouse,
            DbEngine::Mssql,
        ];
        let mut items = Vec::with_capacity(all_engines.len());
        for eng in all_engines {
            let is_builtin = matches!(
                eng,
                DbEngine::Sqlite | DbEngine::Postgres | DbEngine::Mysql | DbEngine::Redis
            );
            if is_builtin {
                items.push(DbDriverStatusItem {
                    engine: eng,
                    tier: DbDriverTier::Builtin,
                    installed: true,
                    version: Some("builtin".to_string()),
                    binary_path: None,
                    sha256: None,
                    capabilities: capabilities_for_engine(eng),
                });
                continue;
            }
            let slug = engine_slug(eng);
            let rec = manifest.installed.get(slug).and_then(|r| {
                let p = Path::new(&r.binary_path);
                p.is_file().then_some(r)
            });
            items.push(DbDriverStatusItem {
                engine: eng,
                tier: DbDriverTier::Sidecar,
                installed: rec.is_some(),
                version: rec.map(|r| r.version.clone()),
                binary_path: rec.map(|r| r.binary_path.clone()),
                sha256: rec.map(|r| r.sha256.clone()),
                capabilities: capabilities_for_engine(eng),
            });
        }
        Ok(items)
    }

    #[allow(clippy::too_many_lines)]
    pub fn install_from_source(
        &self,
        engine: DbEngine,
        source_url_or_path: &str,
        expected_sha256: Option<&str>,
        version: Option<&str>,
    ) -> Result<DbDriverStatusItem, AppError> {
        if matches!(
            engine,
            DbEngine::Sqlite | DbEngine::Postgres | DbEngine::Mysql | DbEngine::Redis
        ) {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Engine uses a built-in Tier 1 driver",
            ));
        }
        let slug = engine_slug(engine);
        fs::create_dir_all(&self.drivers_dir)
            .map_err(|e| AppError::new(ErrorCode::DbDriverError, e.to_string()))?;
        let dest = self
            .drivers_dir
            .join(format!("aiter-db-{slug}{}", std::env::consts::EXE_SUFFIX));

        let src = source_url_or_path.trim();
        let is_https = src.starts_with("https://");
        if src.starts_with("http://") {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Insecure http:// sidecar downloads are not permitted; use https:// with SHA-256",
            ));
        }
        if is_https {
            if expected_sha256.map(str::trim).is_none_or(str::is_empty) {
                return Err(AppError::new(
                    ErrorCode::InvalidInput,
                    "expected_sha256 is required for HTTPS sidecar downloads",
                ));
            }
            let curl_name = format!("curl{}", std::env::consts::EXE_SUFFIX);
            let curl_bin = std::env::var_os("PATH")
                .and_then(|paths| {
                    std::env::split_paths(&paths)
                        .map(|dir| dir.join(&curl_name))
                        .find(|p| p.is_file())
                })
                .unwrap_or_else(|| PathBuf::from(&curl_name));
            let status = background_command(curl_bin)
                .args(["-fsSL", "--max-time", "120", "-o"])
                .arg(&dest)
                .arg(src)
                .status()
                .map_err(|e| {
                    AppError::new(
                        ErrorCode::DbDriverError,
                        format!("Failed to invoke curl: {e}"),
                    )
                })?;
            if !status.success() {
                let _ = fs::remove_file(&dest);
                return Err(AppError::new(
                    ErrorCode::DbDriverError,
                    format!("Download failed for {slug} sidecar driver"),
                ));
            }
        } else {
            let local_src = Path::new(src);
            if !local_src.is_file() {
                return Err(AppError::new(
                    ErrorCode::DbDriverError,
                    format!("Sidecar binary not found at {}", local_src.display()),
                ));
            }
            fs::copy(local_src, &dest)
                .map_err(|e| AppError::new(ErrorCode::DbDriverError, e.to_string()))?;
        }

        let actual_sha = compute_file_sha256(&dest)?;
        if let Some(expected) = expected_sha256.map(str::trim).filter(|s| !s.is_empty()) {
            if !actual_sha.eq_ignore_ascii_case(expected) {
                let _ = fs::remove_file(&dest);
                return Err(AppError::new(
                    ErrorCode::DbDriverError,
                    format!("SHA-256 verification failed (got {actual_sha}, expected {expected})"),
                ));
            }
        }

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&dest, fs::Permissions::from_mode(0o755));
        }

        let ver = version
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("1.0.0")
            .to_string();
        let rec = InstalledSidecarRecord {
            engine,
            version: ver.clone(),
            binary_path: dest.to_string_lossy().to_string(),
            sha256: actual_sha.clone(),
        };
        let mut manifest: SidecarManifest = read_json_or_default(&self.manifest_path())?;
        manifest.installed.insert(slug.to_string(), rec.clone());
        write_json_atomic(&self.manifest_path(), &manifest)?;

        Ok(DbDriverStatusItem {
            engine,
            tier: DbDriverTier::Sidecar,
            installed: true,
            version: Some(ver),
            binary_path: Some(rec.binary_path),
            sha256: Some(actual_sha),
            capabilities: capabilities_for_engine(engine),
        })
    }

    pub fn resolve_verified_binary(&self, engine: DbEngine) -> Result<PathBuf, AppError> {
        let manifest: SidecarManifest = read_json_or_default(&self.manifest_path())?;
        let slug = engine_slug(engine);
        let rec = manifest.installed.get(slug).ok_or_else(|| {
            AppError::new(
                ErrorCode::DbDriverError,
                format!("Sidecar driver for {slug} is not installed"),
            )
        })?;
        let path = PathBuf::from(&rec.binary_path);
        if !path.is_file() {
            return Err(AppError::new(
                ErrorCode::DbDriverError,
                format!("Sidecar driver binary missing: {}", path.display()),
            ));
        }
        let canon_dir = canonicalize_clean(&self.drivers_dir).map_err(|e| {
            AppError::new(
                ErrorCode::DbDriverError,
                format!("Invalid sidecar drivers directory: {e}"),
            )
        })?;
        let canon_bin = canonicalize_clean(&path).map_err(|e| {
            AppError::new(
                ErrorCode::DbDriverError,
                format!("Invalid sidecar binary path: {e}"),
            )
        })?;
        if !canon_bin.starts_with(&canon_dir) {
            return Err(AppError::new(
                ErrorCode::PathOutOfBounds,
                "Sidecar driver binary escapes managed drivers directory",
            ));
        }
        let actual = compute_file_sha256(&canon_bin)?;
        if !actual.eq_ignore_ascii_case(&rec.sha256) {
            return Err(AppError::new(
                ErrorCode::DbDriverError,
                format!("Sidecar driver SHA-256 mismatch for {slug}"),
            ));
        }
        Ok(canon_bin)
    }
}

pub struct SidecarDbDriver {
    binary_path: PathBuf,
    config: DbConnectionConfig,
    password: Option<String>,
    env_map: Option<HashMap<String, String>>,
}

impl SidecarDbDriver {
    #[must_use]
    pub fn new(binary_path: PathBuf, config: DbConnectionConfig, password: Option<String>) -> Self {
        Self {
            binary_path,
            config,
            password,
            env_map: None,
        }
    }

    #[must_use]
    pub fn with_env_map(mut self, env_map: Option<HashMap<String, String>>) -> Self {
        self.env_map = env_map;
        self
    }

    fn rpc_call<R: serde::de::DeserializeOwned>(
        &self,
        method: &str,
        params: &serde_json::Value,
    ) -> Result<R, AppError> {
        let mut cmd = background_command(&self.binary_path);
        if let Some(map) = &self.env_map {
            cmd.envs(map);
        }
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| {
                AppError::new(
                    ErrorCode::DbDriverError,
                    format!("Sidecar spawn failed: {e}"),
                )
            })?;

        let req = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": method,
            "params": {
                "config": self.config,
                "password": self.password,
                "payload": params,
            }
        });
        if let Some(mut stdin) = child.stdin.take() {
            let line = serde_json::to_string(&req)
                .map_err(|e| AppError::new(ErrorCode::DbDriverError, e.to_string()))?;
            stdin
                .write_all(format!("{line}\n").as_bytes())
                .map_err(|e| AppError::new(ErrorCode::DbDriverError, e.to_string()))?;
        }
        let timed = crate::services::env_probe::wait_child_with_timeout(
            child,
            std::time::Duration::from_secs(30),
            4 * 1024 * 1024,
        )
        .map_err(|e| AppError::new(ErrorCode::DbDriverError, format!("Sidecar RPC failed: {e}")))?;
        if timed.timed_out {
            return Err(AppError::new(
                ErrorCode::Timeout,
                "Sidecar JSON-RPC call timed out",
            ));
        }
        let raw_stdout = String::from_utf8_lossy(&timed.stdout);
        let line = raw_stdout.lines().next().unwrap_or("");

        let resp: serde_json::Value = serde_json::from_str(line.trim()).map_err(|e| {
            AppError::new(
                ErrorCode::DbDriverError,
                format!("Invalid sidecar JSON-RPC response: {e}"),
            )
        })?;
        if let Some(err) = resp.get("error") {
            let msg = err
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("Sidecar RPC error");
            return Err(AppError::new(ErrorCode::DbDriverError, msg));
        }
        let result_val = resp.get("result").cloned().ok_or_else(|| {
            AppError::new(ErrorCode::DbDriverError, "Sidecar JSON-RPC missing result")
        })?;
        serde_json::from_value(result_val)
            .map_err(|e| AppError::new(ErrorCode::DbDriverError, e.to_string()))
    }

    pub fn test_connection(&self) -> DbConnectionTestResult {
        let start = std::time::Instant::now();
        match self.rpc_call::<serde_json::Value>("ping", &serde_json::json!({})) {
            Ok(v) => DbConnectionTestResult {
                ok: true,
                latency_ms: u64::try_from(start.elapsed().as_millis()).unwrap_or(0),
                server_version: v
                    .get("version")
                    .and_then(|s| s.as_str())
                    .map(ToString::to_string),
                message: "Connected".to_string(),
            },
            Err(e) => DbConnectionTestResult {
                ok: false,
                latency_ms: u64::try_from(start.elapsed().as_millis()).unwrap_or(0),
                server_version: None,
                message: e.message,
            },
        }
    }
}

impl DbDriver for SidecarDbDriver {
    fn capabilities(&self) -> DriverCapabilities {
        capabilities_for_engine(self.config.engine)
    }

    fn inspect_schema(&self, target: Option<&str>) -> Result<DbSchemaTree, AppError> {
        self.rpc_call("inspect_schema", &serde_json::json!({ "target": target }))
    }

    fn query_table_page(&self, req: &TablePageRequest) -> Result<QueryResultSet, AppError> {
        self.rpc_call("query_table_page", &serde_json::json!(req))
    }

    fn execute_query(
        &self,
        query_id: &str,
        sql: &str,
        opts: &ExecOptions,
        read_only: bool,
    ) -> Result<DbQueryExecResult, AppError> {
        if read_only && is_write_sql_for_engine(sql, self.config.engine) {
            return Err(AppError::new(
                ErrorCode::DbReadOnlyBlocked,
                "Write statement blocked by read-only protection",
            ));
        }
        if !opts.confirm_unsafe {
            if let Some(finding) = detect_unsafe_query_for_engine(sql, self.config.engine) {
                return Ok(DbQueryExecResult {
                    query_id: query_id.to_string(),
                    result_sets: Vec::new(),
                    elapsed_ms: 0,
                    explain_plan_json: None,
                    requires_unsafe_confirm: true,
                    risk_kind: Some(finding.kind),
                    risk_preview_sql: Some(finding.preview_sql),
                });
            }
        }
        self.rpc_call(
            "execute_query",
            &serde_json::json!({
                "queryId": query_id,
                "sql": sql,
                "options": opts,
                "readOnly": read_only
            }),
        )
    }

    fn apply_mutations(
        &self,
        mutations: &[CellMutation],
        read_only: bool,
    ) -> Result<MutationReceipt, AppError> {
        if read_only {
            return Err(AppError::new(
                ErrorCode::DbReadOnlyBlocked,
                "Mutations blocked by read-only protection",
            ));
        }
        self.rpc_call(
            "apply_mutations",
            &serde_json::json!({ "mutations": mutations, "readOnly": read_only }),
        )
    }

    fn cancel_running(&self, query_id: &str) -> Result<(), AppError> {
        let _: serde_json::Value = self.rpc_call(
            "cancel_running",
            &serde_json::json!({ "queryId": query_id }),
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use uuid::Uuid;

    use super::*;

    #[test]
    fn installs_verifies_sha256_and_rejects_mismatch() -> Result<(), AppError> {
        let dir = std::env::temp_dir().join(format!("aiter-sidecar-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        // The registry installs a native .exe on Windows, so use a real executable everywhere.
        let mock_bin = dir.join(format!("mock-duckdb{}", std::env::consts::EXE_SUFFIX));
        let source = dir.join("mock_duckdb.rs");
        fs::write(
            &source,
            r##"
fn main() -> std::io::Result<()> {
    std::io::stdin().read_line(&mut String::new())?;
    println!("{}", r#"{"jsonrpc":"2.0","id":1,"result":{"version":"DuckDB 1.1"}}"#);
    Ok(())
}
"##,
        )
        .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        let status = background_command("rustc")
            .arg(&source)
            .arg("-o")
            .arg(&mock_bin)
            .status()
            .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        assert!(status.success());

        let registry = SidecarRegistry::new(&dir);
        let bad = registry.install_from_source(
            DbEngine::Duckdb,
            &mock_bin.to_string_lossy(),
            Some("0000deadbeef"),
            Some("1.1.0"),
        );
        assert!(matches!(bad, Err(e) if e.code == ErrorCode::DbDriverError));

        let real_hash = compute_file_sha256(&mock_bin)?;
        let installed = registry.install_from_source(
            DbEngine::Duckdb,
            &mock_bin.to_string_lossy(),
            Some(&real_hash),
            Some("1.1.0"),
        )?;
        assert!(installed.installed);
        assert_eq!(installed.sha256.as_deref(), Some(real_hash.as_str()));

        let resolved = registry.resolve_verified_binary(DbEngine::Duckdb)?;
        let cfg = DbConnectionConfig {
            id: "duck-1".to_string(),
            name: "Duck".to_string(),
            engine: DbEngine::Duckdb,
            env_tag: crate::contracts::DbEnvTag::Dev,
            host: None,
            port: None,
            database: None,
            username: None,
            file_path: Some(":memory:".to_string()),
            ssl_mode: crate::contracts::DbSslMode::Disable,
            ca_cert_path: None,
            ssh_host_id: None,
            secret_ref_id: None,
            tls_secret_ref_id: None,
            read_only: false,
            mcp_readonly_allowed: false,
            pinned_project_roots: vec![],
            workbench_visible: false,
            redis_db: None,
            extra_params: HashMap::new(),
        };
        let drv = SidecarDbDriver::new(resolved, cfg, None);
        let ping = drv.test_connection();
        assert!(ping.ok);
        assert_eq!(ping.server_version.as_deref(), Some("DuckDB 1.1"));

        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }
}
