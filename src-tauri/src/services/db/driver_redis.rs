use std::fmt::Write as _;
use std::time::Instant;

use chrono::Utc;
use redis::{cmd, Client, Connection, Value as RedisValue};

use crate::contracts::{
    CellMutation, DbCellType, DbCellValue, DbConnectionConfig, DbConnectionTestResult, DbEngine,
    DbQueryExecResult, DbRedisCommandResult, DbRedisFieldEntry, DbRedisKeyDetail, DbRedisKeyEntry,
    DbRedisScanRequest, DbRedisScanResult, DbRedisUpdateRequest, DbRedisValueType, DbSchemaNode,
    DbSchemaTree, DbSslMode, DriverCapabilities, ExecOptions, MutationReceipt, QueryColumnMeta,
    QueryResultSet, TablePageRequest,
};
use crate::error::{AppError, ErrorCode};
use crate::services::db::guard::{is_redis_write_command, split_redis_args};
use crate::services::db::sql_utils::format_std_error_chain;
use crate::services::db::DbDriver;

fn redis_err(err: &redis::RedisError) -> AppError {
    AppError::new(ErrorCode::DbError, format_std_error_chain(err))
}

fn percent_encode_userinfo(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(char::from(b));
        } else {
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}

pub(crate) fn build_redis_url(
    ssl_mode: DbSslMode,
    username: Option<&str>,
    password: Option<&str>,
    host: &str,
    port: u16,
    db_index: u32,
) -> String {
    let scheme = match ssl_mode {
        DbSslMode::Require | DbSslMode::VerifyCa | DbSslMode::VerifyFull => "rediss",
        _ => "redis",
    };
    let auth = match (username, password) {
        (Some(u), Some(p)) => format!(
            "{}:{}@",
            percent_encode_userinfo(u),
            percent_encode_userinfo(p)
        ),
        (None, Some(p)) => format!(":{}@", percent_encode_userinfo(p)),
        (Some(u), None) => format!("{}@", percent_encode_userinfo(u)),
        (None, None) => String::new(),
    };
    format!("{scheme}://{auth}{host}:{port}/{db_index}")
}

pub struct RedisDriver {
    connection_id: String,
    host: String,
    port: u16,
    username: Option<String>,
    password: Option<String>,
    db_index: u32,
    ssl_mode: DbSslMode,
}

impl RedisDriver {
    pub fn from_config(
        config: &DbConnectionConfig,
        password: Option<String>,
        override_host: Option<&str>,
        override_port: Option<u16>,
    ) -> Result<Self, AppError> {
        let host = override_host
            .or(config.host.as_deref())
            .unwrap_or("127.0.0.1")
            .trim()
            .to_string();
        let port = override_port.or(config.port).unwrap_or(6379);
        Ok(Self {
            connection_id: config.id.clone(),
            host,
            port,
            username: config.username.clone().filter(|u| !u.trim().is_empty()),
            password: password.filter(|p| !p.is_empty()),
            db_index: config.redis_db.unwrap_or(0),
            ssl_mode: config.ssl_mode,
        })
    }

    pub fn connect_and_probe(
        config: &DbConnectionConfig,
        password: Option<String>,
        override_host: Option<&str>,
        override_port: Option<u16>,
    ) -> Result<(Self, String), AppError> {
        let drv = Self::from_config(config, password, override_host, override_port)?;
        let mut conn = drv.open_conn()?;
        let pong: String = cmd("PING")
            .query(&mut conn)
            .map_err(|e| AppError::new(ErrorCode::DbError, format_std_error_chain(&e)))?;
        Ok((drv, format!("Redis ({pong})")))
    }

    pub fn test_connection(
        config: &DbConnectionConfig,
        password: Option<String>,
        override_host: Option<&str>,
        override_port: Option<u16>,
    ) -> DbConnectionTestResult {
        let start = Instant::now();
        match Self::connect_and_probe(config, password, override_host, override_port) {
            Ok((_, version)) => DbConnectionTestResult {
                ok: true,
                latency_ms: u64::try_from(start.elapsed().as_millis()).unwrap_or(0),
                server_version: Some(version),
                message: "Connected".to_string(),
            },
            Err(err) => DbConnectionTestResult {
                ok: false,
                latency_ms: u64::try_from(start.elapsed().as_millis()).unwrap_or(0),
                server_version: None,
                message: err.message,
            },
        }
    }

