use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use chrono::Utc;
use mysql::{prelude::Queryable, Conn, OptsBuilder, Params, SslOpts, Value as MysqlValue};

use crate::contracts::{
    CellMutation, DbCellType, DbCellValue, DbColumnMeta, DbConnectionConfig,
    DbConnectionTestResult, DbEngine, DbForeignKeyMeta, DbIndexMeta, DbQueryExecResult,
    DbRoutineMeta, DbSchemaNode, DbSchemaTree, DbSslMode, DbTableMeta, DbTriggerMeta,
    DriverCapabilities, ExecOptions, MutationReceipt, QueryResultSet, TablePageRequest,
};
use crate::error::{AppError, ErrorCode};
use crate::services::db::guard::{
    detect_unsafe_query_for_engine, is_write_sql_for_engine, split_sql_statements_for_engine,
};
use crate::services::db::sql_utils::{
    build_mutation_sql_preview, build_parameterized_filter_where, build_parameterized_mutation,
    enrich_columns_with_table_meta, format_std_error_chain, infer_text_cell_type, null_cell,
    qualify_table, quote_ident, validate_identifier, SqlDialect,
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
    ca_cert_path: Option<String>,
    ro_conn: Mutex<Option<Conn>>,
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
            ca_cert_path: config
                .ca_cert_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            ro_conn: Mutex::new(None),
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
        let mut conn = drv.open_conn_with_timeout(true, None)?;
        let ver: Option<String> = conn.query_first("SELECT VERSION()").map_err(db_error)?;
        if let Ok(mut guard) = drv.ro_conn.lock() {
            *guard = Some(conn);
        }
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

    fn build_opts_with_timeout(
        &self,
        ssl_mode: DbSslMode,
        timeout_secs: Option<u32>,
    ) -> OptsBuilder {
        let rw_secs = u64::from(timeout_secs.unwrap_or(30).clamp(1, 300));
        let mut builder = OptsBuilder::new()
            .ip_or_hostname(Some(self.host.as_str()))
            .tcp_port(self.port)
            .tcp_connect_timeout(Some(std::time::Duration::from_secs(8)))
            .read_timeout(Some(std::time::Duration::from_secs(rw_secs)))
            .write_timeout(Some(std::time::Duration::from_secs(rw_secs)))
            .user(Some(self.username.as_str()))
            .pass((!self.password.is_empty()).then_some(self.password.as_str()));
        if !self.database.is_empty() {
            builder = builder.db_name(Some(self.database.as_str()));
        }
        match ssl_mode {
            DbSslMode::Disable => builder.ssl_opts(None::<SslOpts>),
            DbSslMode::Prefer | DbSslMode::Require | DbSslMode::VerifyFull => {
                let mut ssl = SslOpts::default().with_danger_accept_invalid_certs(false);
                if let Some(ca) = &self.ca_cert_path {
                    ssl = ssl.with_root_cert_path(Some(std::path::PathBuf::from(ca)));
                }
                builder.ssl_opts(Some(ssl))
            }
            DbSslMode::VerifyCa => {
                let mut ssl = SslOpts::default()
                    .with_danger_accept_invalid_certs(false)
                    .with_danger_skip_domain_validation(true);
                if let Some(ca) = &self.ca_cert_path {
                    ssl = ssl.with_root_cert_path(Some(std::path::PathBuf::from(ca)));
                }
                builder.ssl_opts(Some(ssl))
            }
        }
    }

    fn open_conn(&self, read_only: bool) -> Result<Conn, AppError> {
        self.open_conn_with_timeout(read_only, None)
    }

    fn open_conn_with_timeout(
        &self,
        read_only: bool,
        timeout_secs: Option<u32>,
    ) -> Result<Conn, AppError> {
        let mut conn = match self.ssl_mode {
            DbSslMode::Prefer => Conn::new(
                self.build_opts_with_timeout(DbSslMode::Require, timeout_secs),
            )
            .or_else(|_| Conn::new(self.build_opts_with_timeout(DbSslMode::Disable, timeout_secs))),
            mode => Conn::new(self.build_opts_with_timeout(mode, timeout_secs)),
        }
        .map_err(|e| {
            AppError::new(
                ErrorCode::DbError,
                format!("MySQL connect failed: {}", format_std_error_chain(&e)),
            )
        })?;
        conn.query_drop("SET SESSION sql_mode = CONCAT(@@sql_mode, ',NO_BACKSLASH_ESCAPES')")
            .map_err(db_error)?;
        if read_only {
            conn.query_drop("SET SESSION TRANSACTION READ ONLY")
                .map_err(db_error)?;
        }
        if let Some(secs) = timeout_secs {
            let ms = u64::from(secs.clamp(1, 300)) * 1000;
            let _ = conn.query_drop(format!("SET SESSION max_execution_time = {ms}"));
        }
        Ok(conn)
    }

    fn with_ro_conn<T, F>(&self, f: F) -> Result<T, AppError>
    where
        F: FnOnce(&mut Conn) -> Result<T, AppError>,
    {
        let cached = self.ro_conn.lock().ok().and_then(|mut g| g.take());
        let mut conn = match cached {
            Some(mut c) => {
                if c.ping().is_ok() {
                    c
                } else {
                    self.open_conn(true)?
                }
            }
            None => self.open_conn(true)?,
        };
        let res = f(&mut conn);
        if res.is_ok() {
            if let Ok(mut g) = self.ro_conn.lock() {
                *g = Some(conn);
            }
        }
        res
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

fn cell_to_mysql_value(cell: &DbCellValue) -> Result<MysqlValue, AppError> {
    if cell.is_null || cell.cell_type == DbCellType::Null {
        return Ok(MysqlValue::NULL);
    }
    let text = cell.text.as_deref().unwrap_or("");
    match cell.cell_type {
        DbCellType::Bool => {
            let low = text.trim().to_ascii_lowercase();
            Ok(MysqlValue::Int(i64::from(
                low == "true" || low == "1" || low == "t",
            )))
        }
        DbCellType::Int => {
            if let Ok(n) = text.trim().parse::<i64>() {
                Ok(MysqlValue::Int(n))
            } else {
                Ok(MysqlValue::Bytes(text.as_bytes().to_vec()))
            }
        }
        DbCellType::Float => {
            if let Some(f) = text.trim().parse::<f64>().ok().filter(|n| n.is_finite()) {
                Ok(MysqlValue::Double(f))
            } else {
                Err(AppError::new(
                    ErrorCode::InvalidInput,
                    format!("Invalid finite numeric value: {text}"),
                ))
            }
        }
        _ => Ok(MysqlValue::Bytes(text.as_bytes().to_vec())),
    }
}

fn exec_mysql_stmt(
    conn: &mut Conn,
    sql: &str,
    max_rows: usize,
) -> Result<QueryResultSet, AppError> {
    let start = Instant::now();
    let res = conn.query_iter(sql).map_err(db_error)?;
    collect_mysql_query_result(res, start, max_rows)
}

fn exec_mysql_stmt_params(
    conn: &mut Conn,
    sql: &str,
    params: Params,
    max_rows: usize,
) -> Result<QueryResultSet, AppError> {
    let start = Instant::now();
    let res = conn.exec_iter(sql, params).map_err(db_error)?;
    collect_mysql_query_result(res, start, max_rows)
}

fn collect_mysql_query_result<P: mysql::prelude::Protocol>(
    mut res: mysql::QueryResult<'_, '_, '_, P>,
    start: Instant,
    max_rows: usize,
) -> Result<QueryResultSet, AppError> {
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
            let row = raw_row.map_err(db_error)?;
            if rows_out.len() >= max_rows {
                truncated = true;
                break;
            }
            let cells = (0..col_defs.len())
                .map(|i| {
                    let val = row.as_ref(i).cloned().unwrap_or(MysqlValue::NULL);
                    mysql_val_to_cell(val, col_defs.get(i).map(|(n, _)| n.as_str()))
                })
                .collect();
            rows_out.push(cells);
        }
        drop(res);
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
    let col_sql = "SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, EXTRA, COLUMN_DEFAULT, COLUMN_COMMENT
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
         ORDER BY ORDINAL_POSITION";
    if let Ok(rows) = conn.exec::<(
        String,
        String,
        String,
        String,
        String,
        Option<String>,
        Option<String>,
    ), _, _>(col_sql, (schema, table))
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
    let fk_sql = "SELECT CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
         FROM information_schema.KEY_COLUMN_USAGE
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL";
    if let Ok(rows) =
        conn.exec::<(String, String, Option<String>, String, String), _, _>(fk_sql, (schema, table))
    {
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
    let idx_sql = "SELECT INDEX_NAME, NON_UNIQUE, COLUMN_NAME, INDEX_TYPE
         FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
         ORDER BY INDEX_NAME, SEQ_IN_INDEX";
    if let Ok(rows) = conn.exec::<(String, i64, String, String), _, _>(idx_sql, (schema, table)) {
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
    let trig_sql = "SELECT TRIGGER_NAME, ACTION_TIMING, EVENT_MANIPULATION, ACTION_STATEMENT
         FROM information_schema.TRIGGERS
         WHERE EVENT_OBJECT_SCHEMA = ? AND EVENT_OBJECT_TABLE = ?";
    if let Ok(rows) =
        conn.exec::<(String, String, String, Option<String>), _, _>(trig_sql, (schema, table))
    {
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

type MysqlColumnRow = (
    String,
    String,
    String,
    String,
    String,
    String,
    String,
    Option<String>,
    Option<String>,
);
type MysqlFkRow = (
    String,
    String,
    String,
    String,
    Option<String>,
    String,
    String,
);
type MysqlIndexRow = (String, String, String, i64, String, String);
type MysqlTriggerRow = (String, String, String, String, String, Option<String>);

fn db_error(error: impl std::error::Error + 'static) -> AppError {
    AppError::new(ErrorCode::DbError, format_std_error_chain(&error))
}

impl DbDriver for MysqlDriver {
    fn replace_table_rows(
        &self,
        schema: Option<&str>,
        table: &str,
        write_rows: &mut super::ImportRows<'_>,
    ) -> Result<u64, AppError> {
        let mut conn = self.open_conn(false)?;
        let opts =
            mysql::TxOpts::default().set_isolation_level(Some(mysql::IsolationLevel::Serializable));
        let mut tx = conn.start_transaction(opts).map_err(db_error)?;
        let target = qualify_table(schema, table, SqlDialect::Mysql);
        // Pin this table's metadata while checking its engine and replacing its rows.
        tx.query_drop(format!("SELECT 1 FROM {target} LIMIT 0"))
            .map_err(db_error)?;
        let transactional: Option<u8> = tx.exec_first(
            "SELECT 1 FROM information_schema.TABLES t JOIN information_schema.ENGINES e ON e.ENGINE=t.ENGINE
             WHERE t.TABLE_SCHEMA=COALESCE(?, DATABASE()) AND t.TABLE_NAME=? AND t.TABLE_TYPE='BASE TABLE' AND e.TRANSACTIONS='YES'",
            (schema, table),
        ).map_err(db_error)?;
        if transactional != Some(1) {
            return Err(AppError::new(
                ErrorCode::DbReplaceUnsupported,
                "Target table cannot roll back a replacement",
            ));
        }
        tx.query_drop(format!("DELETE FROM {target}"))
            .map_err(db_error)?;
        let rows = write_rows(&mut |batch| {
            for insert in batch {
                tx.query_drop(insert).map_err(db_error)?;
            }
            Ok(())
        })?;
        tx.commit().map_err(db_error)?;
        Ok(rows)
    }

    fn capabilities(&self) -> DriverCapabilities {
        super::sidecar::capabilities_for_engine(DbEngine::Mysql)
    }

    #[allow(clippy::too_many_lines)]
    fn inspect_schema(&self, target: Option<&str>) -> Result<DbSchemaTree, AppError> {
        self.with_ro_conn(|conn| {
            let scoped_schema = target
                .filter(|s| !s.is_empty())
                .or((!self.database.is_empty()).then_some(self.database.as_str()));
            let rows: Vec<(String, String, String)> = if let Some(sc) = scoped_schema {
                conn.exec(
                    "SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE
                     FROM information_schema.TABLES
                     WHERE TABLE_SCHEMA = ?
                     ORDER BY TABLE_SCHEMA, TABLE_NAME",
                    (sc,),
                )
            } else {
                conn.query(
                    "SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE
                     FROM information_schema.TABLES
                     WHERE TABLE_SCHEMA NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys')
                     ORDER BY TABLE_SCHEMA, TABLE_NAME",
                )
            }
            .map_err(db_error)?;

            let mut cols_by_tbl: HashMap<(String, String), Vec<DbColumnMeta>> = HashMap::new();
            let col_rows_res: Result<Vec<MysqlColumnRow>, _> = if let Some(sc) = scoped_schema {
                conn.exec(
                    "SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, EXTRA, COLUMN_DEFAULT, COLUMN_COMMENT
                     FROM information_schema.COLUMNS
                     WHERE TABLE_SCHEMA = ?
                     ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION",
                    (sc,),
                )
            } else {
                conn.query(
                    "SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, EXTRA, COLUMN_DEFAULT, COLUMN_COMMENT
                     FROM information_schema.COLUMNS
                     WHERE TABLE_SCHEMA NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys')
                     ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION",
                )
            };
            if let Ok(col_rows) = col_rows_res {
                for (sc, tbl, name, data_type, nullable, key, extra, default_value, comment) in col_rows {
                    cols_by_tbl.entry((sc, tbl)).or_default().push(DbColumnMeta {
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

            let mut fks_by_tbl: HashMap<(String, String), Vec<DbForeignKeyMeta>> = HashMap::new();
            let fk_rows_res: Result<Vec<MysqlFkRow>, _> =
                if let Some(sc) = scoped_schema {
                    conn.exec(
                        "SELECT TABLE_SCHEMA, TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
                         FROM information_schema.KEY_COLUMN_USAGE
                         WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL",
                        (sc,),
                    )
                } else {
                    conn.query(
                        "SELECT TABLE_SCHEMA, TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
                         FROM information_schema.KEY_COLUMN_USAGE
                         WHERE TABLE_SCHEMA NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys') AND REFERENCED_TABLE_NAME IS NOT NULL",
                    )
                };
            if let Ok(fk_rows) = fk_rows_res {
                for (sc, tbl, name, column_name, ref_schema, ref_table, ref_column) in fk_rows {
                    fks_by_tbl.entry((sc, tbl)).or_default().push(DbForeignKeyMeta {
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

            let mut idx_by_tbl: HashMap<(String, String), Vec<DbIndexMeta>> = HashMap::new();
            let idx_rows_res: Result<Vec<MysqlIndexRow>, _> =
                if let Some(sc) = scoped_schema {
                    conn.exec(
                        "SELECT TABLE_SCHEMA, TABLE_NAME, INDEX_NAME, NON_UNIQUE, COLUMN_NAME, INDEX_TYPE
                         FROM information_schema.STATISTICS
                         WHERE TABLE_SCHEMA = ?
                         ORDER BY TABLE_SCHEMA, TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX",
                        (sc,),
                    )
                } else {
                    conn.query(
                        "SELECT TABLE_SCHEMA, TABLE_NAME, INDEX_NAME, NON_UNIQUE, COLUMN_NAME, INDEX_TYPE
                         FROM information_schema.STATISTICS
                         WHERE TABLE_SCHEMA NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys')
                         ORDER BY TABLE_SCHEMA, TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX",
                    )
                };
            if let Ok(idx_rows) = idx_rows_res {
                for (sc, tbl, name, non_unique, col, index_type) in idx_rows {
                    let list = idx_by_tbl.entry((sc, tbl)).or_default();
                    if let Some(existing) = list.iter_mut().find(|i| i.name == name) {
                        existing.columns.push(col);
                    } else {
                        list.push(DbIndexMeta {
                            primary: name == "PRIMARY",
                            unique: non_unique == 0,
                            index_type,
                            name,
                            columns: vec![col],
                        });
                    }
                }
            }

            let mut trig_by_tbl: HashMap<(String, String), Vec<DbTriggerMeta>> = HashMap::new();
            let trig_rows_res: Result<Vec<MysqlTriggerRow>, _> =
                if let Some(sc) = scoped_schema {
                    conn.exec(
                        "SELECT EVENT_OBJECT_SCHEMA, EVENT_OBJECT_TABLE, TRIGGER_NAME, ACTION_TIMING, EVENT_MANIPULATION, ACTION_STATEMENT
                         FROM information_schema.TRIGGERS
                         WHERE EVENT_OBJECT_SCHEMA = ?",
                        (sc,),
                    )
                } else {
                    conn.query(
                        "SELECT EVENT_OBJECT_SCHEMA, EVENT_OBJECT_TABLE, TRIGGER_NAME, ACTION_TIMING, EVENT_MANIPULATION, ACTION_STATEMENT
                         FROM information_schema.TRIGGERS
                         WHERE EVENT_OBJECT_SCHEMA NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys')",
                    )
                };
            if let Ok(trig_rows) = trig_rows_res {
                for (sc, tbl, name, timing, event, definition) in trig_rows {
                    trig_by_tbl.entry((sc, tbl.clone())).or_default().push(DbTriggerMeta {
                        name,
                        timing,
                        event,
                        table_name: tbl,
                        definition,
                    });
                }
            }

            let mut map: HashMap<String, DbSchemaNode> = HashMap::new();
            for (sc, name, ttype) in rows {
                let kind = if ttype.contains("VIEW") { "view" } else { "table" };
                let key = (sc.clone(), name.clone());
                let meta = DbTableMeta {
                    schema: sc.clone(),
                    name,
                    kind: kind.to_string(),
                    columns: cols_by_tbl.remove(&key).unwrap_or_default(),
                    foreign_keys: fks_by_tbl.remove(&key).unwrap_or_default(),
                    indexes: idx_by_tbl.remove(&key).unwrap_or_default(),
                    triggers: trig_by_tbl.remove(&key).unwrap_or_default(),
                    ddl: None,
                    estimated_rows: None,
                };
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

            let rrows_res: Result<Vec<(String, String, String)>, _> = if let Some(sc) = scoped_schema {
                conn.exec(
                    "SELECT ROUTINE_SCHEMA, ROUTINE_NAME, ROUTINE_TYPE
                     FROM information_schema.ROUTINES
                     WHERE ROUTINE_SCHEMA = ?",
                    (sc,),
                )
            } else {
                conn.query(
                    "SELECT ROUTINE_SCHEMA, ROUTINE_NAME, ROUTINE_TYPE
                     FROM information_schema.ROUTINES
                     WHERE ROUTINE_SCHEMA NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys')",
                )
            };
            if let Ok(rrows) = rrows_res {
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
        })
    }

    fn inspect_table(
        &self,
        schema: Option<&str>,
        table: &str,
    ) -> Result<Option<DbTableMeta>, AppError> {
        let sc = schema
            .filter(|s| !s.is_empty())
            .unwrap_or(self.database.as_str());
        self.with_ro_conn(|conn| {
            let meta = fetch_mysql_table_meta(conn, sc, table, "table");
            Ok((!meta.columns.is_empty()).then_some(meta))
        })
    }

    fn query_table_page(&self, req: &TablePageRequest) -> Result<QueryResultSet, AppError> {
        if let Some(sc) = req
            .schema
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            validate_identifier(sc, "schema")?;
        }
        validate_identifier(&req.table, "table")?;
        let start = Instant::now();
        let schema = req
            .schema
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(self.database.as_str());
        self.with_ro_conn(|conn| {
            let meta = fetch_mysql_table_meta(conn, schema, &req.table, "table");
            let target = qualify_table(
                Some(schema).filter(|s| !s.is_empty()),
                &req.table,
                SqlDialect::Mysql,
            );

            let (where_opt, filter_params) =
                build_parameterized_filter_where(&req.filters, SqlDialect::Mysql)?;
            let where_sql = where_opt.map_or_else(String::new, |w| format!(" WHERE {w}"));
            let mysql_params: Vec<MysqlValue> = filter_params
                .iter()
                .map(|p| MysqlValue::Bytes(p.value.as_bytes().to_vec()))
                .collect();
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
            let total_rows: Option<u64> = conn
                .exec_first(count_sql, Params::Positional(mysql_params.clone()))
                .ok()
                .flatten();

            let page_size = req.page_size.clamp(1, 1000);
            let offset = req.page.saturating_mul(page_size);
            let data_sql = format!(
                "SELECT * FROM {target}{where_sql}{order_sql} LIMIT {page_size} OFFSET {offset}"
            );
            let mut res = exec_mysql_stmt_params(
                conn,
                &data_sql,
                Params::Positional(mysql_params),
                usize::MAX,
            )?;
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
        })
    }

    fn execute_query(
        &self,
        query_id: &str,
        sql: &str,
        opts: &ExecOptions,
        read_only: bool,
    ) -> Result<DbQueryExecResult, AppError> {
        let start = Instant::now();
        if read_only && is_write_sql_for_engine(sql, DbEngine::Mysql) {
            return Err(AppError::new(
                ErrorCode::DbReadOnlyBlocked,
                "Write statement blocked by read-only protection",
            ));
        }
        if !opts.confirm_unsafe {
            if let Some(finding) = detect_unsafe_query_for_engine(sql, DbEngine::Mysql) {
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

        let mut conn = self.open_conn_with_timeout(read_only, opts.timeout_secs)?;
        let cid: u64 = conn.connection_id().into();
        if let Ok(mut guard) = self.active_conn_ids.lock() {
            guard.insert(query_id.to_string(), cid);
        }
        let max_rows =
            usize::try_from(opts.max_rows.unwrap_or(2000).clamp(1, 50_000)).unwrap_or(2000);

        let res = (|| -> Result<DbQueryExecResult, AppError> {
            let statements = split_sql_statements_for_engine(sql, DbEngine::Mysql);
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
            .map_err(db_error)?;
        let mut applied_rows = 0u64;
        let mut executed_sql = Vec::with_capacity(mutations.len());

        for mut_item in mutations {
            let preview_sql = build_mutation_sql_preview(mut_item, SqlDialect::Mysql)?;
            let (stmt_sql, raw_params) = build_parameterized_mutation(mut_item, SqlDialect::Mysql)?;
            let mut mysql_params = Vec::with_capacity(raw_params.len());
            for (_, cell) in &raw_params {
                mysql_params.push(cell_to_mysql_value(cell)?);
            }
            tx.exec_drop(&stmt_sql, Params::Positional(mysql_params))
                .map_err(db_error)?;
            applied_rows += tx.affected_rows();
            executed_sql.push(preview_sql);
        }
        tx.commit().map_err(db_error)?;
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn closed_local_port() -> u16 {
        TcpListener::bind("127.0.0.1:0")
            .and_then(|listener| listener.local_addr().map(|addr| addr.port()))
            .unwrap_or(1)
    }

    fn test_mysql_config(
        host: &str,
        port: u16,
        database: &str,
        username: &str,
    ) -> DbConnectionConfig {
        DbConnectionConfig {
            id: "test-mysql".to_string(),
            name: "test-mysql".to_string(),
            engine: DbEngine::Mysql,
            env_tag: crate::contracts::DbEnvTag::Dev,
            host: Some(host.to_string()),
            port: Some(port),
            database: Some(database.to_string()),
            username: Some(username.to_string()),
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
            redis_db: None,
            extra_params: HashMap::new(),
        }
    }

    #[test]
    fn mysql_connect_error_preserves_os_source_cause() {
        let port = closed_local_port();
        let cfg = test_mysql_config("127.0.0.1", port, "", "root");
        let res = MysqlDriver::test_connection(&cfg, None, None, None);
        assert!(!res.ok);
        assert!(res.message.contains("MySQL connect failed:"));
    }

    #[test]
    #[ignore = "Requires live MySQL endpoint via AITER_LIVE_MYSQL_* env vars"]
    fn live_mysql_readonly_smoke() -> Result<(), String> {
        let host =
            std::env::var("AITER_LIVE_MYSQL_HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
        let port = std::env::var("AITER_LIVE_MYSQL_PORT")
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(3306);
        let db = std::env::var("AITER_LIVE_MYSQL_DB").unwrap_or_default();
        let user = std::env::var("AITER_LIVE_MYSQL_USER").unwrap_or_else(|_| "root".to_string());
        let pass = std::env::var("AITER_LIVE_MYSQL_PASS").ok();
        let cfg = test_mysql_config(&host, port, &db, &user);

        let test_res = MysqlDriver::test_connection(&cfg, pass.clone(), None, None);
        if !test_res.ok {
            return Err(format!("test_connection failed: {}", test_res.message));
        }

        let (drv, _) = MysqlDriver::connect_and_probe(&cfg, pass, None, None)
            .map_err(|e| format!("connect_and_probe failed: {}", e.message))?;
        let _tree = drv
            .inspect_schema(None)
            .map_err(|e| format!("inspect_schema failed: {}", e.message))?;
        let query_res = drv
            .execute_query(
                "smoke-mysql",
                "SELECT 1 AS ok",
                &ExecOptions::default(),
                true,
            )
            .map_err(|e| format!("execute_query failed: {}", e.message))?;
        assert_eq!(query_res.result_sets.len(), 1);
        Ok(())
    }
}
