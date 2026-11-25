use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use chrono::Utc;
use mysql::{prelude::Queryable, Conn, OptsBuilder, SslOpts, Value as MysqlValue};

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

pub struct MysqlDriver {
    connection_id: String,
    host: String,
    port: u16,
    database: String,
    username: String,
    password: String,
    ssl_mode: DbSslMode,
    active_conn_ids: Arc<Mutex<HashMap<String, u64>>>,
}

impl MysqlDriver {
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
        let port = override_port.or(config.port).unwrap_or(3306);
        let database = config
            .database
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("")
            .to_string();
        let username = config
            .username
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("root")
            .to_string();
        Ok(Self {
            connection_id: config.id.clone(),
            host,
            port,
            database,
            username,
            password: password.unwrap_or_default(),
            ssl_mode: config.ssl_mode,
            active_conn_ids: Arc::new(Mutex::new(HashMap::new())),
        })
    }

    pub fn connect_and_probe(
        config: &DbConnectionConfig,
        password: Option<String>,
        override_host: Option<&str>,
        override_port: Option<u16>,
    ) -> Result<(Self, String), AppError> {
        let drv = Self::from_config(config, password, override_host, override_port)?;
        let mut conn = drv.open_conn(true)?;
        let ver: Option<String> = conn
            .query_first("SELECT VERSION()")
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
        Ok((drv, format!("MySQL {}", ver.unwrap_or_default())))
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

    fn build_opts(&self) -> OptsBuilder {
        let mut builder = OptsBuilder::new()
            .ip_or_hostname(Some(self.host.as_str()))
            .tcp_port(self.port)
            .user(Some(self.username.as_str()))
            .pass((!self.password.is_empty()).then_some(self.password.as_str()));
        if !self.database.is_empty() {
            builder = builder.db_name(Some(self.database.as_str()));
        }
        match self.ssl_mode {
            DbSslMode::Disable => builder.ssl_opts(None::<SslOpts>),
            DbSslMode::Prefer | DbSslMode::Require => {
                let ssl = SslOpts::default().with_danger_accept_invalid_certs(true);
                builder.ssl_opts(Some(ssl))
            }
        }
    }

    fn open_conn(&self, read_only: bool) -> Result<Conn, AppError> {
        let mut conn = Conn::new(self.build_opts())
            .map_err(|e| AppError::new(ErrorCode::DbError, format!("MySQL connect failed: {e}")))?;
        if read_only {
            conn.query_drop("SET SESSION TRANSACTION READ ONLY")
                .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
        }
        Ok(conn)
    }
}

fn mysql_val_to_cell(val: MysqlValue, col_name: Option<&str>) -> DbCellValue {
    match val {
        MysqlValue::NULL => null_cell(),
        MysqlValue::Int(n) => DbCellValue {
            cell_type: DbCellType::Int,
            text: Some(n.to_string()),
            is_null: false,
        },
        MysqlValue::UInt(n) => DbCellValue {
            cell_type: DbCellType::Int,
            text: Some(n.to_string()),
            is_null: false,
        },
        MysqlValue::Float(f) => DbCellValue {
            cell_type: DbCellType::Float,
            text: Some(f.to_string()),
            is_null: false,
        },
        MysqlValue::Double(f) => DbCellValue {
            cell_type: DbCellType::Float,
            text: Some(f.to_string()),
            is_null: false,
        },
        MysqlValue::Date(year, month, day, hour, minute, sec, _) => DbCellValue {
            cell_type: DbCellType::Timestamp,
            text: Some(format!(
                "{year:04}-{month:02}-{day:02} {hour:02}:{minute:02}:{sec:02}"
            )),
            is_null: false,
        },
        MysqlValue::Time(neg, d, h, m, s, _) => DbCellValue {
            cell_type: DbCellType::Text,
            text: Some(format!(
                "{}{}d {h:02}:{m:02}:{s:02}",
                if neg { "-" } else { "" },
                d
            )),
            is_null: false,
        },
        MysqlValue::Bytes(bytes) => {
            if let Ok(txt) = String::from_utf8(bytes.clone()) {
                DbCellValue {
                    cell_type: infer_text_cell_type(&txt, col_name, None),
                    text: Some(txt),
                    is_null: false,
                }
            } else {
                let hex = bytes.iter().take(64).fold(String::new(), |mut acc, b| {
                    use std::fmt::Write as _;
                    let _ = write!(acc, "{b:02x}");
                    acc
                });
                DbCellValue {
                    cell_type: DbCellType::Bytes,
                    text: Some(format!("0x{hex} ({} B)", bytes.len())),
                    is_null: false,
                }
            }
        }
    }
}