    fn open_conn(&self) -> Result<Connection, AppError> {
        let url = build_redis_url(
            self.ssl_mode,
            self.username.as_deref(),
            self.password.as_deref(),
            &self.host,
            self.port,
            self.db_index,
        );
        let client = Client::open(url)
            .map_err(|e| AppError::new(ErrorCode::DbError, format!("Redis URL error: {e}")))?;
        let conn = client
            .get_connection_with_timeout(std::time::Duration::from_secs(8))
            .map_err(|e| {
                AppError::new(
                    ErrorCode::DbError,
                    format!("Redis connect failed: {}", format_std_error_chain(&e)),
                )
            })?;
        let _ = conn.set_read_timeout(Some(std::time::Duration::from_secs(15)));
        let _ = conn.set_write_timeout(Some(std::time::Duration::from_secs(15)));
        Ok(conn)
    }

    /// Non-blocking cursor SCAN (never calls KEYS *).
    pub fn scan_keys(&self, req: &DbRedisScanRequest) -> Result<DbRedisScanResult, AppError> {
        let mut conn = self.open_conn()?;
        let cursor = if req.cursor.trim().is_empty() {
            "0".to_string()
        } else {
            req.cursor.trim().to_string()
        };
        let pattern = req
            .pattern
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("*");
        let count = req.count.unwrap_or(100).clamp(10, 500);

        let (next_cursor, raw_keys): (String, Vec<String>) = cmd("SCAN")
            .arg(&cursor)
            .arg("MATCH")
            .arg(pattern)
            .arg("COUNT")
            .arg(count)
            .query(&mut conn)
            .map_err(|e| AppError::new(ErrorCode::DbError, format_std_error_chain(&e)))?;

        let mut keys = Vec::with_capacity(raw_keys.len());
        for key in raw_keys {
            let tstr: String = cmd("TYPE")
                .arg(&key)
                .query(&mut conn)
                .unwrap_or_else(|_| "other".to_string());
            let ttl_secs: i64 = cmd("TTL").arg(&key).query(&mut conn).unwrap_or(-1);
            keys.push(DbRedisKeyEntry {
                key,
                value_type: parse_redis_type(&tstr),
                ttl_secs,
            });
        }
        Ok(DbRedisScanResult { next_cursor, keys })
    }

