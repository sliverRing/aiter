use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};

use uuid::Uuid;

use crate::contracts::{
    DbCompetitorApp, DbConnectionConfig, DbConnectionSaveRequest, DbDiscoveredSource, DbEngine,
    DbEnvTag, DbImportedConnectionCandidate, DbParsedUri, DbSourceOrigin, DbSslMode,
};
use crate::error::{AppError, ErrorCode};
use crate::services::config_io::write_json_atomic;
use crate::services::platform::secret_store::SecretStore;
use crate::services::platform::{canonicalize_clean, normalize_path_key};

pub const DB_CONNECTIONS_FILE: &str = "connections.json";

pub fn normalize_scope_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let clean = canonicalize_clean(trimmed)
        .map_or_else(|_| trimmed.to_string(), |p| p.to_string_lossy().to_string());
    normalize_path_key(&clean)
}

fn connection_matches_scope(conn: &DbConnectionConfig, normalized_project: Option<&str>) -> bool {
    match normalized_project {
        Some(project) => {
            let target_key = normalize_path_key(project);
            conn.pinned_project_roots
                .iter()
                .any(|p| normalize_scope_path(p) == target_key)
        }
        None => conn.pinned_project_roots.is_empty() || conn.workbench_visible,
    }
}

#[must_use]
pub fn redact_uri_password(raw: &str) -> String {
    let Some(scheme_sep) = raw.find("://") else {
        return raw.to_string();
    };
    let after_scheme = &raw[scheme_sep + 3..];
    let authority_end = after_scheme
        .find(['/', '?', '#'])
        .unwrap_or(after_scheme.len());
    let authority = &after_scheme[..authority_end];
    let Some(at_idx) = authority.rfind('@') else {
        return raw.to_string();
    };
    let userinfo = &authority[..at_idx];
    let Some(colon_idx) = userinfo.find(':') else {
        return raw.to_string();
    };
    let user = &userinfo[..colon_idx];
    let host_and_rest = &after_scheme[at_idx..];
    format!("{}://{user}:***{host_and_rest}", &raw[..scheme_sep])
}

#[must_use]
pub fn resolve_discovered_env_password(project_root: &Path, source_id: &str) -> Option<String> {
    let rest = source_id.strip_prefix("env:")?;
    let (env_name, target_key) = rest.split_once(':')?;
    if !matches!(
        env_name,
        ".env" | ".env.local" | ".env.development" | ".env.staging"
    ) {
        return None;
    }
    let content = fs::read_to_string(project_root.join(env_name)).ok()?;
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line.strip_prefix("export ").unwrap_or(line).trim();
        let Some((key, raw_val)) = line.split_once('=') else {
            continue;
        };
        if key.trim().eq_ignore_ascii_case(target_key) {
            let val = raw_val.trim().trim_matches('"').trim_matches('\'');
            if let Ok(parsed) = parse_connection_uri(val) {
                return parsed.password;
            }
        }
    }
    None
}

#[derive(Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConnectionsFilePayload {
    #[serde(default)]
    connections: Vec<DbConnectionConfig>,
}

pub struct DbConnectionStore {
    file_path: PathBuf,
    secret_store: Arc<dyn SecretStore>,
    lock: Mutex<()>,
}

impl DbConnectionStore {
    #[must_use]
    pub fn new(data_dir: &Path, secret_store: Arc<dyn SecretStore>) -> Self {
        Self {
            file_path: data_dir.join(DB_CONNECTIONS_FILE),
            secret_store,
            lock: Mutex::new(()),
        }
    }