fn exec_mysql_stmt(
    conn: &mut Conn,
    sql: &str,
    max_rows: usize,
) -> Result<QueryResultSet, AppError> {
    let start = Instant::now();
    let mut res = conn
        .query_iter(sql)
        .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
    let col_defs: Vec<(String, String)> = res
        .columns()
        .as_ref()
        .iter()
        .map(|c| (c.name_str().to_string(), format!("{:?}", c.column_type())))
        .collect();
    let affected_rows = res.affected_rows();

    let mut rows_out = Vec::new();
    let mut truncated = false;
    if col_defs.is_empty() {
        drop(res);
    } else {
        for raw_row in res.by_ref() {
            let row = raw_row.map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
            if rows_out.len() >= max_rows {
                truncated = true;
                continue;
            }
            let cells = (0..col_defs.len())
                .map(|i| {
                    let val = row.as_ref(i).cloned().unwrap_or(MysqlValue::NULL);
                    mysql_val_to_cell(val, col_defs.get(i).map(|(n, _)| n.as_str()))
                })
                .collect();
            rows_out.push(cells);
        }
    }

    Ok(QueryResultSet {
        columns: enrich_columns_with_table_meta(&col_defs, None),
        rows: rows_out,
        affected_rows,
        total_rows: None,
        truncated,
        elapsed_ms: u64::try_from(start.elapsed().as_millis()).unwrap_or(0),
        source_table: None,
        source_schema: None,
    })
}

#[allow(clippy::too_many_lines)]
fn fetch_mysql_table_meta(conn: &mut Conn, schema: &str, table: &str, kind: &str) -> DbTableMeta {
    let mut columns = Vec::new();
    let col_sql = format!(
        "SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, EXTRA, COLUMN_DEFAULT, COLUMN_COMMENT
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = '{}' AND TABLE_NAME = '{}'
         ORDER BY ORDINAL_POSITION",
        schema.replace('\'', "''"),
        table.replace('\'', "''")
    );
    if let Ok(rows) = conn.query::<(
        String,
        String,
        String,
        String,
        String,
        Option<String>,
        Option<String>,
    ), _>(&col_sql)
    {
        for (name, data_type, nullable, key, extra, default_value, comment) in rows {
            columns.push(DbColumnMeta {
                name,
                data_type,
                nullable: nullable == "YES",
                is_primary_key: key == "PRI",
                is_auto_increment: extra.contains("auto_increment"),
                default_value,
                comment: comment.filter(|c| !c.is_empty()),
            });
        }
    }

    let mut foreign_keys = Vec::new();
    let fk_sql = format!(
        "SELECT CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
         FROM information_schema.KEY_COLUMN_USAGE
         WHERE TABLE_SCHEMA = '{}' AND TABLE_NAME = '{}' AND REFERENCED_TABLE_NAME IS NOT NULL",
        schema.replace('\'', "''"),
        table.replace('\'', "''")
    );
    if let Ok(rows) = conn.query::<(String, String, Option<String>, String, String), _>(&fk_sql) {
        for (name, column_name, ref_schema, ref_table, ref_column) in rows {
            foreign_keys.push(DbForeignKeyMeta {
                name,
                column_name,
                ref_schema,
                ref_table,
                ref_column,
                on_update: None,
                on_delete: None,
            });
        }
    }

    let mut indexes = Vec::new();
    let idx_sql = format!(
        "SELECT INDEX_NAME, NON_UNIQUE, COLUMN_NAME, INDEX_TYPE
         FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA = '{}' AND TABLE_NAME = '{}'
         ORDER BY INDEX_NAME, SEQ_IN_INDEX",
        schema.replace('\'', "''"),
        table.replace('\'', "''")
    );
    if let Ok(rows) = conn.query::<(String, i64, String, String), _>(&idx_sql) {
        for (name, non_unique, col, index_type) in rows {
            if let Some(existing) = indexes
                .iter_mut()
                .find(|i: &&mut DbIndexMeta| i.name == name)
            {
                existing.columns.push(col);
            } else {
                indexes.push(DbIndexMeta {
                    primary: name == "PRIMARY",
                    unique: non_unique == 0,
                    index_type,
                    name,
                    columns: vec![col],
                });
            }
        }
    }

    let mut triggers = Vec::new();
    let trig_sql = format!(
        "SELECT TRIGGER_NAME, ACTION_TIMING, EVENT_MANIPULATION, ACTION_STATEMENT
         FROM information_schema.TRIGGERS
         WHERE EVENT_OBJECT_SCHEMA = '{}' AND EVENT_OBJECT_TABLE = '{}'",
        schema.replace('\'', "''"),
        table.replace('\'', "''")
    );
    if let Ok(rows) = conn.query::<(String, String, String, Option<String>), _>(&trig_sql) {
        for (name, timing, event, definition) in rows {
            triggers.push(DbTriggerMeta {
                name,
                timing,
                event,
                table_name: table.to_string(),
                definition,
            });
        }
    }

    let q_target = qualify_table(Some(schema), table, SqlDialect::Mysql);
    let ddl = conn
        .query_first::<(String, String), _>(format!("SHOW CREATE TABLE {q_target}"))
        .ok()
        .flatten()
        .map(|(_, sql)| sql);

    DbTableMeta {
        schema: schema.to_string(),
        name: table.to_string(),
        kind: kind.to_string(),
        columns,
        foreign_keys,
        indexes,
        triggers,
        ddl,
        estimated_rows: None,
    }
}

