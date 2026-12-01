use std::collections::HashMap;
use std::fmt::Write as _;
use std::fs;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use chrono::Utc;
use native_tls::{Certificate, TlsConnector};
use postgres::types::{ToSql, Type};
use postgres::{CancelToken, Client, Config, NoTls, SimpleQueryMessage, SimpleQueryRow};
use postgres_native_tls::MakeTlsConnector;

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
    build_empty_result_set, build_mutation_sql_preview, build_parameterized_filter_where,
    build_parameterized_mutation, build_table_order_clause, enrich_columns_with_table_meta,
    format_std_error_chain, infer_text_cell_type, null_cell, qualify_table, quote_ident,
    validate_identifier, SqlDialect,
};
use crate::services::db::DbDriver;

fn format_pg_error(err: &postgres::Error) -> String {
    if let Some(db) = err.as_db_error() {
        let mut msg = format!("{}: {}", db.severity(), db.message());
        if let Some(detail) = db.detail().filter(|s| !s.trim().is_empty()) {
            let _ = write!(msg, " ({detail})");
        }
        if let Some(hint) = db.hint().filter(|s| !s.trim().is_empty()) {
            let _ = write!(msg, " [hint: {hint}]");
        }
        return msg;
    }
    format_std_error_chain(err)
}

pub struct PostgresDriver {
    connection_id: String,
    host: String,
    port: u16,
    database: String,
    username: String,
    password: String,
    ssl_mode: DbSslMode,
    ca_cert_path: Option<String>,
    ro_client: Mutex<Option<Client>>,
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
            ca_cert_path: config
                .ca_cert_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            ro_client: Mutex::new(None),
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
        if let Ok(mut guard) = drv.ro_client.lock() {
            *guard = Some(client);
        }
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