    pub fn list(&self) -> Result<Vec<DbConnectionConfig>, AppError> {
        let _guard = self
            .lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::ConfigIoError, "DB connections lock poisoned"))?;
        self.read_locked()
    }

    pub fn list_scoped(
        &self,
        project_root: Option<&str>,
    ) -> Result<Vec<DbConnectionConfig>, AppError> {
        let all = self.list()?;
        let normalized_scope = project_root
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(normalize_scope_path);
        Ok(all
            .into_iter()
            .filter(|conn| connection_matches_scope(conn, normalized_scope.as_deref()))
            .collect())
    }

    pub fn get(&self, id: &str) -> Result<DbConnectionConfig, AppError> {
        self.list()?
            .into_iter()
            .find(|c| c.id == id)
            .ok_or_else(|| {
                AppError::with_param(ErrorCode::DbError, "Connection not found", "id", id)
            })
    }

    #[allow(clippy::too_many_lines)]
    pub fn save(&self, mut req: DbConnectionSaveRequest) -> Result<DbConnectionConfig, AppError> {
        let _guard = self
            .lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::ConfigIoError, "DB connections lock poisoned"))?;
        let mut list = self.read_locked()?;
        if req.config.name.trim().is_empty() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Connection name is required",
            ));
        }

        if req.config.env_tag == DbEnvTag::Prod {
            req.config.read_only = true;
            req.config.mcp_readonly_allowed = false;
        }
        req.config.pinned_project_roots = req
            .config
            .pinned_project_roots
            .iter()
            .map(|p| p.trim())
            .filter(|p| !p.is_empty())
            .map(normalize_scope_path)
            .collect();

        if req.config.id.trim().is_empty() {
            let candidate_tuple = connection_five_tuple(&req.config);
            let trimmed_name = req.config.name.trim();
            let matched_existing = list
                .iter()
                .find(|c| {
                    connection_five_tuple(c) == candidate_tuple
                        && c.name.trim().eq_ignore_ascii_case(trimmed_name)
                })
                .or_else(|| {
                    list.iter().find(|c| {
                        connection_five_tuple(c) == candidate_tuple
                            && c.pinned_project_roots == req.config.pinned_project_roots
                            && c.ssh_host_id == req.config.ssh_host_id
                    })
                });
            if let Some(existing) = matched_existing {
                req.config.id = existing.id.clone();
                let had_unscoped = existing.pinned_project_roots.is_empty()
                    || req.config.pinned_project_roots.is_empty();
                for root in &existing.pinned_project_roots {
                    if !req.config.pinned_project_roots.contains(root) {
                        req.config.pinned_project_roots.push(root.clone());
                    }
                }
                req.config.workbench_visible |= existing.workbench_visible || had_unscoped;
                if req.config.secret_ref_id.is_none() && !req.clear_password {
                    req.config.secret_ref_id = existing.secret_ref_id.clone();
                }
                if req.config.tls_secret_ref_id.is_none() && !req.clear_tls_passphrase {
                    req.config.tls_secret_ref_id = existing.tls_secret_ref_id.clone();
                }
            } else {
                req.config.id = format!("db-{}", Uuid::new_v4().simple());
            }
        }

        let pw_ref = format!("db:{}:password", req.config.id);
        if req.clear_password {
            self.secret_store.delete_secret(&pw_ref)?;
            req.config.secret_ref_id = None;
        } else if let Some(pw) = req.password.as_deref().filter(|s| !s.is_empty()) {
            self.secret_store.set_secret(&pw_ref, pw)?;
            req.config.secret_ref_id = Some(pw_ref);
        }

        let tls_ref = format!("db:{}:tls", req.config.id);
        if req.clear_tls_passphrase {
            self.secret_store.delete_secret(&tls_ref)?;
            req.config.tls_secret_ref_id = None;
        } else if let Some(pass) = req.tls_passphrase.as_deref().filter(|s| !s.is_empty()) {
            self.secret_store.set_secret(&tls_ref, pass)?;
            req.config.tls_secret_ref_id = Some(tls_ref);
        }

        let saved = req.config.clone();
        if let Some(pos) = list.iter().position(|c| c.id == saved.id) {
            list[pos] = saved.clone();
        } else {
            list.push(saved.clone());
        }
        self.write_locked(&list)?;
        Ok(saved)
    }

    pub fn delete(&self, id: &str) -> Result<(), AppError> {
        let _guard = self
            .lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::ConfigIoError, "DB connections lock poisoned"))?;
        let mut list = self.read_locked()?;
        let before = list.len();
        list.retain(|c| c.id != id);
        if list.len() != before {
            self.write_locked(&list)?;
        }
        let _ = self
            .secret_store
            .delete_secret(&format!("db:{id}:password"));
        let _ = self.secret_store.delete_secret(&format!("db:{id}:tls"));
        Ok(())
    }

    pub fn resolve_password(&self, conn: &DbConnectionConfig) -> Result<Option<String>, AppError> {
        let Some(ref_id) = conn.secret_ref_id.as_deref() else {
            return Ok(None);
        };
        self.secret_store.get_secret(ref_id)
    }

    pub fn resolve_tls_passphrase(
        &self,
        conn: &DbConnectionConfig,
    ) -> Result<Option<String>, AppError> {
        let Some(ref_id) = conn.tls_secret_ref_id.as_deref() else {
            return Ok(None);
        };
        self.secret_store.get_secret(ref_id)
    }

    fn read_locked(&self) -> Result<Vec<DbConnectionConfig>, AppError> {
        if !self.file_path.is_file() {
            return Ok(Vec::new());
        }
        let raw = fs::read_to_string(&self.file_path)
            .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
        let parsed: ConnectionsFilePayload = serde_json::from_str(&raw)
            .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
        Ok(parsed.connections)
    }

    fn write_locked(&self, connections: &[DbConnectionConfig]) -> Result<(), AppError> {
        let payload = ConnectionsFilePayload {
            connections: connections.to_vec(),
        };
        write_json_atomic(&self.file_path, &payload)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&self.file_path, fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }
}

