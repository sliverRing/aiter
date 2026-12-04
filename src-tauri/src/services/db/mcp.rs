use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{json, Value};

use crate::contracts::{
    DbConnectionConfig, DbEngine, DbEnvTag, DbSchemaTree, DbTableMeta, ExecOptions,
};
use crate::error::{AppError, ErrorCode};
use crate::services::db::guard::{is_redis_write_command, is_write_sql_for_engine};
use crate::services::db::DbManager;
use crate::services::platform::secret_store::default_secret_store;
use crate::services::ssh_service::SshHostService;
use crate::services::ssh_tunnel::SshTunnelManager;

pub const MCP_MAX_ROWS: u32 = 200;
pub const MCP_TIMEOUT_SECS: u32 = 10;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum McpScope {
    #[default]
    Unscoped,
    Workbench,
    Project(String),
}

#[must_use]
pub fn parse_mcp_cli_args(args: &[String]) -> McpScope {
    let mut idx = 0;
    while idx < args.len() {
        let arg = args[idx].as_str();
        if arg == "--workbench" {
            return McpScope::Workbench;
        }
        if arg == "--project-root" {
            if let Some(val) = args.get(idx + 1).filter(|s| !s.trim().is_empty()) {
                return McpScope::Project(crate::services::db::connections::normalize_scope_path(
                    val,
                ));
            }
        } else if let Some(val) = arg
            .strip_prefix("--project-root=")
            .filter(|s| !s.trim().is_empty())
        {
            return McpScope::Project(crate::services::db::connections::normalize_scope_path(val));
        }
        idx += 1;
    }
    McpScope::Unscoped
}

pub fn authorize_mcp_connection(conn: &DbConnectionConfig) -> Result<(), AppError> {
    authorize_mcp_connection_scoped(conn, &McpScope::Unscoped)
}

pub fn authorize_mcp_connection_scoped(
    conn: &DbConnectionConfig,
    scope: &McpScope,
) -> Result<(), AppError> {
    if conn.env_tag == DbEnvTag::Prod {
        return Err(AppError::new(
            ErrorCode::DbReadOnlyBlocked,
            "Production connections are hard-blocked from MCP access",
        ));
    }
    if !conn.mcp_readonly_allowed {
        return Err(AppError::new(
            ErrorCode::DbReadOnlyBlocked,
            "MCP read-only access is disabled for this connection",
        ));
    }
    match scope {
        McpScope::Unscoped => {}
        McpScope::Workbench => {
            if !conn.pinned_project_roots.is_empty() && !conn.workbench_visible {
                return Err(AppError::new(
                    ErrorCode::DbReadOnlyBlocked,
                    "Connection is outside standalone workbench MCP scope",
                ));
            }
        }
        McpScope::Project(proj) => {
            let matches = conn
                .pinned_project_roots
                .iter()
                .any(|p| crate::services::db::connections::normalize_scope_path(p) == *proj);
            if !matches {
                return Err(AppError::new(
                    ErrorCode::DbReadOnlyBlocked,
                    "Connection is not bound to the active MCP project root",
                ));
            }
        }
    }
    Ok(())
}

pub fn handle_mcp_request(mgr: &DbManager, line: &str) -> Option<Value> {
    handle_mcp_request_scoped(mgr, &McpScope::Unscoped, line)
}

fn db_readonly_annotations() -> Value {
    json!({
        "readOnlyHint": true,
        "destructiveHint": false,
        "idempotentHint": true,
        "openWorldHint": false
    })
}

#[must_use]
pub fn db_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "db_list_connections",
            "description": "List local or tunneled non-production database connections explicitly authorized for read-only MCP inspection.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
            "annotations": db_readonly_annotations()
        }),
        json!({
            "name": "db_schema_inspect",
            "description": "Inspect tables, columns, foreign keys and indexes for an authorized non-prod connection. Supports filtering via `tables` / `tablePattern` and compact `summaryOnly` mode for large schemas.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "connectionId": { "type": "string" },
                    "schema": { "type": "string" },
                    "tables": { "type": "array", "items": { "type": "string" } },
                    "tablePattern": { "type": "string" },
                    "summaryOnly": { "type": "boolean" }
                },
                "required": ["connectionId"]
            },
            "annotations": db_readonly_annotations()
        }),
        json!({
            "name": "db_query_readonly",
            "description": "Execute a read-only SQL query capped at 200 rows and 10s timeout on an authorized non-prod connection.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "connectionId": { "type": "string" },
                    "sql": { "type": "string" },
                    "maxRows": { "type": "integer", "minimum": 1, "maximum": 200 }
                },
                "required": ["connectionId", "sql"]
            },
            "annotations": db_readonly_annotations()
        }),
        json!({
            "name": "db_explain",
            "description": "Run EXPLAIN on a read-only SQL query for an authorized non-prod connection.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "connectionId": { "type": "string" },
                    "sql": { "type": "string" }
                },
                "required": ["connectionId", "sql"]
            },
            "annotations": db_readonly_annotations()
        }),
    ]
}

