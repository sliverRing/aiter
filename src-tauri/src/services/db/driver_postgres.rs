use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use chrono::Utc;
use native_tls::TlsConnector;
use postgres::{CancelToken, Client, Config, NoTls, SimpleQueryMessage, SimpleQueryRow};
use postgres_native_tls::MakeTlsConnector;

use crate::contracts::{
    CellMutation, DbCellType, DbCellValue, DbColumnMeta, DbConnectionConfig,
    DbConnectionTestResult, DbEngine, DbForeignKeyMeta, DbIndexMeta, DbQueryExecResult,
    DbRoutineMeta, DbSchemaNode, DbSchemaTree, DbSslMode, DbTableMeta, DbTriggerMeta,
    DriverCapabilities, ExecOptions, MutationReceipt, QueryResultSet, TablePageRequest,
};
use crate::error::{AppError, ErrorCode};
use crate::services::db::guard::{detect_unsafe_query, is_write_sql, split_sql_statements};
use crate::services::db::sql_utils::{
    build_filter_where_literals, build_mutation_sql_preview, enrich_columns_with_table_meta,
    infer_text_cell_type, null_cell, qualify_table, quote_ident, validate_identifier, SqlDialect,
};
use crate::services::db::DbDriver;

pub struct PostgresDriver {
    connection_id: String,
    host: String,
    port: u16,
    database: String,
    username: String,
    password: String,
    ssl_mode: DbSslMode,
    cancels: Arc<Mutex<HashMap<String, CancelToken>>>,
}

impl PostgresDriver {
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
        let port = override_port.or(config.port).unwrap_or(5432);
        let database = config
            .database
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("postgres")
            .to_string();
        let username = config
            .username
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("postgres")
            .to_string();
        Ok(Self {
            connection_id: config.id.clone(),
            host,
            port,
            database,
            username,
            password: password.unwrap_or_default(),
            ssl_mode: config.ssl_mode,
            cancels: Arc::new(Mutex::new(HashMap::new())),
        })
    }

    pub fn connect_and_probe(
        config: &DbConnectionConfig,
        password: Option<String>,
        override_host: Option<&str>,
        override_port: Option<u16>,
    ) -> Result<(Self, String), AppError> {
        let drv = Self::from_config(config, password, override_host, override_port)?;
        let mut client = drv.open_client(true)?;
        let ver: String = client
            .query_one("SELECT version()", &[])
            .ok()
            .and_then(|r| r.try_get::<_, String>(0).ok())
            .unwrap_or_else(|| "PostgreSQL".to_string());
        let short_ver = ver.split(',').next().unwrap_or(&ver).trim().to_string();
        Ok((drv, short_ver))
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

    fn build_pg_config(&self) -> Config {
        let mut cfg = Config::new();
        cfg.host(&self.host);
        cfg.port(self.port);
        cfg.dbname(&self.database);
        cfg.user(&self.username);
        if !self.password.is_empty() {
            cfg.password(&self.password);
        }
        cfg.connect_timeout(Duration::from_secs(8));
        cfg
    }

    fn open_client(&self, read_only: bool) -> Result<Client, AppError> {
        let cfg = self.build_pg_config();
        let mut client = match self.ssl_mode {
            DbSslMode::Disable => cfg.connect(NoTls),
            DbSslMode::Require => {
                let connector = TlsConnector::builder()
                    .danger_accept_invalid_certs(true)
                    .build()
                    .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
                cfg.connect(MakeTlsConnector::new(connector))
            }
            DbSslMode::Prefer => {
                let tls_res = TlsConnector::builder()
                    .danger_accept_invalid_certs(true)
                    .build()
                    .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))
                    .and_then(|c| {
                        cfg.connect(MakeTlsConnector::new(c))
                            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))
                    });
                match tls_res {
                    Ok(c) => Ok(c),
                    Err(_) => cfg.connect(NoTls),
                }
            }
        }
        .map_err(|e| {
            AppError::new(
                ErrorCode::DbError,
                format!("PostgreSQL connect failed: {e}"),
            )
        })?;

        if read_only {
            client
                .batch_execute("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY;")
                .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
        }
        Ok(client)
    }
}