#[must_use]
pub fn suggest_env_tag(host_or_name: &str) -> DbEnvTag {
    let lower = host_or_name.to_ascii_lowercase();
    if lower.contains("prod") || lower.contains("prd") || lower.contains("rds.amazonaws.com") {
        DbEnvTag::Prod
    } else if lower.contains("stag") || lower.contains("uat") || lower.contains("qa") {
        DbEnvTag::Staging
    } else {
        DbEnvTag::Dev
    }
}

#[allow(clippy::too_many_lines)]
pub fn parse_connection_uri(raw: &str) -> Result<DbParsedUri, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Connection URI is empty",
        ));
    }

    // Handle bare file path for SQLite / DuckDB
    if !trimmed.contains("://") {
        let lower = trimmed.to_ascii_lowercase();
        let engine = if lower.ends_with(".duckdb") {
            DbEngine::Duckdb
        } else {
            DbEngine::Sqlite
        };
        let label = Path::new(trimmed)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("local.db")
            .to_string();
        return Ok(DbParsedUri {
            engine,
            host: None,
            port: None,
            database: None,
            username: None,
            password: None,
            file_path: Some(trimmed.to_string()),
            ssl_mode: DbSslMode::Disable,
            suggested_env_tag: DbEnvTag::Dev,
            suggested_name: label,
            redis_db: None,
            extra_params: HashMap::new(),
        });
    }

    let (scheme, rest) = trimmed
        .split_once("://")
        .ok_or_else(|| AppError::new(ErrorCode::InvalidInput, "Invalid connection URI syntax"))?;
    let scheme_lower = scheme.to_ascii_lowercase();
    let engine = match scheme_lower.as_str() {
        "postgres" | "postgresql" => DbEngine::Postgres,
        "mysql" | "mariadb" => DbEngine::Mysql,
        "redis" | "rediss" => DbEngine::Redis,
        "mongodb" | "mongodb+srv" => DbEngine::Mongodb,
        "sqlite" | "file" => DbEngine::Sqlite,
        "clickhouse" => DbEngine::Clickhouse,
        "sqlserver" | "mssql" => DbEngine::Mssql,
        "duckdb" => DbEngine::Duckdb,
        _ => {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                format!("Unsupported connection URI scheme: {scheme}"),
            ));
        }
    };

    if matches!(engine, DbEngine::Sqlite | DbEngine::Duckdb) {
        let path_part = rest.split('?').next().unwrap_or(rest).trim();
        let raw_clean = path_part.strip_prefix("localhost").unwrap_or(path_part);
        let b = raw_clean.as_bytes();
        let clean = if b.len() >= 3 && b[0] == b'/' && b[1].is_ascii_alphabetic() && b[2] == b':' {
            &raw_clean[1..]
        } else {
            raw_clean
        };
        let label = Path::new(clean)
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("sqlite")
            .to_string();
        return Ok(DbParsedUri {
            engine,
            host: None,
            port: None,
            database: None,
            username: None,
            password: None,
            file_path: Some(clean.to_string()),
            ssl_mode: DbSslMode::Disable,
            suggested_env_tag: DbEnvTag::Dev,
            suggested_name: label,
            redis_db: None,
            extra_params: HashMap::new(),
        });
    }

    let (authority_and_path, query_part) = rest.split_once('?').unwrap_or((rest, ""));
    let (authority, path_raw) = authority_and_path
        .split_once('/')
        .unwrap_or((authority_and_path, ""));

    let (userinfo, hostport) = match authority.rsplit_once('@') {
        Some((ui, hp)) => (Some(ui), hp),
        None => (None, authority),
    };

    let (username, password) = match userinfo {
        Some(ui) => match ui.split_once(':') {
            Some((u, p)) => (
                Some(percent_decode(u)).filter(|s| !s.is_empty()),
                Some(percent_decode(p)).filter(|s| !s.is_empty()),
            ),
            None => (Some(percent_decode(ui)).filter(|s| !s.is_empty()), None),
        },
        None => (None, None),
    };

    let (host, port) = parse_host_port(hostport, default_port_for_engine(engine));

    let mut extra_params = HashMap::new();
    let mut ssl_mode = if scheme_lower == "rediss" || scheme_lower == "mongodb+srv" {
        DbSslMode::Require
    } else {
        DbSslMode::Disable
    };
    for pair in query_part.split('&').filter(|p| !p.is_empty()) {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let key = percent_decode(k);
        let val = percent_decode(v);
        if key.eq_ignore_ascii_case("sslmode") || key.eq_ignore_ascii_case("ssl-mode") {
            ssl_mode = match val.to_ascii_lowercase().as_str() {
                "verify-full" => DbSslMode::VerifyFull,
                "verify-ca" => DbSslMode::VerifyCa,
                "require" | "required" => DbSslMode::Require,
                "prefer" | "preferred" => DbSslMode::Prefer,
                _ => DbSslMode::Disable,
            };
        } else if key.eq_ignore_ascii_case("ssl") && (val == "true" || val == "1") {
            ssl_mode = DbSslMode::Require;
        } else {
            extra_params.insert(key, val);
        }
    }

    let path_clean = percent_decode(path_raw.trim_matches('/'));
    let (database, redis_db) = if engine == DbEngine::Redis {
        let db_idx = path_clean.parse::<u32>().ok().unwrap_or(0);
        (Some(format!("db{db_idx}")), Some(db_idx))
    } else {
        ((!path_clean.is_empty()).then_some(path_clean.clone()), None)
    };

    let suggested_env_tag = suggest_env_tag(&format!(
        "{} {}",
        host.as_deref().unwrap_or(""),
        database.as_deref().unwrap_or("")
    ));
    let suggested_name = match (&host, &database) {
        (Some(h), Some(d)) if !d.is_empty() => format!("{d}@{h}"),
        (Some(h), _) => h.clone(),
        _ => "database".to_string(),
    };

    Ok(DbParsedUri {
        engine,
        host,
        port,
        database,
        username,
        password,
        file_path: None,
        ssl_mode,
        suggested_env_tag,
        suggested_name,
        redis_db,
        extra_params,
    })
}