    #[allow(clippy::too_many_lines)]
    pub fn get_key_detail(&self, key: &str) -> Result<DbRedisKeyDetail, AppError> {
        let mut conn = self.open_conn()?;
        let tstr: String = cmd("TYPE")
            .arg(key)
            .query(&mut conn)
            .map_err(|e| AppError::new(ErrorCode::DbError, format_std_error_chain(&e)))?;
        let ttl_secs: i64 = cmd("TTL").arg(key).query(&mut conn).unwrap_or(-1);
        let value_type = parse_redis_type(&tstr);

        let mut string_value = None;
        let mut entries = Vec::new();
        let mut truncated = false;
        match value_type {
            DbRedisValueType::String => {
                string_value = cmd("GET")
                    .arg(key)
                    .query::<Option<String>>(&mut conn)
                    .unwrap_or(None);
            }
            DbRedisValueType::Hash => {
                let len: usize = cmd("HLEN").arg(key).query(&mut conn).unwrap_or(0);
                if len > 500 {
                    truncated = true;
                    let mut cursor: u64 = 0;
                    while entries.len() < 500 {
                        let Ok((next_cur, batch)) = cmd("HSCAN")
                            .arg(key)
                            .arg(cursor)
                            .arg("COUNT")
                            .arg(200)
                            .query::<(u64, Vec<(String, String)>)>(&mut conn)
                        else {
                            break;
                        };
                        for (k, v) in batch {
                            if entries.len() >= 500 {
                                break;
                            }
                            entries.push(DbRedisFieldEntry {
                                key_or_index: k,
                                value: v,
                                score: None,
                            });
                        }
                        cursor = next_cur;
                        if cursor == 0 {
                            break;
                        }
                    }
                } else {
                    let pairs: Vec<(String, String)> =
                        cmd("HGETALL").arg(key).query(&mut conn).unwrap_or_default();
                    for (k, v) in pairs {
                        entries.push(DbRedisFieldEntry {
                            key_or_index: k,
                            value: v,
                            score: None,
                        });
                    }
                }
            }
            DbRedisValueType::List => {
                let len: usize = cmd("LLEN").arg(key).query(&mut conn).unwrap_or(0);
                truncated = len > 500;
                let list: Vec<String> = cmd("LRANGE")
                    .arg(key)
                    .arg(0)
                    .arg(499)
                    .query(&mut conn)
                    .unwrap_or_default();
                for (idx, val) in list.into_iter().enumerate() {
                    entries.push(DbRedisFieldEntry {
                        key_or_index: idx.to_string(),
                        value: val,
                        score: None,
                    });
                }
            }
            DbRedisValueType::Set => {
                let len: usize = cmd("SCARD").arg(key).query(&mut conn).unwrap_or(0);
                if len > 500 {
                    truncated = true;
                    let mut cursor: u64 = 0;
                    while entries.len() < 500 {
                        let Ok((next_cur, batch)) = cmd("SSCAN")
                            .arg(key)
                            .arg(cursor)
                            .arg("COUNT")
                            .arg(200)
                            .query::<(u64, Vec<String>)>(&mut conn)
                        else {
                            break;
                        };
                        for val in batch {
                            if entries.len() >= 500 {
                                break;
                            }
                            let idx = entries.len();
                            entries.push(DbRedisFieldEntry {
                                key_or_index: idx.to_string(),
                                value: val,
                                score: None,
                            });
                        }
                        cursor = next_cur;
                        if cursor == 0 {
                            break;
                        }
                    }
                } else {
                    let members: Vec<String> = cmd("SMEMBERS")
                        .arg(key)
                        .query(&mut conn)
                        .unwrap_or_default();
                    for (idx, val) in members.into_iter().enumerate() {
                        entries.push(DbRedisFieldEntry {
                            key_or_index: idx.to_string(),
                            value: val,
                            score: None,
                        });
                    }
                }
            }
            DbRedisValueType::Zset => {
                let len: usize = cmd("ZCARD").arg(key).query(&mut conn).unwrap_or(0);
                truncated = len > 500;
                let pairs: Vec<(String, f64)> = cmd("ZRANGE")
                    .arg(key)
                    .arg(0)
                    .arg(499)
                    .arg("WITHSCORES")
                    .query(&mut conn)
                    .unwrap_or_default();
                for (member, score) in pairs {
                    entries.push(DbRedisFieldEntry {
                        key_or_index: member.clone(),
                        value: member,
                        score: Some(score),
                    });
                }
            }
            DbRedisValueType::None | DbRedisValueType::Other => {}
        }

        Ok(DbRedisKeyDetail {
            key: key.to_string(),
            value_type,
            ttl_secs,
            string_value,
            entries,
            truncated,
        })
    }