fn simple_val_to_cell(raw: Option<&str>, col_name: &str, dtype: &str) -> DbCellValue {
    let Some(val) = raw else {
        return null_cell();
    };
    let lower_dt = dtype.to_ascii_lowercase();
    let cell_type = if lower_dt.contains("bool") {
        DbCellType::Bool
    } else if lower_dt.contains("int") {
        DbCellType::Int
    } else if lower_dt.contains("float")
        || lower_dt.contains("double")
        || lower_dt.contains("numeric")
        || lower_dt.contains("decimal")
    {
        DbCellType::Float
    } else if lower_dt.contains("bytea") {
        DbCellType::Bytes
    } else {
        infer_text_cell_type(val, Some(col_name), Some(dtype))
    };
    let display = if cell_type == DbCellType::Bool {
        match val {
            "t" => "true".to_string(),
            "f" => "false".to_string(),
            _ => val.to_string(),
        }
    } else {
        val.to_string()
    };
    DbCellValue {
        cell_type,
        text: Some(display),
        is_null: false,
    }
}

fn collect_simple_query_sets(
    messages: Vec<SimpleQueryMessage>,
    max_rows: usize,
    elapsed_ms: u64,
    table_meta: Option<&DbTableMeta>,
    source_schema: Option<&str>,
    source_table: Option<&str>,
) -> Vec<QueryResultSet> {
    let mut sets = Vec::new();
    let mut current_cols: Option<Vec<(String, String)>> = None;
    let mut current_rows: Vec<Vec<DbCellValue>> = Vec::new();
    let mut truncated = false;

    let flush_rows = |sets: &mut Vec<QueryResultSet>,
                      cols: &mut Option<Vec<(String, String)>>,
                      rows: &mut Vec<Vec<DbCellValue>>,
                      trunc: &mut bool| {
        if let Some(col_defs) = cols.take() {
            let qcols = enrich_columns_with_table_meta(&col_defs, table_meta);
            sets.push(QueryResultSet {
                columns: qcols,
                rows: std::mem::take(rows),
                affected_rows: 0,
                total_rows: None,
                truncated: *trunc,
                elapsed_ms,
                source_table: source_table.map(ToString::to_string),
                source_schema: source_schema.map(ToString::to_string),
            });
            *trunc = false;
        }
    };

    for msg in messages {
        match msg {
            SimpleQueryMessage::Row(row) => {
                if current_cols.is_none() {
                    current_cols = Some(
                        row.columns()
                            .iter()
                            .map(|c| {
                                let cname = c.name().to_string();
                                let dtype = table_meta
                                    .and_then(|tm| {
                                        tm.columns
                                            .iter()
                                            .find(|m| m.name == cname)
                                            .map(|m| m.data_type.clone())
                                    })
                                    .unwrap_or_else(|| "text".to_string());
                                (cname, dtype)
                            })
                            .collect(),
                    );
                }
                if current_rows.len() >= max_rows {
                    truncated = true;
                    continue;
                }
                if let Some(cols) = &current_cols {
                    current_rows.push(extract_simple_row(&row, cols));
                }
            }
            SimpleQueryMessage::CommandComplete(affected) => {
                if current_cols.is_some() {
                    flush_rows(
                        &mut sets,
                        &mut current_cols,
                        &mut current_rows,
                        &mut truncated,
                    );
                } else {
                    sets.push(QueryResultSet {
                        columns: Vec::new(),
                        rows: Vec::new(),
                        affected_rows: affected,
                        total_rows: None,
                        truncated: false,
                        elapsed_ms,
                        source_table: source_table.map(ToString::to_string),
                        source_schema: source_schema.map(ToString::to_string),
                    });
                }
            }
            _ => {}
        }
    }
    flush_rows(
        &mut sets,
        &mut current_cols,
        &mut current_rows,
        &mut truncated,
    );
    sets
}

fn extract_simple_row(row: &SimpleQueryRow, cols: &[(String, String)]) -> Vec<DbCellValue> {
    (0..cols.len())
        .map(|i| {
            let (name, dtype) = &cols[i];
            simple_val_to_cell(row.get(i), name, dtype)
        })
        .collect()
}