fn default_port_for_engine(engine: DbEngine) -> Option<u16> {
    match engine {
        DbEngine::Sqlite | DbEngine::Duckdb => None,
        DbEngine::Postgres => Some(5432),
        DbEngine::Mysql => Some(3306),
        DbEngine::Redis => Some(6379),
        DbEngine::Mongodb => Some(27017),
        DbEngine::Clickhouse => Some(8123),
        DbEngine::Mssql => Some(1433),
    }
}

fn parse_host_port(raw: &str, default_port: Option<u16>) -> (Option<String>, Option<u16>) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return (Some("127.0.0.1".to_string()), default_port);
    }
    if trimmed.starts_with('[') {
        if let Some(end) = trimmed.find(']') {
            let host = trimmed[1..end].to_string();
            let port = trimmed[end + 1..]
                .strip_prefix(':')
                .and_then(|p| p.parse::<u16>().ok())
                .or(default_port);
            return (Some(host), port);
        }
    }
    if let Some((h, p)) = trimmed.rsplit_once(':') {
        if let Ok(port_num) = p.parse::<u16>() {
            let host = if h.is_empty() { "127.0.0.1" } else { h };
            return (Some(host.to_string()), Some(port_num));
        }
    }
    (Some(trimmed.to_string()), default_port)
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[must_use]
pub fn discover_project_sources(project_root: &Path) -> Vec<DbDiscoveredSource> {
    let mut found = Vec::new();
    if !project_root.is_dir() {
        return found;
    }

    // 1. Scan .env* files in project root
    for env_name in [".env", ".env.local", ".env.development", ".env.staging"] {
        let env_path = project_root.join(env_name);
        if let Ok(content) = fs::read_to_string(&env_path) {
            for line in content.lines() {
                let line = line.trim();
                if line.is_empty() || line.starts_with('#') {
                    continue;
                }
                let line = line.strip_prefix("export ").unwrap_or(line).trim();
                let Some((key, raw_val)) = line.split_once('=') else {
                    continue;
                };
                let key_upper = key.trim().to_ascii_uppercase();
                if !matches!(
                    key_upper.as_str(),
                    "DATABASE_URL"
                        | "POSTGRES_URL"
                        | "POSTGRESQL_URL"
                        | "MYSQL_URL"
                        | "REDIS_URL"
                        | "MONGODB_URI"
                        | "MONGO_URL"
                ) && !key_upper.ends_with("_DATABASE_URL")
                {
                    continue;
                }
                let val = raw_val.trim().trim_matches('"').trim_matches('\'');
                if let Ok(parsed) = parse_connection_uri(val) {
                    found.push(DbDiscoveredSource {
                        id: format!("env:{env_name}:{key_upper}"),
                        origin: DbSourceOrigin::DotEnv,
                        source_file: env_name.to_string(),
                        label: format!("{key_upper} ({})", parsed.suggested_name),
                        engine: parsed.engine,
                        raw_uri: Some(redact_uri_password(val)),
                        file_path: parsed.file_path,
                        host: parsed.host,
                        port: parsed.port,
                        database: parsed.database,
                        username: parsed.username,
                        password: None,
                        has_password: parsed.password.is_some(),
                        suggested_env_tag: parsed.suggested_env_tag,
                    });
                }
            }
        }
    }

    // 2. Scan docker-compose.yml / compose.yaml
    for compose_name in [
        "docker-compose.yml",
        "docker-compose.yaml",
        "compose.yml",
        "compose.yaml",
    ] {
        let p = project_root.join(compose_name);
        if let Ok(content) = fs::read_to_string(&p) {
            parse_compose_db_services(compose_name, &content, &mut found);
        }
    }

    // 3. Scan local SQLite / DuckDB files (depth <= 4)
    scan_local_db_files(project_root, project_root, 0, &mut found);

    found
}