    pub fn update_key(&self, req: &DbRedisUpdateRequest, read_only: bool) -> Result<(), AppError> {
        if read_only {
            return Err(AppError::new(
                ErrorCode::DbReadOnlyBlocked,
                "Redis key mutation blocked by read-only protection",
            ));
        }
        if matches!(
            req.value_type,
            DbRedisValueType::None | DbRedisValueType::Other
        ) {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Unsupported Redis value type for editing",
            ));
        }
        if req.value_type == DbRedisValueType::Zset
            && req
                .entries
                .iter()
                .any(|e| e.score.is_some_and(|s| !s.is_finite()))
        {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Redis ZSET score must be a finite number",
            ));
        }

        let mut conn = self.open_conn()?;
        let existing_len: usize = match req.value_type {
            DbRedisValueType::Hash => cmd("HLEN").arg(&req.key).query(&mut conn).unwrap_or(0),
            DbRedisValueType::List => cmd("LLEN").arg(&req.key).query(&mut conn).unwrap_or(0),
            DbRedisValueType::Set => cmd("SCARD").arg(&req.key).query(&mut conn).unwrap_or(0),
            DbRedisValueType::Zset => cmd("ZCARD").arg(&req.key).query(&mut conn).unwrap_or(0),
            DbRedisValueType::String | DbRedisValueType::None | DbRedisValueType::Other => 0,
        };
        if existing_len > 500 {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Cannot overwrite truncated Redis collection (> 500 items); use the Redis console for targeted updates",
            ));
        }

        let mut pipe = redis::pipe();
        pipe.atomic();
        match req.value_type {
            DbRedisValueType::String => {
                let val = req.string_value.as_deref().unwrap_or("");
                pipe.cmd("SET").arg(&req.key).arg(val).ignore();
            }
            DbRedisValueType::Hash => {
                pipe.cmd("DEL").arg(&req.key).ignore();
                for entry in &req.entries {
                    pipe.cmd("HSET")
                        .arg(&req.key)
                        .arg(&entry.key_or_index)
                        .arg(&entry.value)
                        .ignore();
                }
            }
            DbRedisValueType::List => {
                pipe.cmd("DEL").arg(&req.key).ignore();
                for entry in &req.entries {
                    pipe.cmd("RPUSH").arg(&req.key).arg(&entry.value).ignore();
                }
            }
            DbRedisValueType::Set => {
                pipe.cmd("DEL").arg(&req.key).ignore();
                for entry in &req.entries {
                    pipe.cmd("SADD").arg(&req.key).arg(&entry.value).ignore();
                }
            }
            DbRedisValueType::Zset => {
                pipe.cmd("DEL").arg(&req.key).ignore();
                for entry in &req.entries {
                    let score = entry.score.unwrap_or(0.0);
                    pipe.cmd("ZADD")
                        .arg(&req.key)
                        .arg(score)
                        .arg(&entry.value)
                        .ignore();
                }
            }
            DbRedisValueType::None | DbRedisValueType::Other => unreachable!(),
        }

        if let Some(ttl) = req.ttl_secs {
            if ttl > 0 {
                pipe.cmd("EXPIRE").arg(&req.key).arg(ttl).ignore();
            } else if ttl == -1 {
                pipe.cmd("PERSIST").arg(&req.key).ignore();
            }
        }
        pipe.query::<()>(&mut conn).map_err(|e| redis_err(&e))?;
        Ok(())
    }

    pub fn delete_key(&self, key: &str, read_only: bool) -> Result<(), AppError> {
        if read_only {
            return Err(AppError::new(
                ErrorCode::DbReadOnlyBlocked,
                "Redis key deletion blocked by read-only protection",
            ));
        }
        let mut conn = self.open_conn()?;
        cmd("DEL")
            .arg(key)
            .query::<()>(&mut conn)
            .map_err(|e| AppError::new(ErrorCode::DbError, format_std_error_chain(&e)))?;
        Ok(())
    }

    pub fn exec_command(
        &self,
        command_line: &str,
        read_only: bool,
    ) -> Result<DbRedisCommandResult, AppError> {
        let start = Instant::now();
        if read_only && is_redis_write_command(command_line) {
            return Err(AppError::new(
                ErrorCode::DbReadOnlyBlocked,
                "Redis write command blocked by read-only protection",
            ));
        }
        let args = split_redis_args(command_line);
        let Some(first) = args.first() else {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Empty Redis command",
            ));
        };
        if first.eq_ignore_ascii_case("KEYS") {
            return Err(AppError::new(
                ErrorCode::DbUnsafeQueryBlocked,
                "KEYS * is blocked to prevent instance freeze; use SCAN instead",
            ));
        }
        if (first.eq_ignore_ascii_case("XREAD") || first.eq_ignore_ascii_case("XREADGROUP"))
            && args
                .windows(2)
                .any(|w| w[0].eq_ignore_ascii_case("BLOCK") && w[1].trim() == "0")
        {
            return Err(AppError::new(
                ErrorCode::DbUnsafeQueryBlocked,
                "XREAD BLOCK 0 is blocked to prevent infinite connection freeze",
            ));
        }
        let mut conn = self.open_conn()?;
        let mut c = cmd(first);
        for arg in &args[1..] {
            c.arg(arg);
        }
        let val: RedisValue = c
            .query(&mut conn)
            .map_err(|e| AppError::new(ErrorCode::DbError, format_std_error_chain(&e)))?;
        Ok(DbRedisCommandResult {
            output: format_redis_value(&val, 0),
            elapsed_ms: u64::try_from(start.elapsed().as_millis()).unwrap_or(0),
        })
    }
}