pub fn handle_mcp_request_scoped(mgr: &DbManager, scope: &McpScope, line: &str) -> Option<Value> {
    let req: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(e) => {
            return Some(json!({
                "jsonrpc": "2.0",
                "id": Value::Null,
                "error": { "code": -32700, "message": format!("Parse error: {e}") }
            }));
        }
    };
    let id = req.get("id").cloned();
    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

    let req_id = id?;

    let result: Result<Value, (i32, String)> = match method {
        "initialize" => Ok(json!({
            "protocolVersion": "2024-11-05",
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "aiter-mcp", "version": env!("CARGO_PKG_VERSION") }
        })),
        "tools/list" => Ok(json!({ "tools": db_tool_definitions() })),
        "tools/call" => {
            let tool_name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            call_db_mcp_tool(mgr, scope, tool_name, &args)
        }
        _ => Err((-32601, format!("Method not found: {method}"))),
    };

    Some(match result {
        Ok(val) => json!({ "jsonrpc": "2.0", "id": req_id, "result": val }),
        Err((code, message)) => {
            json!({ "jsonrpc": "2.0", "id": req_id, "error": { "code": code, "message": message } })
        }
    })
}

pub fn call_db_mcp_tool(
    mgr: &DbManager,
    scope: &McpScope,
    tool_name: &str,
    args: &Value,
) -> Result<Value, (i32, String)> {
    let payload = match tool_name {
        "db_list_connections" => {
            let list = match scope {
                McpScope::Unscoped => mgr.list_connections(),
                McpScope::Workbench => mgr.list_connections_scoped(None),
                McpScope::Project(proj) => mgr.list_connections_scoped(Some(proj)),
            }
            .map_err(|e| (-32000, e.message))?;
            let safe: Vec<Value> = list
                .into_iter()
                .filter(|c| authorize_mcp_connection_scoped(c, scope).is_ok())
                .map(|c| {
                    json!({
                        "id": c.id,
                        "name": c.name,
                        "engine": c.engine,
                        "envTag": c.env_tag,
                        "database": c.database,
                    })
                })
                .collect();
            json!(safe)
        }
        "db_schema_inspect" => execute_db_schema_inspect(mgr, scope, args)?,
        "db_query_readonly" | "db_explain" => {
            let conn_id = args
                .get("connectionId")
                .and_then(Value::as_str)
                .ok_or((-32602, "connectionId is required".to_string()))?;
            let sql = args
                .get("sql")
                .and_then(Value::as_str)
                .ok_or((-32602, "sql is required".to_string()))?;
            let conn = mgr
                .get_connection(conn_id)
                .map_err(|e| (-32000, e.message))?;
            authorize_mcp_connection_scoped(&conn, scope).map_err(|e| (-32001, e.message))?;
            let is_write = if conn.engine == DbEngine::Redis {
                tool_name == "db_explain" || is_redis_write_command(sql)
            } else {
                is_write_sql_for_engine(sql, conn.engine)
            };
            if is_write {
                return Err((
                    -32001,
                    "Write SQL statements are blocked by aiter-mcp".to_string(),
                ));
            }
            let max_rows = args
                .get("maxRows")
                .and_then(Value::as_u64)
                .and_then(|n| u32::try_from(n).ok())
                .map_or(MCP_MAX_ROWS, |n| n.clamp(1, MCP_MAX_ROWS));
            let explain = tool_name == "db_explain";
            let (res, _) = mgr
                .execute_query_with_mode(
                    conn_id,
                    &format!("mcp-{}", uuid::Uuid::new_v4().simple()),
                    sql,
                    &ExecOptions {
                        confirm_unsafe: false,
                        max_rows: Some(max_rows),
                        timeout_secs: Some(MCP_TIMEOUT_SECS),
                        explain,
                    },
                    None,
                    true,
                )
                .map_err(|e| (-32000, e.message))?;
            serde_json::to_value(res).map_err(|e| (-32000, e.to_string()))?
        }
        other => return Err((-32601, format!("Unknown read-only DB tool: {other}"))),
    };

    let text = serde_json::to_string(&payload).unwrap_or_default();
    Ok(json!({
        "content": [{ "type": "text", "text": text }]
    }))
}