fn parse_compose_db_services(file_name: &str, content: &str, out: &mut Vec<DbDiscoveredSource>) {
    let mut current_service: Option<String> = None;
    let mut service_image: Option<String> = None;
    let mut service_ports: Vec<u16> = Vec::new();
    let mut in_services = false;

    let flush_service = |svc: &Option<String>,
                         img: &Option<String>,
                         ports: &[u16],
                         out: &mut Vec<DbDiscoveredSource>| {
        let (Some(svc_name), Some(image)) = (svc, img) else {
            return;
        };
        let lower = image.to_ascii_lowercase();
        let (engine, def_port) = if lower.contains("postgres") {
            (DbEngine::Postgres, 5432)
        } else if lower.contains("mysql") || lower.contains("mariadb") {
            (DbEngine::Mysql, 3306)
        } else if lower.contains("redis") {
            (DbEngine::Redis, 6379)
        } else if lower.contains("mongo") {
            (DbEngine::Mongodb, 27017)
        } else if lower.contains("clickhouse") {
            (DbEngine::Clickhouse, 8123)
        } else {
            return;
        };
        let port = ports.first().copied().unwrap_or(def_port);
        out.push(DbDiscoveredSource {
            id: format!("compose:{file_name}:{svc_name}"),
            origin: DbSourceOrigin::DockerCompose,
            source_file: file_name.to_string(),
            label: format!("{svc_name} ({image})"),
            engine,
            raw_uri: None,
            file_path: None,
            host: Some("127.0.0.1".to_string()),
            port: Some(port),
            database: None,
            username: None,
            password: None,
            has_password: false,
            suggested_env_tag: DbEnvTag::Dev,
        });
    };

    for raw in content.lines() {
        let trimmed_end = raw.trim_end();
        let trimmed = trimmed_end.trim_start();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let indent = trimmed_end.len() - trimmed.len();
        if indent == 0 {
            if trimmed.starts_with("services:") {
                in_services = true;
            } else {
                flush_service(&current_service, &service_image, &service_ports, out);
                current_service = None;
                service_image = None;
                service_ports.clear();
                in_services = false;
            }
            continue;
        }
        if !in_services {
            continue;
        }
        if indent == 2 && trimmed.ends_with(':') {
            flush_service(&current_service, &service_image, &service_ports, out);
            current_service = Some(trimmed.trim_end_matches(':').to_string());
            service_image = None;
            service_ports.clear();
        } else if let Some(img) = trimmed.strip_prefix("image:") {
            service_image = Some(img.trim().trim_matches('"').trim_matches('\'').to_string());
        } else if trimmed.starts_with("- ") {
            let port_spec = trimmed
                .trim_start_matches("- ")
                .trim()
                .trim_matches('"')
                .trim_matches('\'');
            let host_side = port_spec
                .split('/')
                .next()
                .unwrap_or("")
                .split(':')
                .next()
                .unwrap_or("");
            if let Ok(p) = host_side.parse::<u16>() {
                service_ports.push(p);
            }
        }
    }
    flush_service(&current_service, &service_image, &service_ports, out);
}

fn scan_local_db_files(root: &Path, dir: &Path, depth: u8, out: &mut Vec<DbDiscoveredSource>) {
    if depth > 4 || out.len() >= 40 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if path.is_dir() {
            if matches!(
                name_str.as_ref(),
                "node_modules" | ".git" | "target" | "dist" | ".cargo" | ".pnpm-store"
            ) {
                continue;
            }
            scan_local_db_files(root, &path, depth + 1, out);
            continue;
        }
        let lower = name_str.to_ascii_lowercase();
        let engine = if Path::new(&lower)
            .extension()
            .is_some_and(|ext| ext == "sqlite" || ext == "sqlite3" || ext == "db")
        {
            Some(DbEngine::Sqlite)
        } else if Path::new(&lower)
            .extension()
            .is_some_and(|ext| ext == "duckdb")
        {
            Some(DbEngine::Duckdb)
        } else {
            None
        };
        if let Some(eng) = engine {
            let rel = path
                .strip_prefix(root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            out.push(DbDiscoveredSource {
                id: format!("file:{rel}"),
                origin: DbSourceOrigin::LocalFile,
                source_file: rel.clone(),
                label: name_str.to_string(),
                engine: eng,
                raw_uri: None,
                file_path: Some(path.to_string_lossy().to_string()),
                host: None,
                port: None,
                database: None,
                username: None,
                password: None,
                has_password: false,
                suggested_env_tag: DbEnvTag::Dev,
            });
        }
    }
}