fn parse_redis_type(raw: &str) -> DbRedisValueType {
    match raw.trim().to_ascii_lowercase().as_str() {
        "string" => DbRedisValueType::String,
        "hash" => DbRedisValueType::Hash,
        "list" => DbRedisValueType::List,
        "set" => DbRedisValueType::Set,
        "zset" => DbRedisValueType::Zset,
        "none" => DbRedisValueType::None,
        _ => DbRedisValueType::Other,
    }
}

fn format_redis_value(val: &RedisValue, indent: usize) -> String {
    let pad = "  ".repeat(indent);
    match val {
        RedisValue::Nil => "(nil)".to_string(),
        RedisValue::Int(n) => format!("(integer) {n}"),
        RedisValue::BulkString(bytes) => String::from_utf8_lossy(bytes).to_string(),
        RedisValue::SimpleString(s) | RedisValue::VerbatimString { text: s, .. } => s.clone(),
        RedisValue::Okay => "OK".to_string(),
        RedisValue::Double(d) => d.to_string(),
        RedisValue::Boolean(b) => b.to_string(),
        RedisValue::Array(items) | RedisValue::Set(items) => {
            if items.is_empty() {
                return "(empty array)".to_string();
            }
            items
                .iter()
                .enumerate()
                .map(|(i, item)| {
                    format!("{pad}{}) {}", i + 1, format_redis_value(item, indent + 1))
                })
                .collect::<Vec<_>>()
                .join("\n")
        }
        RedisValue::Map(pairs) => pairs
            .iter()
            .map(|(k, v)| {
                format!(
                    "{pad}{} => {}",
                    format_redis_value(k, 0),
                    format_redis_value(v, indent + 1)
                )
            })
            .collect::<Vec<_>>()
            .join("\n"),
        RedisValue::BigNumber(n) => format!("{n:?}"),
        RedisValue::Attribute { data, .. } => format_redis_value(data, indent),
        RedisValue::Push { data, .. } => format!("{data:?}"),
        RedisValue::ServerError(err) => format!("(error) {}", err.details().unwrap_or("")),
    }
}

impl DbDriver for RedisDriver {
    fn capabilities(&self) -> DriverCapabilities {
        DriverCapabilities {
            supports_sql: false,
            supports_schemas: false,
            supports_explain: false,
            supports_mutations: false,
            supports_ddl: false,
            supports_redis: true,
            supports_cancel: false,
        }
    }

    fn inspect_schema(&self, _target: Option<&str>) -> Result<DbSchemaTree, AppError> {
        Ok(DbSchemaTree {
            connection_id: self.connection_id.clone(),
            engine: DbEngine::Redis,
            database_name: Some(format!("db{}", self.db_index)),
            schemas: vec![DbSchemaNode {
                schema_name: format!("db{}", self.db_index),
                tables: Vec::new(),
                views: Vec::new(),
                routines: Vec::new(),
            }],
            fetched_at_epoch: Utc::now().timestamp(),
        })
    }

    fn query_table_page(&self, _req: &TablePageRequest) -> Result<QueryResultSet, AppError> {
        Err(AppError::new(
            ErrorCode::DbError,
            "Use Redis SCAN browser for Redis connections",
        ))
    }

    fn execute_query(
        &self,
        query_id: &str,
        sql: &str,
        _opts: &ExecOptions,
        read_only: bool,
    ) -> Result<DbQueryExecResult, AppError> {
        let res = self.exec_command(sql, read_only)?;
        Ok(DbQueryExecResult {
            query_id: query_id.to_string(),
            result_sets: vec![QueryResultSet {
                columns: vec![QueryColumnMeta {
                    name: "result".to_string(),
                    data_type: "text".to_string(),
                    is_primary_key: false,
                    fk_target_schema: None,
                    fk_target_table: None,
                    fk_target_column: None,
                    nullable: None,
                    comment: None,
                }],
                rows: vec![vec![DbCellValue {
                    cell_type: DbCellType::Text,
                    text: Some(res.output),
                    is_null: false,
                }]],
                affected_rows: 1,
                total_rows: Some(1),
                truncated: false,
                elapsed_ms: res.elapsed_ms,
                source_table: None,
                source_schema: None,
            }],
            elapsed_ms: res.elapsed_ms,
            explain_plan_json: None,
            requires_unsafe_confirm: false,
            risk_kind: None,
            risk_preview_sql: None,
        })
    }