impl DbDriver for MysqlDriver {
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
        let mut conn = self.open_conn(true)?;
        let filter_clause = if let Some(sc) = target.filter(|s| !s.is_empty()) {
            format!("TABLE_SCHEMA = '{}'", sc.replace('\'', "''"))
        } else if !self.database.is_empty() {
            format!("TABLE_SCHEMA = '{}'", self.database.replace('\'', "''"))
        } else {
            "TABLE_SCHEMA NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys')"
                .to_string()
        };
        let sql = format!(
            "SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE
             FROM information_schema.TABLES
             WHERE {filter_clause}
             ORDER BY TABLE_SCHEMA, TABLE_NAME"
        );
        let rows: Vec<(String, String, String)> = conn
            .query(sql)
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;

        let mut map: HashMap<String, DbSchemaNode> = HashMap::new();
        for (sc, name, ttype) in rows {
            let kind = if ttype.contains("VIEW") {
                "view"
            } else {
                "table"
            };
            let meta = fetch_mysql_table_meta(&mut conn, &sc, &name, kind);
            let node = map.entry(sc.clone()).or_insert_with(|| DbSchemaNode {
                schema_name: sc,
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

        let routine_sql = format!(
            "SELECT ROUTINE_SCHEMA, ROUTINE_NAME, ROUTINE_TYPE
             FROM information_schema.ROUTINES
             WHERE {}",
            filter_clause.replace("TABLE_SCHEMA", "ROUTINE_SCHEMA")
        );
        if let Ok(rrows) = conn.query::<(String, String, String), _>(routine_sql) {
            for (sc, name, rtype) in rrows {
                if let Some(node) = map.get_mut(&sc) {
                    node.routines.push(DbRoutineMeta {
                        name,
                        kind: rtype.to_ascii_lowercase(),
                        definition: None,
                    });
                }
            }
        }

        let mut schemas: Vec<DbSchemaNode> = map.into_values().collect();
        schemas.sort_by(|a, b| a.schema_name.cmp(&b.schema_name));
        Ok(DbSchemaTree {
            connection_id: self.connection_id.clone(),
            engine: DbEngine::Mysql,
            database_name: (!self.database.is_empty()).then_some(self.database.clone()),
            schemas,
            fetched_at_epoch: Utc::now().timestamp(),
        })
    }

    fn query_table_page(&self, req: &TablePageRequest) -> Result<QueryResultSet, AppError> {
        validate_identifier(&req.table, "table")?;
        let start = Instant::now();
        let mut conn = self.open_conn(true)?;
        let schema = req
            .schema
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(self.database.as_str());
        let meta = fetch_mysql_table_meta(&mut conn, schema, &req.table, "table");
        let target = qualify_table(
            Some(schema).filter(|s| !s.is_empty()),
            &req.table,
            SqlDialect::Mysql,
        );

        let where_sql = build_filter_where_literals(&req.filters, SqlDialect::Mysql)?
            .map_or_else(String::new, |w| format!(" WHERE {w}"));
        let order_sql = if let Some(sort) = &req.sort {
            validate_identifier(&sort.column, "sort column")?;
            let dir = if sort.descending { "DESC" } else { "ASC" };
            format!(
                " ORDER BY {} {dir}",
                quote_ident(&sort.column, SqlDialect::Mysql)
            )
        } else {
            String::new()
        };

        let count_sql = format!("SELECT COUNT(*) FROM {target}{where_sql}");
        let total_rows: Option<u64> = conn.query_first(count_sql).ok().flatten();

        let page_size = req.page_size.clamp(1, 1000);
        let offset = req.page.saturating_mul(page_size);
        let data_sql = format!(
            "SELECT * FROM {target}{where_sql}{order_sql} LIMIT {page_size} OFFSET {offset}"
        );
        let mut res = exec_mysql_stmt(&mut conn, &data_sql, usize::MAX)?;
        let pairs: Vec<(String, String)> = res
            .columns
            .iter()
            .map(|c| (c.name.clone(), c.data_type.clone()))
            .collect();
        res.columns = enrich_columns_with_table_meta(&pairs, Some(&meta));
        res.total_rows = total_rows;
        res.elapsed_ms = u64::try_from(start.elapsed().as_millis()).unwrap_or(0);
        res.source_table = Some(req.table.clone());
        res.source_schema = (!schema.is_empty()).then(|| schema.to_string());
        Ok(res)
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

        let mut conn = self.open_conn(read_only)?;
        let cid: u64 = conn.connection_id().into();
        if let Ok(mut guard) = self.active_conn_ids.lock() {
            guard.insert(query_id.to_string(), cid);
        }
        let max_rows =
            usize::try_from(opts.max_rows.unwrap_or(2000).clamp(1, 50_000)).unwrap_or(2000);

        let res = (|| -> Result<DbQueryExecResult, AppError> {
            let statements = split_sql_statements(sql);
            if statements.is_empty() {
                return Err(AppError::new(
                    ErrorCode::InvalidInput,
                    "No SQL statement to execute",
                ));
            }
            let mut result_sets = Vec::new();
            let mut explain_plan_json = None;
            for raw in &statements {
                let target_sql = if opts.explain && !raw.to_ascii_uppercase().starts_with("EXPLAIN")
                {
                    format!("EXPLAIN FORMAT=JSON {raw}")
                } else {
                    raw.clone()
                };
                let rs = exec_mysql_stmt(&mut conn, &target_sql, max_rows)?;
                if opts.explain && explain_plan_json.is_none() {
                    explain_plan_json = rs
                        .rows
                        .first()
                        .and_then(|r| r.first())
                        .and_then(|c| c.text.clone());
                }
                result_sets.push(rs);
            }
            Ok(DbQueryExecResult {
                query_id: query_id.to_string(),
                result_sets,
                elapsed_ms: u64::try_from(start.elapsed().as_millis()).unwrap_or(0),
                explain_plan_json,
                requires_unsafe_confirm: false,
                risk_kind: None,
                risk_preview_sql: None,
            })
        })();

        if let Ok(mut guard) = self.active_conn_ids.lock() {
            guard.remove(query_id);
        }
        res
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
        let mut conn = self.open_conn(false)?;
        let mut tx = conn
            .start_transaction(mysql::TxOpts::default())
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
        let mut applied_rows = 0u64;
        let mut executed_sql = Vec::with_capacity(mutations.len());

        for mut_item in mutations {
            let stmt_sql = build_mutation_sql_preview(mut_item, SqlDialect::Mysql)?;
            tx.query_drop(&stmt_sql)
                .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
            applied_rows += tx.affected_rows();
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
        let cid = self
            .active_conn_ids
            .lock()
            .ok()
            .and_then(|g| g.get(query_id).copied());
        if let Some(target_cid) = cid {
            if let Ok(mut conn) = self.open_conn(true) {
                let _ = conn.query_drop(format!("KILL QUERY {target_cid}"));
            }
        }
        Ok(())
    }
}