/// Read-only import scanner for `TablePlus`, `DBeaver`, and `Sequel Ace` local configs.
#[must_use]
pub fn scan_competitor_connections(home_dir: &Path) -> Vec<DbImportedConnectionCandidate> {
    let mut out = Vec::new();

    // 1. TablePlus on macOS
    let tp_plist =
        home_dir.join("Library/Application Support/com.tinyapp.TablePlus/Data/Connections.plist");
    if tp_plist.is_file() {
        parse_plist_connections(&tp_plist, DbCompetitorApp::TablePlus, &mut out);
    }

    // 2. Sequel Ace on macOS
    let sa_plist = home_dir.join(
        "Library/Containers/com.sequel-ace.sequel-ace/Data/Library/Application Support/Sequel Ace/Data/Favorites.plist",
    );
    if sa_plist.is_file() {
        parse_plist_connections(&sa_plist, DbCompetitorApp::SequelAce, &mut out);
    }

    // 3. DBeaver modern workspace JSON
    let mut dbeaver_paths = vec![
        home_dir.join("Library/DBeaverData/workspace6/General/.dbeaver/data-sources.json"),
        home_dir.join(".local/share/DBeaverData/workspace6/General/.dbeaver/data-sources.json"),
        home_dir.join("AppData/Roaming/DBeaverData/workspace6/General/.dbeaver/data-sources.json"),
    ];
    if let Some(appdata) = std::env::var_os("APPDATA").filter(|v| !v.is_empty()) {
        dbeaver_paths.push(
            PathBuf::from(appdata)
                .join("DBeaverData/workspace6/General/.dbeaver/data-sources.json"),
        );
    }
    for dp in dbeaver_paths {
        if let Ok(raw) = fs::read_to_string(&dp) {
            parse_dbeaver_json(&raw, &mut out);
        }
    }

    let mut seen = std::collections::HashSet::new();
    out.retain(|c| {
        let key = (
            format!("{:?}", c.engine),
            c.host.as_deref().unwrap_or("").trim().to_ascii_lowercase(),
            c.port.unwrap_or(0),
            c.database
                .as_deref()
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase(),
            c.file_path
                .as_deref()
                .or(c.username.as_deref())
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase(),
        );
        seen.insert(key)
    });

    out
}

fn connection_five_tuple(c: &DbConnectionConfig) -> (String, String, u16, String, String) {
    (
        format!("{:?}", c.engine),
        c.host.as_deref().unwrap_or("").trim().to_ascii_lowercase(),
        c.port.unwrap_or(0),
        c.database
            .as_deref()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase(),
        c.file_path
            .as_deref()
            .or(c.username.as_deref())
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase(),
    )
}