fn execute_db_schema_inspect(
    mgr: &DbManager,
    scope: &McpScope,
    args: &Value,
) -> Result<Value, (i32, String)> {
    let conn_id = args
        .get("connectionId")
        .and_then(Value::as_str)
        .ok_or((-32602, "connectionId is required".to_string()))?;
    let conn = mgr
        .get_connection(conn_id)
        .map_err(|e| (-32000, e.message))?;
    authorize_mcp_connection_scoped(&conn, scope).map_err(|e| (-32001, e.message))?;
    let target = args.get("schema").and_then(Value::as_str);
    let tables: Vec<String> =
        args.get("tables")
            .and_then(Value::as_array)
            .map_or_default(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .collect()
            });
    let pattern = args
        .get("tablePattern")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let summary_only = args
        .get("summaryOnly")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let tree = mgr
        .inspect_schema(conn_id, target, None)
        .map_err(|e| (-32000, e.message))?;
    format_schema_inspect_payload(tree, &tables, pattern, summary_only)
}

fn glob_match_ci(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.to_ascii_lowercase().chars().collect();
    let t: Vec<char> = text.to_ascii_lowercase().chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_pi, mut match_ti) = (None, 0usize);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_pi = Some(pi);
            match_ti = ti;
            pi += 1;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            match_ti += 1;
            ti = match_ti;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

fn matches_table_pattern(schema: &str, name: &str, pattern: &str) -> bool {
    let clean = pattern.trim();
    if clean.is_empty() {
        return true;
    }
    let qualified = format!("{schema}.{name}");
    let target = if clean.contains('.') {
        qualified.as_str()
    } else {
        name
    };
    if clean.contains('*') || clean.contains('?') {
        glob_match_ci(clean, target)
    } else {
        target
            .to_ascii_lowercase()
            .contains(&clean.to_ascii_lowercase())
    }
}

fn matches_table_filter(
    schema: &str,
    name: &str,
    tables: &[String],
    pattern: Option<&str>,
) -> bool {
    if tables.is_empty() && pattern.is_none() {
        return true;
    }
    let exact_hit = tables.iter().any(|entry| {
        let e = entry.trim();
        if e.contains('.') {
            format!("{schema}.{name}").eq_ignore_ascii_case(e)
        } else {
            name.eq_ignore_ascii_case(e)
        }
    });
    exact_hit || pattern.is_some_and(|pat| matches_table_pattern(schema, name, pat))
}

fn summarize_table_meta(t: &DbTableMeta) -> Value {
    json!({
        "schema": t.schema,
        "name": t.name,
        "kind": t.kind,
        "estimatedRows": t.estimated_rows,
        "columnCount": t.columns.len(),
        "indexCount": t.indexes.len(),
        "foreignKeyCount": t.foreign_keys.len(),
    })
}

fn format_schema_inspect_payload(
    mut tree: DbSchemaTree,
    tables: &[String],
    pattern: Option<&str>,
    summary_only: bool,
) -> Result<Value, (i32, String)> {
    let has_filter = !tables.is_empty() || pattern.is_some();
    if has_filter {
        for schema in &mut tree.schemas {
            schema
                .tables
                .retain(|t| matches_table_filter(&t.schema, &t.name, tables, pattern));
            schema
                .views
                .retain(|v| matches_table_filter(&v.schema, &v.name, tables, pattern));
            schema.routines.clear();
        }
        tree.schemas
            .retain(|s| !s.tables.is_empty() || !s.views.is_empty());
    }
    if !summary_only {
        return serde_json::to_value(tree).map_err(|e| (-32000, e.to_string()));
    }
    let schemas: Vec<Value> = tree
        .schemas
        .iter()
        .map(|s| {
            let tbls: Vec<Value> = s.tables.iter().map(summarize_table_meta).collect();
            let views: Vec<Value> = s.views.iter().map(summarize_table_meta).collect();
            let routines: Vec<Value> = s
                .routines
                .iter()
                .map(|r| json!({ "name": r.name, "kind": r.kind }))
                .collect();
            json!({
                "schemaName": s.schema_name,
                "tables": tbls,
                "views": views,
                "routines": routines,
            })
        })
        .collect();
    Ok(json!({
        "connectionId": tree.connection_id,
        "engine": tree.engine,
        "databaseName": tree.database_name,
        "fetchedAtEpoch": tree.fetched_at_epoch,
        "summaryOnly": true,
        "schemas": schemas,
    }))
}