    fn apply_mutations(
        &self,
        _mutations: &[CellMutation],
        _read_only: bool,
    ) -> Result<MutationReceipt, AppError> {
        Err(AppError::new(
            ErrorCode::DbError,
            "Tabular SQL mutations are unsupported on Redis",
        ))
    }

    fn cancel_running(&self, _query_id: &str) -> Result<(), AppError> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percent_encodes_redis_credentials_and_uses_tls_scheme() {
        let url = build_redis_url(
            DbSslMode::VerifyFull,
            Some("user@name"),
            Some("p@ss/w:d#1?"),
            "cache.internal",
            6380,
            2,
        );
        assert_eq!(
            url,
            "rediss://user%40name:p%40ss%2Fw%3Ad%231%3F@cache.internal:6380/2"
        );
    }

    #[test]
    fn redis_guard_and_driver_share_quote_tokenizer_and_capabilities_cover_windows() {
        let quoted_flush = "\"FLUSHALL\" ASYNC";
        assert_eq!(split_redis_args(quoted_flush), vec!["FLUSHALL", "ASYNC"]);
        assert!(is_redis_write_command(quoted_flush));

        let quoted_sort_store = "'SORT' mylist 'STORE' out_key";
        assert_eq!(
            split_redis_args(quoted_sort_store),
            vec!["SORT", "mylist", "STORE", "out_key"]
        );
        assert!(is_redis_write_command(quoted_sort_store));

        let cap_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
        let mut patterns = Vec::new();
        if let Ok(entries) = std::fs::read_dir(cap_dir) {
            for entry in entries.flatten() {
                if let Ok(raw) = std::fs::read_to_string(entry.path()) {
                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                        if let Some(arr) = val.get("windows").and_then(serde_json::Value::as_array)
                        {
                            for item in arr.iter().filter_map(serde_json::Value::as_str) {
                                patterns.push(item.to_string());
                            }
                        }
                    }
                }
            }
        }
        for sample in [
            "main",
            "quick-terminal",
            "project-1",
            "scratch-1",
            "sftp-1",
            "db-1",
            "peek-1",
        ] {
            let covered = patterns.iter().any(|p| {
                p == "*"
                    || p == sample
                    || p.strip_suffix('*')
                        .is_some_and(|prefix| sample.starts_with(prefix))
            });
            assert!(
                covered,
                "window label {sample} must be covered by capabilities"
            );
        }
    }

    #[test]
    #[ignore = "Requires live Redis endpoint via AITER_LIVE_REDIS_* env vars"]
    fn live_redis_readonly_smoke() -> Result<(), String> {
        let host =
            std::env::var("AITER_LIVE_REDIS_HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
        let port = std::env::var("AITER_LIVE_REDIS_PORT")
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(6379);
        let pass = std::env::var("AITER_LIVE_REDIS_PASS").ok();
        let cfg = DbConnectionConfig {
            id: "smoke-redis".to_string(),
            name: "smoke-redis".to_string(),
            engine: DbEngine::Redis,
            env_tag: crate::contracts::DbEnvTag::Dev,
            host: Some(host),
            port: Some(port),
            database: None,
            username: None,
            file_path: None,
            ssl_mode: DbSslMode::Disable,
            ca_cert_path: None,
            ssh_host_id: None,
            secret_ref_id: None,
            tls_secret_ref_id: None,
            read_only: true,
            mcp_readonly_allowed: false,
            pinned_project_roots: Vec::new(),
            workbench_visible: false,
            redis_db: Some(0),
            extra_params: std::collections::HashMap::new(),
        };

        let test_res = RedisDriver::test_connection(&cfg, pass.clone(), None, None);
        if !test_res.ok {
            return Err(format!("test_connection failed: {}", test_res.message));
        }
        let (drv, version) = RedisDriver::connect_and_probe(&cfg, pass, None, None)
            .map_err(|e| format!("connect_and_probe failed: {}", e.message))?;
        assert!(version.contains("PONG"));
        let scan = drv
            .scan_keys(&DbRedisScanRequest {
                connection_id: cfg.id,
                cursor: "0".to_string(),
                pattern: Some("*".to_string()),
                count: Some(20),
            })
            .map_err(|e| format!("scan_keys failed: {}", e.message))?;
        assert!(!scan.next_cursor.is_empty());
        Ok(())
    }
}