#[allow(clippy::too_many_lines)]
fn parse_plist_connections(
    plist_path: &Path,
    app: DbCompetitorApp,
    out: &mut Vec<DbImportedConnectionCandidate>,
) {
    let Ok(output) = Command::new("/usr/bin/plutil")
        .args(["-convert", "json", "-o", "-"])
        .arg(plist_path)
        .output()
    else {
        return;
    };
    if !output.status.success() {
        return;
    }
    let Ok(val) = serde_json::from_slice::<serde_json::Value>(&output.stdout) else {
        return;
    };
    let items = if let Some(arr) = val.as_array() {
        arr.clone()
    } else if let Some(arr) = val
        .get("Favorites Root")
        .and_then(|r| r.get("Children"))
        .and_then(|c| c.as_array())
    {
        arr.clone()
    } else {
        Vec::new()
    };

    for item in items {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let name = obj
            .get("ConnectionName")
            .or_else(|| obj.get("name"))
            .and_then(|v| v.as_str())
            .unwrap_or("Imported")
            .to_string();
        let driver_str = obj
            .get("Driver")
            .or_else(|| obj.get("type"))
            .and_then(|v| v.as_str())
            .unwrap_or(if app == DbCompetitorApp::SequelAce {
                "mysql"
            } else {
                ""
            })
            .to_ascii_lowercase();
        let Some(engine) = map_competitor_engine(&driver_str) else {
            continue;
        };
        let host = obj
            .get("ServerAddress")
            .or_else(|| obj.get("host"))
            .and_then(|v| v.as_str())
            .map(ToString::to_string);
        let port = obj
            .get("ServerPort")
            .or_else(|| obj.get("port"))
            .and_then(|v| {
                v.as_u64()
                    .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
            })
            .and_then(|n| u16::try_from(n).ok())
            .or_else(|| default_port_for_engine(engine));
        let database = obj
            .get("DatabaseName")
            .or_else(|| obj.get("database"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let username = obj
            .get("DatabaseUser")
            .or_else(|| obj.get("user"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let file_path = obj
            .get("DatabasePath")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let env_str = obj
            .get("Enviroment")
            .or_else(|| obj.get("Environment"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let env_tag = suggest_env_tag(&format!(
            "{env_str} {name} {}",
            host.as_deref().unwrap_or("")
        ));
        out.push(DbImportedConnectionCandidate {
            app,
            name,
            engine,
            host,
            port,
            database,
            username,
            file_path,
            env_tag,
            ssl_mode: DbSslMode::Prefer,
            needs_password_prompt: engine != DbEngine::Sqlite,
        });
    }
}

fn parse_dbeaver_json(raw: &str, out: &mut Vec<DbImportedConnectionCandidate>) {
    let Ok(root) = serde_json::from_str::<serde_json::Value>(raw) else {
        return;
    };
    let Some(conns) = root.get("connections").and_then(|c| c.as_object()) else {
        return;
    };
    for (_id, entry) in conns {
        let Some(obj) = entry.as_object() else {
            continue;
        };
        let provider = obj
            .get("provider")
            .or_else(|| obj.get("driver"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let Some(engine) = map_competitor_engine(&provider) else {
            continue;
        };
        let name = obj
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("DBeaver Import")
            .to_string();
        let cfg = obj.get("configuration").and_then(|v| v.as_object());
        let host = cfg
            .and_then(|c| c.get("host"))
            .and_then(|v| v.as_str())
            .map(ToString::to_string);
        let port = cfg
            .and_then(|c| c.get("port"))
            .and_then(|v| {
                v.as_u64()
                    .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
            })
            .and_then(|n| u16::try_from(n).ok())
            .or_else(|| default_port_for_engine(engine));
        let database = cfg
            .and_then(|c| c.get("database"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let username = cfg
            .and_then(|c| c.get("user"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let file_path = (engine == DbEngine::Sqlite)
            .then(|| database.clone())
            .flatten();
        let env_type = obj.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let env_tag = suggest_env_tag(&format!("{env_type} {name}"));
        out.push(DbImportedConnectionCandidate {
            app: DbCompetitorApp::Dbeaver,
            name,
            engine,
            host,
            port,
            database,
            username,
            file_path,
            env_tag,
            ssl_mode: DbSslMode::Prefer,
            needs_password_prompt: engine != DbEngine::Sqlite,
        });
    }
}

fn map_competitor_engine(raw: &str) -> Option<DbEngine> {
    if raw.contains("postgres") {
        Some(DbEngine::Postgres)
    } else if raw.contains("mysql") || raw.contains("mariadb") {
        Some(DbEngine::Mysql)
    } else if raw.contains("sqlite") {
        Some(DbEngine::Sqlite)
    } else if raw.contains("redis") {
        Some(DbEngine::Redis)
    } else if raw.contains("mongo") {
        Some(DbEngine::Mongodb)
    } else if raw.contains("duckdb") {
        Some(DbEngine::Duckdb)
    } else if raw.contains("clickhouse") {
        Some(DbEngine::Clickhouse)
    } else if raw.contains("mssql") || raw.contains("sqlserver") {
        Some(DbEngine::Mssql)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::platform::secret_store::InMemorySecretStore;

    #[test]
    fn parses_connection_uris_with_ssl_and_env_suggestion() -> Result<(), AppError> {
        let pg = parse_connection_uri(
            "postgres://alice:s%40cret@prod-db.internal:5433/orders?sslmode=require",
        )?;
        assert_eq!(pg.engine, DbEngine::Postgres);
        assert_eq!(pg.host.as_deref(), Some("prod-db.internal"));
        assert_eq!(pg.port, Some(5433));
        assert_eq!(pg.database.as_deref(), Some("orders"));
        assert_eq!(pg.username.as_deref(), Some("alice"));
        assert_eq!(pg.password.as_deref(), Some("s@cret"));
        assert_eq!(pg.ssl_mode, DbSslMode::Require);
        assert_eq!(pg.suggested_env_tag, DbEnvTag::Prod);

        let redis = parse_connection_uri("rediss://:tok@cache.staging:6380/2")?;
        assert_eq!(redis.engine, DbEngine::Redis);
        assert_eq!(redis.redis_db, Some(2));
        assert_eq!(redis.ssl_mode, DbSslMode::Require);
        assert_eq!(redis.suggested_env_tag, DbEnvTag::Staging);
        let win_sqlite = parse_connection_uri("sqlite:///C:/Users/alice/app.db")?;
        assert_eq!(
            win_sqlite.file_path.as_deref(),
            Some("C:/Users/alice/app.db")
        );
        Ok(())
    }

    #[test]
    fn persists_connections_without_plaintext_secrets() -> Result<(), AppError> {
        let dir = std::env::temp_dir().join(format!("aiter-db-conn-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        let secrets = Arc::new(InMemorySecretStore::default());
        let store = DbConnectionStore::new(&dir, secrets);

        let saved = store.save(DbConnectionSaveRequest {
            config: DbConnectionConfig {
                id: String::new(),
                name: "Prod Billing".to_string(),
                engine: DbEngine::Postgres,
                env_tag: DbEnvTag::Prod,
                host: Some("db.prod.local".to_string()),
                port: Some(5432),
                database: Some("billing".to_string()),
                username: Some("app".to_string()),
                file_path: None,
                ssl_mode: DbSslMode::Require,
                ca_cert_path: None,
                ssh_host_id: None,
                secret_ref_id: None,
                tls_secret_ref_id: None,
                read_only: false,
                mcp_readonly_allowed: true,
                pinned_project_roots: vec![],
                workbench_visible: false,
                redis_db: None,
                extra_params: HashMap::new(),
            },
            password: Some("super-secret-pw-999".to_string()),
            clear_password: false,
            tls_passphrase: None,
            clear_tls_passphrase: false,
            discovered_source_id: None,
        })?;

        assert!(saved.read_only);
        assert!(!saved.mcp_readonly_allowed);
        assert_eq!(
            store.resolve_password(&saved)?.as_deref(),
            Some("super-secret-pw-999")
        );

        let disk_json = fs::read_to_string(dir.join(DB_CONNECTIONS_FILE))
            .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        assert!(!disk_json.contains("super-secret-pw-999"));

        store.delete(&saved.id)?;
        assert_eq!(store.resolve_password(&saved)?, None);
        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }

    #[test]
    fn discovers_env_compose_and_sqlite_sources_in_project() -> Result<(), AppError> {
        let dir = std::env::temp_dir().join(format!("aiter-db-disc-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        fs::write(
            dir.join(".env"),
            "DATABASE_URL=postgres://dev:pw@127.0.0.1:5432/app\nREDIS_URL=redis://127.0.0.1:6379/0\n",
        )
        .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        fs::write(
            dir.join("docker-compose.yml"),
            "services:\n  pg:\n    image: postgres:16\n    ports:\n      - \"5439:5432\"\n",
        )
        .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        fs::write(dir.join("local.sqlite"), b"")
            .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;

        let sources = discover_project_sources(&dir);
        let pg_src = sources
            .iter()
            .find(|s| s.origin == DbSourceOrigin::DotEnv && s.engine == DbEngine::Postgres);
        assert!(pg_src.is_some());
        if let Some(s) = pg_src {
            assert!(s.password.is_none());
            assert!(s.has_password);
            assert!(!s.raw_uri.as_deref().unwrap_or("").contains(":pw@"));
            assert_eq!(
                resolve_discovered_env_password(&dir, &s.id).as_deref(),
                Some("pw")
            );
        }
        assert!(sources
            .iter()
            .any(|s| s.origin == DbSourceOrigin::DotEnv && s.engine == DbEngine::Redis));
        assert!(sources
            .iter()
            .any(|s| s.origin == DbSourceOrigin::DockerCompose && s.port == Some(5439)));
        assert!(sources
            .iter()
            .any(|s| s.origin == DbSourceOrigin::LocalFile && s.engine == DbEngine::Sqlite));

        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }

    #[test]
    fn isolates_connections_strictly_by_project_and_standalone_scope() -> Result<(), AppError> {
        let dir = std::env::temp_dir().join(format!("aiter-db-scope-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        let secrets = Arc::new(InMemorySecretStore::default());
        let store = DbConnectionStore::new(&dir, secrets);

        let mk_req = |name: &str, roots: Vec<String>| DbConnectionSaveRequest {
            config: DbConnectionConfig {
                id: String::new(),
                name: name.to_string(),
                engine: DbEngine::Postgres,
                env_tag: DbEnvTag::Dev,
                host: Some("127.0.0.1".to_string()),
                port: Some(5432),
                database: Some("app".to_string()),
                username: Some("postgres".to_string()),
                file_path: None,
                ssl_mode: DbSslMode::Disable,
                ca_cert_path: None,
                ssh_host_id: None,
                secret_ref_id: None,
                tls_secret_ref_id: None,
                read_only: false,
                mcp_readonly_allowed: false,
                pinned_project_roots: roots,
                workbench_visible: false,
                redis_db: None,
                extra_params: HashMap::new(),
            },
            password: None,
            clear_password: false,
            tls_passphrase: None,
            clear_tls_passphrase: false,
            discovered_source_id: None,
        };

        store.save(mk_req(
            "Project A Tunnel PG",
            vec!["/repo/project-a/".to_string()],
        ))?;
        store.save(mk_req("Standalone Global DB", vec![]))?;

        let list_a = store.list_scoped(Some("/repo/project-a"))?;
        assert_eq!(list_a.len(), 1);
        assert_eq!(list_a[0].name, "Project A Tunnel PG");

        let list_b = store.list_scoped(Some("/repo/project-b"))?;
        assert!(list_b.is_empty());

        let list_standalone = store.list_scoped(None)?;
        assert_eq!(list_standalone.len(), 1);
        assert_eq!(list_standalone[0].name, "Standalone Global DB");

        // Re-importing the same candidate across scopes merges roots + workbench_visible on one ID
        let first_imp = store.save(mk_req(
            "[TablePlus] app-pg",
            vec!["/repo/project-b".to_string()],
        ))?;
        let second_imp = store.save(mk_req("[TablePlus] app-pg", vec![]))?;
        assert_eq!(first_imp.id, second_imp.id);
        assert!(second_imp.workbench_visible);
        assert_eq!(store.list_scoped(Some("/repo/project-b"))?.len(), 1);

        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }
}