#[must_use]
pub fn default_aiter_data_dir() -> PathBuf {
    crate::services::platform::resolve_app_data_dir()
}

pub fn run_stdio_server(data_dir: PathBuf) -> Result<(), AppError> {
    run_stdio_server_scoped(data_dir, &McpScope::Unscoped)
}

pub fn run_stdio_server_scoped(data_dir: PathBuf, scope: &McpScope) -> Result<(), AppError> {
    let secrets = default_secret_store();
    let ssh = Arc::new(SshHostService::new(data_dir.clone(), Arc::clone(&secrets)));
    let tunnels = Arc::new(SshTunnelManager::new(ssh));
    let env_svc = Arc::new(crate::services::env_probe::EnvService::new());
    let mgr = DbManager::new(data_dir, secrets, tunnels).with_env_service(env_svc);

    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    let mut out = stdout.lock();
    for line_res in BufReader::new(stdin.lock()).lines() {
        let line = line_res.map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(resp) = handle_mcp_request_scoped(&mgr, scope, trimmed) {
            let serialized = serde_json::to_string(&resp)
                .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?;
            writeln!(out, "{serialized}")
                .and_then(|()| out.flush())
                .map_err(|e| AppError::new(ErrorCode::InternalError, e.to_string()))?;
        }
    }
    mgr.disconnect_all();
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::fs;

    use rusqlite::Connection;
    use uuid::Uuid;

    use super::*;
    use crate::contracts::{DbConnectionSaveRequest, DbEngine, DbSslMode};
    use crate::services::platform::secret_store::{InMemorySecretStore, SecretStore};

    #[test]
    fn enforces_four_security_fuses_on_mcp_bridge() -> Result<(), AppError> {
        let dir = std::env::temp_dir().join(format!("aiter-mcp-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        let db_path = dir.join("dev.sqlite");
        let conn = Connection::open(&db_path)
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
        conn.execute_batch("CREATE TABLE logs (id INTEGER PRIMARY KEY, msg TEXT); INSERT INTO logs VALUES (1, 'ok');")
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;

        let secrets: Arc<dyn SecretStore> = Arc::new(InMemorySecretStore::default());
        let ssh = Arc::new(SshHostService::new(dir.clone(), Arc::clone(&secrets)));
        let tunnels = Arc::new(SshTunnelManager::new(ssh));
        let mgr = DbManager::new(dir.clone(), secrets, tunnels);

        // Save 3 connections: prod (forced denied), dev-unauth (denied), dev-auth (allowed)
        let mk_req = |id: &str, env: DbEnvTag, allowed: bool| DbConnectionSaveRequest {
            config: DbConnectionConfig {
                id: id.to_string(),
                name: id.to_string(),
                engine: DbEngine::Sqlite,
                env_tag: env,
                host: None,
                port: None,
                database: None,
                username: None,
                file_path: Some(db_path.to_string_lossy().to_string()),
                ssl_mode: DbSslMode::Disable,
                ca_cert_path: None,
                ssh_host_id: None,
                secret_ref_id: None,
                tls_secret_ref_id: None,
                read_only: false,
                mcp_readonly_allowed: allowed,
                pinned_project_roots: vec![],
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
        mgr.save_connection(mk_req("prod-1", DbEnvTag::Prod, true))?;
        mgr.save_connection(mk_req("dev-off", DbEnvTag::Dev, false))?;
        mgr.save_connection(mk_req("dev-on", DbEnvTag::Dev, true))?;

        let list_resp = handle_mcp_request(
            &mgr,
            r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"db_list_connections","arguments":{}}}"#,
        )
        .ok_or_else(|| AppError::new(ErrorCode::InternalError, "missing resp"))?;
        let text = list_resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or("");
        assert!(text.contains("dev-on"));
        assert!(!text.contains("prod-1"));
        assert!(!text.contains("dev-off"));

        // Prod direct access denied even if forced
        let prod_resp = handle_mcp_request(
            &mgr,
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"db_query_readonly","arguments":{"connectionId":"prod-1","sql":"SELECT * FROM logs"}}}"#,
        )
        .ok_or_else(|| AppError::new(ErrorCode::InternalError, "missing resp"))?;
        assert!(prod_resp["error"]["code"].as_i64().is_some());

        // Write SQL blocked
        let write_resp = handle_mcp_request(
            &mgr,
            r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"db_query_readonly","arguments":{"connectionId":"dev-on","sql":"DELETE FROM logs WHERE id=1"}}}"#,
        )
        .ok_or_else(|| AppError::new(ErrorCode::InternalError, "missing resp"))?;
        assert!(write_resp["error"]["code"].as_i64().is_some());

        // Authorized read-only query succeeds
        let ok_resp = handle_mcp_request(
            &mgr,
            r#"{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"db_query_readonly","arguments":{"connectionId":"dev-on","sql":"SELECT * FROM logs"}}}"#,
        )
        .ok_or_else(|| AppError::new(ErrorCode::InternalError, "missing resp"))?;
        let ok_text = ok_resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or("");
        assert!(ok_text.contains("\"ok\""));

        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }

    #[test]
    fn db_schema_inspect_filters_tables_and_supports_summary_only() -> Result<(), AppError> {
        let dir = std::env::temp_dir().join(format!("aiter-mcp-schema-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        let db_path = dir.join("dev.sqlite");
        let conn = Connection::open(&db_path)
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
        conn.execute_batch(
            "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT);
             CREATE TABLE order_items (id INTEGER PRIMARY KEY, order_id INTEGER);
             CREATE TABLE audit_logs (id INTEGER PRIMARY KEY, body TEXT);",
        )
        .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;

        let secrets: Arc<dyn SecretStore> = Arc::new(InMemorySecretStore::default());
        let ssh = Arc::new(SshHostService::new(dir.clone(), Arc::clone(&secrets)));
        let tunnels = Arc::new(SshTunnelManager::new(ssh));
        let mgr = DbManager::new(dir.clone(), secrets, tunnels);
        mgr.save_connection(crate::contracts::DbConnectionSaveRequest {
            config: DbConnectionConfig {
                id: "dev-sql".to_string(),
                name: "dev-sql".to_string(),
                engine: DbEngine::Sqlite,
                env_tag: DbEnvTag::Dev,
                host: None,
                port: None,
                database: None,
                username: None,
                file_path: Some(db_path.to_string_lossy().to_string()),
                ssl_mode: DbSslMode::Disable,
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
            password: None,
            clear_password: false,
            tls_passphrase: None,
            clear_tls_passphrase: false,
            discovered_source_id: None,
        })?;

        let filtered = handle_mcp_request(
            &mgr,
            r#"{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"db_schema_inspect","arguments":{"connectionId":"dev-sql","tablePattern":"order_*","summaryOnly":true}}}"#,
        )
        .ok_or_else(|| AppError::new(ErrorCode::InternalError, "missing schema resp"))?;
        let text = filtered["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or("");
        assert!(text.contains("\"order_items\""));
        assert!(!text.contains("\"users\""));
        assert!(!text.contains("\"audit_logs\""));
        assert!(text.contains("\"columnCount\":2"));
        assert!(!text.contains("\"columns\":["));

        let exact = handle_mcp_request(
            &mgr,
            r#"{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"db_schema_inspect","arguments":{"connectionId":"dev-sql","tables":["users"]}}}"#,
        )
        .ok_or_else(|| AppError::new(ErrorCode::InternalError, "missing exact resp"))?;
        let exact_text = exact["result"]["content"][0]["text"].as_str().unwrap_or("");
        assert!(exact_text.contains("\"users\""));
        assert!(exact_text.contains("\"email\""));
        assert!(!exact_text.contains("\"order_items\""));

        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }
}