#[allow(clippy::too_many_lines)]
fn fetch_pg_table_meta(client: &mut Client, schema: &str, table: &str, kind: &str) -> DbTableMeta {
    let mut columns = Vec::new();
    let pk_cols: Vec<String> = client
        .query(
            "SELECT kcu.column_name
             FROM information_schema.table_constraints tc
             JOIN information_schema.key_column_usage kcu
               ON tc.constraint_name = kcu.constraint_name
              AND tc.table_schema = kcu.table_schema
             WHERE tc.constraint_type = 'PRIMARY KEY'
               AND tc.table_schema = $1
               AND tc.table_name = $2",
            &[&schema, &table],
        )
        .unwrap_or_default()
        .into_iter()
        .filter_map(|r| r.try_get::<_, String>(0).ok())
        .collect();

    if let Ok(rows) = client.query(
        "SELECT column_name, data_type, is_nullable, column_default
         FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = $2
         ORDER BY ordinal_position",
        &[&schema, &table],
    ) {
        for r in rows {
            let name: String = r.try_get(0).unwrap_or_default();
            let data_type: String = r.try_get(1).unwrap_or_default();
            let nullable_str: String = r.try_get(2).unwrap_or_else(|_| "YES".to_string());
            let default_value: Option<String> = r.try_get(3).ok().flatten();
            let is_auto = default_value
                .as_deref()
                .is_some_and(|d| d.contains("nextval("));
            columns.push(DbColumnMeta {
                is_primary_key: pk_cols.contains(&name),
                name,
                data_type,
                nullable: nullable_str == "YES",
                is_auto_increment: is_auto,
                default_value,
                comment: None,
            });
        }
    }

    let mut foreign_keys = Vec::new();
    if let Ok(rows) = client.query(
        "SELECT tc.constraint_name, kcu.column_name,
                ccu.table_schema AS ref_schema, ccu.table_name AS ref_table, ccu.column_name AS ref_column
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
         JOIN information_schema.constraint_column_usage ccu
           ON ccu.constraint_name = tc.constraint_name AND ccu.constraint_schema = tc.table_schema
         WHERE tc.constraint_type = 'FOREIGN KEY'
           AND tc.table_schema = $1 AND tc.table_name = $2",
        &[&schema, &table],
    ) {
        for r in rows {
            foreign_keys.push(DbForeignKeyMeta {
                name: r.try_get(0).unwrap_or_default(),
                column_name: r.try_get(1).unwrap_or_default(),
                ref_schema: r.try_get(2).ok(),
                ref_table: r.try_get(3).unwrap_or_default(),
                ref_column: r.try_get(4).unwrap_or_default(),
                on_update: None,
                on_delete: None,
            });
        }
    }

    let mut indexes = Vec::new();
    if let Ok(rows) = client.query(
        "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = $2 ORDER BY indexname",
        &[&schema, &table],
    ) {
        for r in rows {
            let idx_name: String = r.try_get(0).unwrap_or_default();
            let def: String = r.try_get(1).unwrap_or_default();
            indexes.push(DbIndexMeta {
                primary: idx_name.ends_with("_pkey"),
                unique: def.to_ascii_uppercase().contains("CREATE UNIQUE INDEX"),
                index_type: "BTREE".to_string(),
                name: idx_name,
                columns: Vec::new(),
            });
        }
    }

    let mut triggers = Vec::new();
    if let Ok(rows) = client.query(
        "SELECT trigger_name, action_timing, event_manipulation, action_statement
         FROM information_schema.triggers
         WHERE event_object_schema = $1 AND event_object_table = $2",
        &[&schema, &table],
    ) {
        for r in rows {
            triggers.push(DbTriggerMeta {
                name: r.try_get(0).unwrap_or_default(),
                timing: r.try_get(1).unwrap_or_default(),
                event: r.try_get(2).unwrap_or_default(),
                table_name: table.to_string(),
                definition: r.try_get(3).ok(),
            });
        }
    }

    DbTableMeta {
        schema: schema.to_string(),
        name: table.to_string(),
        kind: kind.to_string(),
        columns,
        foreign_keys,
        indexes,
        triggers,
        ddl: None,
        estimated_rows: None,
    }
}

impl DbDriver for PostgresDriver {
    fn capabilities(&self) -> DriverCapabilities {
        DriverCapabilities {
            supports_sql: true,
            supports_schemas: true,
            supports_explain: true,
            supports_mutations: true,
            supports_ddl: true,
            supports_redis: false,
            supports_cancel: true,
        }
    }