    fn build_tls_connector(
        ssl_mode: DbSslMode,
        ca_cert_path: Option<&str>,
    ) -> Result<TlsConnector, AppError> {
        let mut builder = TlsConnector::builder();
        builder.danger_accept_invalid_certs(false);
        if matches!(ssl_mode, DbSslMode::VerifyCa) {
            builder.danger_accept_invalid_hostnames(true);
        } else {
            builder.danger_accept_invalid_hostnames(false);
        }
        if let Some(ca_path) = ca_cert_path.map(str::trim).filter(|s| !s.is_empty()) {
            let pem = fs::read(ca_path).map_err(|e| {
                AppError::new(
                    ErrorCode::DbError,
                    format!("Failed to read CA certificate {ca_path}: {e}"),
                )
            })?;
            let cert = Certificate::from_pem(&pem).map_err(|e| {
                AppError::new(
                    ErrorCode::DbError,
                    format!("Invalid PEM CA certificate {ca_path}: {e}"),
                )
            })?;
            builder.add_root_certificate(cert);
        }
        builder
            .build()
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))
    }

    fn open_client(&self, read_only: bool) -> Result<Client, AppError> {
        let cfg = self.build_pg_config();
        let mut client = match self.ssl_mode {
            DbSslMode::Disable => cfg.connect(NoTls),
            DbSslMode::Require | DbSslMode::VerifyCa | DbSslMode::VerifyFull => {
                let connector =
                    Self::build_tls_connector(self.ssl_mode, self.ca_cert_path.as_deref())?;
                cfg.connect(MakeTlsConnector::new(connector))
            }
            DbSslMode::Prefer => {
                let tls_res =
                    Self::build_tls_connector(self.ssl_mode, self.ca_cert_path.as_deref())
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
                format!("PostgreSQL connect failed: {}", format_pg_error(&e)),
            )
        })?;

        if read_only {
            client
                .batch_execute("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY;")
                .map_err(|e| AppError::new(ErrorCode::DbError, format_pg_error(&e)))?;
        }
        Ok(client)
    }

    fn with_ro_client<T, F>(&self, f: F) -> Result<T, AppError>
    where
        F: FnOnce(&mut Client) -> Result<T, AppError>,
    {
        let cached = self.ro_client.lock().ok().and_then(|mut g| g.take());
        let mut client = match cached {
            Some(mut c) => {
                if !c.is_closed() && c.simple_query("SELECT 1").is_ok() {
                    c
                } else {
                    self.open_client(true)?
                }
            }
            None => self.open_client(true)?,
        };
        let res = f(&mut client);
        if res.is_ok() && !client.is_closed() {
            if let Ok(mut g) = self.ro_client.lock() {
                *g = Some(client);
            }
        }
        res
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
        "SELECT c.column_name,
                COALESCE(pg_catalog.format_type(att.atttypid, att.atttypmod), c.data_type) AS full_type,
                c.is_nullable,
                c.column_default,
                pg_catalog.col_description(cls.oid, c.ordinal_position) AS col_comment
         FROM information_schema.columns c
         LEFT JOIN pg_catalog.pg_namespace n
           ON n.nspname = c.table_schema
         LEFT JOIN pg_catalog.pg_class cls
           ON cls.relnamespace = n.oid AND cls.relname = c.table_name
         LEFT JOIN pg_catalog.pg_attribute att
           ON att.attrelid = cls.oid
          AND att.attname = c.column_name
          AND att.attnum > 0
          AND NOT att.attisdropped
         WHERE c.table_schema = $1 AND c.table_name = $2
         ORDER BY c.ordinal_position",
        &[&schema, &table],
    ) {
        for r in rows {
            let name: String = r.try_get(0).unwrap_or_default();
            let data_type: String = r.try_get(1).unwrap_or_default();
            let nullable_str: String = r.try_get(2).unwrap_or_else(|_| "YES".to_string());
            let default_value: Option<String> = r.try_get(3).ok().flatten();
            let comment: Option<String> = r
                .try_get::<_, Option<String>>(4)
                .ok()
                .flatten()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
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
                comment,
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
    fn replace_table_rows(
        &self,
        schema: Option<&str>,
        table: &str,
        write_rows: &mut super::ImportRows<'_>,
    ) -> Result<u64, AppError> {
        let db_error = |e: postgres::Error| AppError::new(ErrorCode::DbError, format_pg_error(&e));
        let mut client = self.open_client(false)?;
        let mut tx = client.transaction().map_err(db_error)?;
        let target = qualify_table(schema, table, SqlDialect::Postgres);
        // Serialize replacements even when the table was empty at the start of the transaction.
        tx.batch_execute(&format!("SET LOCAL standard_conforming_strings = on; LOCK TABLE {target} IN SHARE ROW EXCLUSIVE MODE; DELETE FROM {target}")).map_err(db_error)?;
        let rows = write_rows(&mut |batch| tx.batch_execute(&batch.join("\n")).map_err(db_error))?;
        tx.commit().map_err(db_error)?;
        Ok(rows)
    }

    fn capabilities(&self) -> DriverCapabilities {
        super::sidecar::capabilities_for_engine(DbEngine::Postgres)
    }

    #[allow(clippy::too_many_lines)]
    fn inspect_schema(&self, target: Option<&str>) -> Result<DbSchemaTree, AppError> {
        self.with_ro_client(|client| {
            let filter_sc = target.filter(|s| !s.is_empty());
            let rows = client
                .query(
                    "SELECT table_schema, table_name, table_type
                     FROM information_schema.tables
                     WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
                       AND ($1::text IS NULL OR table_schema = $1)
                     ORDER BY table_schema, table_name",
                    &[&filter_sc],
                )
                .map_err(|e| AppError::new(ErrorCode::DbError, format_pg_error(&e)))?;

            let mut pks_by_tbl: HashMap<(String, String), std::collections::HashSet<String>> =
                HashMap::new();
            if let Ok(pk_rows) = client.query(
                "SELECT tc.table_schema, tc.table_name, kcu.column_name
                 FROM information_schema.table_constraints tc
                 JOIN information_schema.key_column_usage kcu
                   ON tc.constraint_name = kcu.constraint_name
                  AND tc.table_schema = kcu.table_schema
                 WHERE tc.constraint_type = 'PRIMARY KEY'
                   AND tc.table_schema NOT IN ('pg_catalog', 'information_schema')
                   AND ($1::text IS NULL OR tc.table_schema = $1)",
                &[&filter_sc],
            ) {
                for r in pk_rows {
                    let sc: String = r.try_get(0).unwrap_or_default();
                    let tbl: String = r.try_get(1).unwrap_or_default();
                    let col: String = r.try_get(2).unwrap_or_default();
                    pks_by_tbl.entry((sc, tbl)).or_default().insert(col);
                }
            }

            let mut cols_by_tbl: HashMap<(String, String), Vec<DbColumnMeta>> = HashMap::new();
            if let Ok(col_rows) = client.query(
                "SELECT c.table_schema, c.table_name, c.column_name,
                        COALESCE(pg_catalog.format_type(att.atttypid, att.atttypmod), c.data_type) AS full_type,
                        c.is_nullable, c.column_default,
                        pg_catalog.col_description(cls.oid, c.ordinal_position) AS col_comment
                 FROM information_schema.columns c
                 LEFT JOIN pg_catalog.pg_namespace n ON n.nspname = c.table_schema
                 LEFT JOIN pg_catalog.pg_class cls ON cls.relnamespace = n.oid AND cls.relname = c.table_name
                 LEFT JOIN pg_catalog.pg_attribute att
                   ON att.attrelid = cls.oid AND att.attname = c.column_name AND att.attnum > 0 AND NOT att.attisdropped
                 WHERE c.table_schema NOT IN ('pg_catalog', 'information_schema')
                   AND ($1::text IS NULL OR c.table_schema = $1)
                 ORDER BY c.table_schema, c.table_name, c.ordinal_position",
                &[&filter_sc],
            ) {
                for r in col_rows {
                    let sc: String = r.try_get(0).unwrap_or_default();
                    let tbl: String = r.try_get(1).unwrap_or_default();
                    let name: String = r.try_get(2).unwrap_or_default();
                    let data_type: String = r.try_get(3).unwrap_or_default();
                    let nullable_str: String = r.try_get(4).unwrap_or_else(|_| "YES".to_string());
                    let default_value: Option<String> = r.try_get(5).ok().flatten();
                    let comment: Option<String> = r
                        .try_get::<_, Option<String>>(6)
                        .ok()
                        .flatten()
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty());
                    let is_auto = default_value.as_deref().is_some_and(|d| d.contains("nextval("));
                    let key = (sc, tbl);
                    let is_pk = pks_by_tbl.get(&key).is_some_and(|s| s.contains(&name));
                    cols_by_tbl.entry(key).or_default().push(DbColumnMeta {
                        is_primary_key: is_pk,
                        name,
                        data_type,
                        nullable: nullable_str == "YES",
                        is_auto_increment: is_auto,
                        default_value,
                        comment,
                    });
                }
            }

            let mut fks_by_tbl: HashMap<(String, String), Vec<DbForeignKeyMeta>> = HashMap::new();
            if let Ok(fk_rows) = client.query(
                "SELECT tc.table_schema, tc.table_name, tc.constraint_name, kcu.column_name,
                        ccu.table_schema AS ref_schema, ccu.table_name AS ref_table, ccu.column_name AS ref_column
                 FROM information_schema.table_constraints tc
                 JOIN information_schema.key_column_usage kcu
                   ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
                 JOIN information_schema.constraint_column_usage ccu
                   ON ccu.constraint_name = tc.constraint_name AND ccu.constraint_schema = tc.table_schema
                 WHERE tc.constraint_type = 'FOREIGN KEY'
                   AND tc.table_schema NOT IN ('pg_catalog', 'information_schema')
                   AND ($1::text IS NULL OR tc.table_schema = $1)",
                &[&filter_sc],
            ) {
                for r in fk_rows {
                    let sc: String = r.try_get(0).unwrap_or_default();
                    let tbl: String = r.try_get(1).unwrap_or_default();
                    fks_by_tbl.entry((sc, tbl)).or_default().push(DbForeignKeyMeta {
                        name: r.try_get(2).unwrap_or_default(),
                        column_name: r.try_get(3).unwrap_or_default(),
                        ref_schema: r.try_get(4).ok(),
                        ref_table: r.try_get(5).unwrap_or_default(),
                        ref_column: r.try_get(6).unwrap_or_default(),
                        on_update: None,
                        on_delete: None,
                    });
                }
            }

            let mut idx_by_tbl: HashMap<(String, String), Vec<DbIndexMeta>> = HashMap::new();
            if let Ok(idx_rows) = client.query(
                "SELECT schemaname, tablename, indexname, indexdef
                 FROM pg_indexes
                 WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
                   AND ($1::text IS NULL OR schemaname = $1)
                 ORDER BY schemaname, tablename, indexname",
                &[&filter_sc],
            ) {
                for r in idx_rows {
                    let sc: String = r.try_get(0).unwrap_or_default();
                    let tbl: String = r.try_get(1).unwrap_or_default();
                    let idx_name: String = r.try_get(2).unwrap_or_default();
                    let def: String = r.try_get(3).unwrap_or_default();
                    idx_by_tbl.entry((sc, tbl)).or_default().push(DbIndexMeta {
                        primary: idx_name.ends_with("_pkey"),
                        unique: def.to_ascii_uppercase().contains("CREATE UNIQUE INDEX"),
                        index_type: "BTREE".to_string(),
                        name: idx_name,
                        columns: Vec::new(),
                    });
                }
            }

            let mut trig_by_tbl: HashMap<(String, String), Vec<DbTriggerMeta>> = HashMap::new();
            if let Ok(trig_rows) = client.query(
                "SELECT event_object_schema, event_object_table, trigger_name, action_timing, event_manipulation, action_statement
                 FROM information_schema.triggers
                 WHERE event_object_schema NOT IN ('pg_catalog', 'information_schema')
                   AND ($1::text IS NULL OR event_object_schema = $1)",
                &[&filter_sc],
            ) {
                for r in trig_rows {
                    let sc: String = r.try_get(0).unwrap_or_default();
                    let tbl: String = r.try_get(1).unwrap_or_default();
                    trig_by_tbl.entry((sc, tbl.clone())).or_default().push(DbTriggerMeta {
                        name: r.try_get(2).unwrap_or_default(),
                        timing: r.try_get(3).unwrap_or_default(),
                        event: r.try_get(4).unwrap_or_default(),
                        table_name: tbl,
                        definition: r.try_get(5).ok(),
                    });
                }
            }

            let mut schema_map: HashMap<String, DbSchemaNode> = HashMap::new();
            for row in rows {
                let schema_name: String = row.try_get(0).unwrap_or_else(|_| "public".to_string());
                let table_name: String = row.try_get(1).unwrap_or_default();
                let raw_type: String = row.try_get(2).unwrap_or_default();
                let kind = if raw_type.contains("VIEW") { "view" } else { "table" };
                let key = (schema_name.clone(), table_name.clone());
                let meta = DbTableMeta {
                    schema: schema_name.clone(),
                    name: table_name,
                    kind: kind.to_string(),
                    columns: cols_by_tbl.remove(&key).unwrap_or_default(),
                    foreign_keys: fks_by_tbl.remove(&key).unwrap_or_default(),
                    indexes: idx_by_tbl.remove(&key).unwrap_or_default(),
                    triggers: trig_by_tbl.remove(&key).unwrap_or_default(),
                    ddl: None,
                    estimated_rows: None,
                };
                let node = schema_map.entry(schema_name.clone()).or_insert_with(|| DbSchemaNode {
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
                   AND ($1::text IS NULL OR routine_schema = $1)
                 ORDER BY routine_schema, routine_name",
                &[&filter_sc],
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
        })
    }

    fn inspect_table(
        &self,
        schema: Option<&str>,
        table: &str,
    ) -> Result<Option<DbTableMeta>, AppError> {
        let sc = schema.filter(|s| !s.is_empty()).unwrap_or("public");
        self.with_ro_client(|client| {
            let meta = fetch_pg_table_meta(client, sc, table, "table");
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
        let schema = req.schema.as_deref().unwrap_or("public");
        self.with_ro_client(|client| {
            let meta = fetch_pg_table_meta(client, schema, &req.table, "table");
            let target = qualify_table(Some(schema), &req.table, SqlDialect::Postgres);

            let (where_opt, filter_params) =
                build_parameterized_filter_where(&req.filters, SqlDialect::Postgres)?;
            let where_sql = where_opt.map_or_else(String::new, |w| format!(" WHERE {w}"));
            let param_refs: Vec<&(dyn ToSql + Sync)> = filter_params
                .iter()
                .map(|p| &p.value as &(dyn ToSql + Sync))
                .collect();
            let order_sql = build_table_order_clause(req.sort.as_ref(), SqlDialect::Postgres)?;

            let count_sql = format!("SELECT COUNT(*) FROM {target}{where_sql}");
            let total_rows: Option<u64> = client
                .query_one(&count_sql, &param_refs)
                .ok()
                .and_then(|r| r.try_get::<_, i64>(0).ok())
                .and_then(|n| u64::try_from(n).ok());

            let page_size = req.page_size.clamp(1, 1000);
            let offset = req.page.saturating_mul(page_size);

            let elapsed_ms = u64::try_from(start.elapsed().as_millis()).unwrap_or(0);
            if meta.columns.is_empty() && param_refs.is_empty() {
                return query_table_page_fallback(
                    client, &meta, schema, &req.table, &target, &where_sql, &order_sql, page_size,
                    offset, total_rows, elapsed_ms,
                );
            }

            query_table_page_parameterized(
                client,
                &meta,
                schema,
                &req.table,
                &target,
                &where_sql,
                &order_sql,
                page_size,
                offset,
                total_rows,
                elapsed_ms,
                &param_refs,
            )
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
        if read_only && is_write_sql_for_engine(sql, DbEngine::Postgres) {
            return Err(AppError::new(
                ErrorCode::DbReadOnlyBlocked,
                "Write statement blocked by read-only protection",
            ));
        }
        if !opts.confirm_unsafe {
            if let Some(finding) = detect_unsafe_query_for_engine(sql, DbEngine::Postgres) {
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
            let statements = split_sql_statements_for_engine(sql, DbEngine::Postgres);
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
            let single_stmt = (statements.len() == 1 && !opts.explain)
                .then(|| statements[0].trim())
                .filter(|s| {
                    let upper = s.trim_start().to_ascii_uppercase();
                    (upper.starts_with("SELECT")
                        || upper.starts_with("WITH")
                        || upper.starts_with("VALUES"))
                        && !is_write_sql_for_engine(s, DbEngine::Postgres)
                });
            let msgs = fetch_pg_query_messages(&mut client, single_stmt, &target_sql, max_rows)?;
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
            .map_err(|e| AppError::new(ErrorCode::DbError, format_pg_error(&e)))?;
        let mut applied_rows = 0u64;
        let mut executed_sql = Vec::with_capacity(mutations.len());

        for mut_item in mutations {
            let preview_sql = build_mutation_sql_preview(mut_item, SqlDialect::Postgres)?;
            let (stmt_sql, raw_params) =
                build_parameterized_mutation(mut_item, SqlDialect::Postgres)?;
            let prepared = tx
                .prepare(&stmt_sql)
                .map_err(|e| AppError::new(ErrorCode::DbError, format_pg_error(&e)))?;
            let param_types = prepared.params();
            let mut bound: Vec<Box<dyn ToSql + Sync>> = Vec::with_capacity(raw_params.len());
            let mut cast_targets: HashMap<usize, String> = HashMap::new();

            for (idx, (_, cell)) in raw_params.iter().enumerate() {
                let target_ty = param_types.get(idx).unwrap_or(&Type::TEXT);
                let (val_box, cast_sql) = cell_to_pg_param(cell, target_ty)?;
                bound.push(val_box);
                if let Some(c) = cast_sql {
                    cast_targets.insert(idx + 1, c);
                }
            }

            let exec_sql = rewrite_pg_param_casts(&stmt_sql, &cast_targets);
            let refs: Vec<&(dyn ToSql + Sync)> = bound.iter().map(AsRef::as_ref).collect();
            let affected = tx
                .execute(exec_sql.as_str(), &refs)
                .map_err(|e| AppError::new(ErrorCode::DbError, format_pg_error(&e)))?;
            applied_rows += affected;
            executed_sql.push(preview_sql);
        }
        tx.commit()
            .map_err(|e| AppError::new(ErrorCode::DbError, format_pg_error(&e)))?;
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
                    if let Ok(c) =
                        Self::build_tls_connector(self.ssl_mode, self.ca_cert_path.as_deref())
                    {
                        let _ = tok.cancel_query(MakeTlsConnector::new(c));
                    }
                }
            }
        }
        Ok(())
    }
}

fn cell_to_pg_param(
    cell: &DbCellValue,
    target_ty: &Type,
) -> Result<(Box<dyn ToSql + Sync>, Option<String>), AppError> {
    let text = cell.text.as_deref().unwrap_or("");
    let trimmed = text.trim();
    match *target_ty {
        Type::INT2 => {
            let n = trimmed.parse::<i16>().map_err(|e| {
                AppError::new(ErrorCode::InvalidInput, format!("Invalid INT2: {e}"))
            })?;
            Ok((Box::new(n), None))
        }
        Type::INT4 => {
            let n = trimmed.parse::<i32>().map_err(|e| {
                AppError::new(ErrorCode::InvalidInput, format!("Invalid INT4: {e}"))
            })?;
            Ok((Box::new(n), None))
        }
        Type::INT8 => {
            let n = trimmed.parse::<i64>().map_err(|e| {
                AppError::new(ErrorCode::InvalidInput, format!("Invalid INT8: {e}"))
            })?;
            Ok((Box::new(n), None))
        }
        Type::FLOAT4 => {
            let f = trimmed
                .parse::<f32>()
                .ok()
                .filter(|v| v.is_finite())
                .ok_or_else(|| AppError::new(ErrorCode::InvalidInput, "Invalid finite FLOAT4"))?;
            Ok((Box::new(f), None))
        }
        Type::FLOAT8 => {
            let f = trimmed
                .parse::<f64>()
                .ok()
                .filter(|v| v.is_finite())
                .ok_or_else(|| AppError::new(ErrorCode::InvalidInput, "Invalid finite FLOAT8"))?;
            Ok((Box::new(f), None))
        }
        Type::BOOL => {
            let low = trimmed.to_ascii_lowercase();
            let b = matches!(low.as_str(), "true" | "1" | "t");
            Ok((Box::new(b), None))
        }
        Type::TEXT | Type::VARCHAR | Type::BPCHAR | Type::NAME => {
            Ok((Box::new(text.to_string()), None))
        }
        _ => {
            let schema = target_ty.schema();
            let cast_name = if schema.is_empty() || schema == "pg_catalog" {
                target_ty.name().to_string()
            } else {
                format!(
                    "{}.{}",
                    quote_ident(schema, SqlDialect::Postgres),
                    quote_ident(target_ty.name(), SqlDialect::Postgres)
                )
            };
            Ok((Box::new(text.to_string()), Some(cast_name)))
        }
    }
}

fn rewrite_pg_param_casts(sql: &str, casts: &HashMap<usize, String>) -> String {
    if casts.is_empty() {
        return sql.to_string();
    }
    let bytes = sql.as_bytes();
    let mut out = String::with_capacity(sql.len() + casts.len() * 16);
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'$' {
            let start = i + 1;
            let mut end = start;
            while end < bytes.len() && bytes[end].is_ascii_digit() {
                end += 1;
            }
            if end > start {
                if let Ok(idx) = sql[start..end].parse::<usize>() {
                    if let Some(ty) = casts.get(&idx) {
                        let _ = write!(out, "CAST(${idx}::text AS {ty})");
                        i = end;
                        continue;
                    }
                }
            }
        }
        if let Some(ch) = sql[i..].chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn query_table_page_fallback(
    client: &mut Client,
    meta: &DbTableMeta,
    schema: &str,
    table: &str,
    target: &str,
    where_sql: &str,
    order_sql: &str,
    page_size: u32,
    offset: u32,
    total_rows: Option<u64>,
    elapsed_ms: u64,
) -> Result<QueryResultSet, AppError> {
    let data_sql =
        format!("SELECT * FROM {target}{where_sql}{order_sql} LIMIT {page_size} OFFSET {offset};");
    let msgs = client
        .simple_query(&data_sql)
        .map_err(|e| AppError::new(ErrorCode::DbError, format_pg_error(&e)))?;
    let mut sets = collect_simple_query_sets(
        msgs,
        usize::MAX,
        elapsed_ms,
        Some(meta),
        Some(schema),
        Some(table),
    );
    let mut out = sets.pop().unwrap_or_else(|| {
        build_empty_result_set(elapsed_ms, total_rows, Some(schema), Some(table))
    });
    out.total_rows = total_rows;
    Ok(out)
}

#[allow(clippy::too_many_arguments)]
fn query_table_page_parameterized(
    client: &mut Client,
    meta: &DbTableMeta,
    schema: &str,
    table: &str,
    target: &str,
    where_sql: &str,
    order_sql: &str,
    page_size: u32,
    offset: u32,
    total_rows: Option<u64>,
    elapsed_ms: u64,
    param_refs: &[&(dyn ToSql + Sync)],
) -> Result<QueryResultSet, AppError> {
    let select_cols = meta
        .columns
        .iter()
        .map(|c| {
            format!(
                "CAST({} AS TEXT)",
                quote_ident(&c.name, SqlDialect::Postgres)
            )
        })
        .collect::<Vec<_>>()
        .join(", ");
    let data_sql = if select_cols.is_empty() {
        format!("SELECT 1 FROM {target}{where_sql}{order_sql} LIMIT {page_size} OFFSET {offset}")
    } else {
        format!(
            "SELECT {select_cols} FROM {target}{where_sql}{order_sql} LIMIT {page_size} OFFSET {offset}"
        )
    };
    let pg_rows = client
        .query(&data_sql, param_refs)
        .map_err(|e| AppError::new(ErrorCode::DbError, format_pg_error(&e)))?;
    let col_defs: Vec<(String, String)> = meta
        .columns
        .iter()
        .map(|c| (c.name.clone(), c.data_type.clone()))
        .collect();
    let rows: Vec<Vec<DbCellValue>> = if select_cols.is_empty() {
        Vec::new()
    } else {
        pg_rows
            .iter()
            .map(|r| {
                meta.columns
                    .iter()
                    .enumerate()
                    .map(|(i, cm)| {
                        let raw: Option<String> = r.try_get(i).ok().flatten();
                        simple_val_to_cell(raw.as_deref(), &cm.name, &cm.data_type)
                    })
                    .collect()
            })
            .collect()
    };
    Ok(QueryResultSet {
        columns: enrich_columns_with_table_meta(&col_defs, Some(meta)),
        rows,
        affected_rows: 0,
        total_rows,
        truncated: false,
        elapsed_ms,
        source_table: Some(table.to_string()),
        source_schema: Some(schema.to_string()),
    })
}

fn fetch_pg_query_messages(
    client: &mut Client,
    single_stmt: Option<&str>,
    target_sql: &str,
    max_rows: usize,
) -> Result<Vec<SimpleQueryMessage>, AppError> {
    if let Some(stmt) = single_stmt {
        if client.batch_execute("BEGIN;").is_ok()
            && client
                .batch_execute(&format!("DECLARE _aiter_cur NO SCROLL CURSOR FOR {stmt};"))
                .is_ok()
        {
            let res = client.simple_query(&format!(
                "FETCH {} FROM _aiter_cur;",
                max_rows.saturating_add(1)
            ));
            let _ = client.batch_execute("CLOSE _aiter_cur; COMMIT;");
            return res.map_err(|e| AppError::new(ErrorCode::DbError, format_pg_error(&e)));
        }
        let _ = client.batch_execute("ROLLBACK;");
    }
    client
        .simple_query(target_sql)
        .map_err(|e| AppError::new(ErrorCode::DbError, format_pg_error(&e)))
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

    fn test_pg_config(host: &str, port: u16, database: &str, username: &str) -> DbConnectionConfig {
        DbConnectionConfig {
            id: "test-pg".to_string(),
            name: "test-pg".to_string(),
            engine: DbEngine::Postgres,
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
    fn postgres_connect_error_preserves_os_source_cause() {
        let port = closed_local_port();
        let cfg = test_pg_config("127.0.0.1", port, "postgres", "postgres");
        let res = PostgresDriver::test_connection(&cfg, None, None, None);
        assert!(!res.ok);
        assert!(res.message.contains("PostgreSQL connect failed:"));
        assert_ne!(
            res.message,
            "PostgreSQL connect failed: error connecting to server"
        );
    }

    #[test]
    #[ignore = "Requires live PostgreSQL endpoint via AITER_LIVE_PG_* env vars"]
    fn live_postgres_readonly_smoke() -> Result<(), String> {
        let host = std::env::var("AITER_LIVE_PG_HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
        let port = std::env::var("AITER_LIVE_PG_PORT")
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(5432);
        let db = std::env::var("AITER_LIVE_PG_DB").unwrap_or_else(|_| "postgres".to_string());
        let user = std::env::var("AITER_LIVE_PG_USER").unwrap_or_else(|_| "postgres".to_string());
        let pass = std::env::var("AITER_LIVE_PG_PASS").ok();
        let cfg = test_pg_config(&host, port, &db, &user);

        let test_res = PostgresDriver::test_connection(&cfg, pass.clone(), None, None);
        if !test_res.ok {
            return Err(format!("test_connection failed: {}", test_res.message));
        }

        let (drv, version) = PostgresDriver::connect_and_probe(&cfg, pass, None, None)
            .map_err(|e| format!("connect_and_probe failed: {}", e.message))?;
        assert_ne!(version, "");

        let tree = drv
            .inspect_schema(None)
            .map_err(|e| format!("inspect_schema failed: {}", e.message))?;
        let query_res = drv
            .execute_query("smoke-pg", "SELECT 1 AS ok", &ExecOptions::default(), true)
            .map_err(|e| format!("execute_query failed: {}", e.message))?;
        assert_eq!(query_res.result_sets.len(), 1);
        assert_eq!(
            query_res.result_sets[0].rows[0][0].text.as_deref(),
            Some("1")
        );

        if let Some(first_table) = tree.schemas.iter().flat_map(|s| s.tables.iter()).next() {
            let page = drv
                .query_table_page(&TablePageRequest {
                    connection_id: cfg.id.clone(),
                    schema: Some(first_table.schema.clone()),
                    table: first_table.name.clone(),
                    page: 0,
                    page_size: 10,
                    sort: None,
                    filters: Vec::new(),
                })
                .map_err(|e| format!("query_table_page failed: {}", e.message))?;
            assert!(!page.columns.is_empty());
        }
        Ok(())
    }
}