    fn inspect_schema(&self, target: Option<&str>) -> Result<DbSchemaTree, AppError> {
        let mut client = self.open_client(true)?;
        let rows = client
            .query(
                "SELECT table_schema, table_name, table_type
                 FROM information_schema.tables
                 WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
                 ORDER BY table_schema, table_name",
                &[],
            )
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;

        let mut schema_map: HashMap<String, DbSchemaNode> = HashMap::new();
        for row in rows {
            let schema_name: String = row.try_get(0).unwrap_or_else(|_| "public".to_string());
            if let Some(filter_sc) = target.filter(|s| !s.is_empty()) {
                if schema_name != filter_sc {
                    continue;
                }
            }
            let table_name: String = row.try_get(1).unwrap_or_default();
            let raw_type: String = row.try_get(2).unwrap_or_default();
            let kind = if raw_type.contains("VIEW") {
                "view"
            } else {
                "table"
            };
            let meta = fetch_pg_table_meta(&mut client, &schema_name, &table_name, kind);
            let node = schema_map
                .entry(schema_name.clone())
                .or_insert_with(|| DbSchemaNode {
                    schema_name,
                    tables: Vec::new(),
                    views: Vec::new(),
                    routines: Vec::new(),
                });
            if kind == "view" {
                node.views.push(meta);
            } else {
                node.tables.push(meta);
            }
        }

        if let Ok(rrows) = client.query(
            "SELECT routine_schema, routine_name, routine_type
             FROM information_schema.routines
             WHERE routine_schema NOT IN ('pg_catalog', 'information_schema')
             ORDER BY routine_schema, routine_name",
            &[],
        ) {
            for r in rrows {
                let sc: String = r.try_get(0).unwrap_or_else(|_| "public".to_string());
                let name: String = r.try_get(1).unwrap_or_default();
                let rtype: String = r.try_get(2).unwrap_or_else(|_| "FUNCTION".to_string());
                if let Some(node) = schema_map.get_mut(&sc) {
                    node.routines.push(DbRoutineMeta {
                        name,
                        kind: rtype.to_ascii_lowercase(),
                        definition: None,
                    });
                }
            }
        }

        let mut schemas: Vec<DbSchemaNode> = schema_map.into_values().collect();
        schemas.sort_by(|a, b| a.schema_name.cmp(&b.schema_name));
        Ok(DbSchemaTree {
            connection_id: self.connection_id.clone(),
            engine: DbEngine::Postgres,
            database_name: Some(self.database.clone()),
            schemas,
            fetched_at_epoch: Utc::now().timestamp(),
        })
    }

    fn query_table_page(&self, req: &TablePageRequest) -> Result<QueryResultSet, AppError> {
        validate_identifier(&req.table, "table")?;
        let start = Instant::now();
        let mut client = self.open_client(true)?;
        let schema = req.schema.as_deref().unwrap_or("public");
        let meta = fetch_pg_table_meta(&mut client, schema, &req.table, "table");
        let target = qualify_table(Some(schema), &req.table, SqlDialect::Postgres);

        let where_sql = build_filter_where_literals(&req.filters, SqlDialect::Postgres)?
            .map_or_else(String::new, |w| format!(" WHERE {w}"));
        let order_sql = if let Some(sort) = &req.sort {
            validate_identifier(&sort.column, "sort column")?;
            let dir = if sort.descending { "DESC" } else { "ASC" };
            format!(
                " ORDER BY {} {dir}",
                quote_ident(&sort.column, SqlDialect::Postgres)
            )
        } else {
            String::new()
        };

        let count_sql = format!("SELECT COUNT(*) FROM {target}{where_sql}");
        let total_rows: Option<u64> = client
            .query_one(&count_sql, &[])
            .ok()
            .and_then(|r| r.try_get::<_, i64>(0).ok())
            .and_then(|n| u64::try_from(n).ok());

        let page_size = req.page_size.clamp(1, 1000);
        let offset = req.page.saturating_mul(page_size);
        let data_sql = format!(
            "SELECT * FROM {target}{where_sql}{order_sql} LIMIT {page_size} OFFSET {offset};"
        );
        let msgs = client
            .simple_query(&data_sql)
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
        let elapsed_ms = u64::try_from(start.elapsed().as_millis()).unwrap_or(0);
        let mut sets = collect_simple_query_sets(
            msgs,
            usize::MAX,
            elapsed_ms,
            Some(&meta),
            Some(schema),
            Some(req.table.as_str()),
        );
        let mut out = sets.pop().unwrap_or(QueryResultSet {
            columns: Vec::new(),
            rows: Vec::new(),
            affected_rows: 0,
            total_rows,
            truncated: false,
            elapsed_ms,
            source_table: Some(req.table.clone()),
            source_schema: Some(schema.to_string()),
        });
        out.total_rows = total_rows;
        Ok(out)
    }

    fn execute_query(
        &self,
        query_id: &str,
        sql: &str,
        opts: &ExecOptions,
        read_only: bool,
    ) -> Result<DbQueryExecResult, AppError> {
        let start = Instant::now();
        if read_only && is_write_sql(sql) {
            return Err(AppError::new(
                ErrorCode::DbReadOnlyBlocked,
                "Write statement blocked by read-only protection",
            ));
        }
        if !opts.confirm_unsafe {
            if let Some(finding) = detect_unsafe_query(sql) {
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

        let mut client = self.open_client(read_only)?;
        if let Ok(mut guard) = self.cancels.lock() {
            guard.insert(query_id.to_string(), client.cancel_token());
        }
        if let Some(secs) = opts.timeout_secs {
            let ms = u64::from(secs.clamp(1, 300)) * 1000;
            let _ = client.batch_execute(&format!("SET statement_timeout = {ms};"));
        }

        let max_rows =
            usize::try_from(opts.max_rows.unwrap_or(2000).clamp(1, 50_000)).unwrap_or(2000);
        let exec_res = (|| -> Result<DbQueryExecResult, AppError> {
            let statements = split_sql_statements(sql);
            if statements.is_empty() {
                return Err(AppError::new(
                    ErrorCode::InvalidInput,
                    "No SQL statement to execute",
                ));
            }
            let target_sql = if opts.explain && statements.len() == 1 {
                format!("EXPLAIN (FORMAT JSON) {}", statements[0])
            } else {
                sql.to_string()
            };
            let msgs = client
                .simple_query(&target_sql)
                .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
            let elapsed_ms = u64::try_from(start.elapsed().as_millis()).unwrap_or(0);
            let result_sets =
                collect_simple_query_sets(msgs, max_rows, elapsed_ms, None, None, None);
            let explain_plan_json = if opts.explain {
                result_sets
                    .first()
                    .and_then(|rs| rs.rows.first())
                    .and_then(|r| r.first())
                    .and_then(|c| c.text.clone())
            } else {
                None
            };
            Ok(DbQueryExecResult {
                query_id: query_id.to_string(),
                result_sets,
                elapsed_ms,
                explain_plan_json,
                requires_unsafe_confirm: false,
                risk_kind: None,
                risk_preview_sql: None,
            })
        })();

        if let Ok(mut guard) = self.cancels.lock() {
            guard.remove(query_id);
        }
        exec_res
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
        if mutations.is_empty() {
            return Ok(MutationReceipt {
                applied_rows: 0,
                executed_sql: Vec::new(),
            });
        }
        let mut client = self.open_client(false)?;
        let mut tx = client
            .transaction()
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
        let mut applied_rows = 0u64;
        let mut executed_sql = Vec::with_capacity(mutations.len());

        for mut_item in mutations {
            let stmt_sql = build_mutation_sql_preview(mut_item, SqlDialect::Postgres)?;
            let affected = tx
                .execute(stmt_sql.as_str(), &[])
                .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
            applied_rows += affected;
            executed_sql.push(stmt_sql);
        }
        tx.commit()
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
        Ok(MutationReceipt {
            applied_rows,
            executed_sql,
        })
    }

    fn cancel_running(&self, query_id: &str) -> Result<(), AppError> {
        let token = self
            .cancels
            .lock()
            .ok()
            .and_then(|g| g.get(query_id).cloned());
        if let Some(tok) = token {
            match self.ssl_mode {
                DbSslMode::Disable => {
                    let _ = tok.cancel_query(NoTls);
                }
                _ => {
                    if let Ok(c) = TlsConnector::builder()
                        .danger_accept_invalid_certs(true)
                        .build()
                    {
                        let _ = tok.cancel_query(MakeTlsConnector::new(c));
                    }
                }
            }
        }
        Ok(())
    }
}
