use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use chrono::Utc;
use rusqlite::{
    types::{Value, ValueRef},
    Connection, InterruptHandle, OpenFlags,
};

use crate::contracts::{
    CellMutation, DbCellType, DbCellValue, DbColumnMeta, DbConnectionConfig,
    DbConnectionTestResult, DbEngine, DbForeignKeyMeta, DbIndexMeta, DbMutationKind,
    DbQueryExecResult, DbSchemaNode, DbSchemaTree, DbTableMeta, DbTriggerMeta, DriverCapabilities,
    ExecOptions, MutationReceipt, QueryResultSet, TablePageRequest,
};
use crate::error::{AppError, ErrorCode};
use crate::services::db::guard::{
    detect_unsafe_query_for_engine, is_write_sql_for_engine, split_sql_statements_for_engine,
};
use crate::services::db::sql_utils::{
    build_filter_where_literals, build_mutation_sql_preview, enrich_columns_with_table_meta,
    infer_text_cell_type, null_cell, qualify_table, quote_ident, validate_identifier, SqlDialect,
};
use crate::services::db::DbDriver;

pub struct SqliteDriver {
    connection_id: String,
    db_path: PathBuf,
    interrupts: Arc<Mutex<HashMap<String, InterruptHandle>>>,
}

impl SqliteDriver {
    pub fn connect(
        config: &DbConnectionConfig,
        read_only: bool,
    ) -> Result<(Self, String), AppError> {
        let raw_path = config
            .file_path
            .as_deref()
            .or(config.database.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::new(
                    ErrorCode::InvalidInput,
                    "SQLite connection requires a database file path",
                )
            })?;
        let db_path = PathBuf::from(raw_path);
        let conn = open_sqlite_conn(&db_path, read_only)?;
        let version: String = conn
            .query_row("SELECT sqlite_version()", [], |r| r.get(0))
            .unwrap_or_else(|_| "3.x".to_string());
        Ok((
            Self {
                connection_id: config.id.clone(),
                db_path,
                interrupts: Arc::new(Mutex::new(HashMap::new())),
            },
            format!("SQLite {version}"),
        ))
    }

    pub fn test_connection(config: &DbConnectionConfig) -> DbConnectionTestResult {
        let start = Instant::now();
        let ro = config.read_only || config.env_tag == crate::contracts::DbEnvTag::Prod;
        match Self::connect(config, ro) {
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

    fn open(&self, read_only: bool) -> Result<Connection, AppError> {
        open_sqlite_conn(&self.db_path, read_only)
    }
}

fn open_sqlite_conn(path: &PathBuf, read_only: bool) -> Result<Connection, AppError> {
    let flags = if read_only {
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX
    } else {
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
    };
    let conn = Connection::open_with_flags(path, flags)
        .map_err(|err| AppError::new(ErrorCode::DbError, format!("SQLite open failed: {err}")))?;
    let _ = conn.busy_timeout(Duration::from_secs(5));
    if read_only {
        conn.execute_batch("PRAGMA query_only = ON;")
            .map_err(|err| AppError::new(ErrorCode::DbError, err.to_string()))?;
    } else {
        let _ = conn.execute_batch("PRAGMA foreign_keys = ON;");
    }
    Ok(conn)
}

fn sqlite_val_to_cell(
    val: ValueRef<'_>,
    col_name: Option<&str>,
    decl: Option<&str>,
) -> DbCellValue {
    match val {
        ValueRef::Null => null_cell(),
        ValueRef::Integer(n) => {
            let txt = n.to_string();
            let ct = if col_name.is_some_and(|c| {
                let l = c.to_ascii_lowercase();
                l.ends_with("_at") || l.contains("timestamp")
            }) {
                DbCellType::Timestamp
            } else {
                DbCellType::Int
            };
            DbCellValue {
                cell_type: ct,
                text: Some(txt),
                is_null: false,
            }
        }
        ValueRef::Real(f) => DbCellValue {
            cell_type: DbCellType::Float,
            text: Some(f.to_string()),
            is_null: false,
        },
        ValueRef::Text(bytes) => {
            let s = String::from_utf8_lossy(bytes).to_string();
            DbCellValue {
                cell_type: infer_text_cell_type(&s, col_name, decl),
                text: Some(s),
                is_null: false,
            }
        }
        ValueRef::Blob(bytes) => {
            let hex = bytes.iter().take(64).fold(String::new(), |mut acc, b| {
                use std::fmt::Write as _;
                let _ = write!(acc, "{b:02x}");
                acc
            });
            let suffix = if bytes.len() > 64 { "..." } else { "" };
            DbCellValue {
                cell_type: DbCellType::Bytes,
                text: Some(format!("0x{hex}{suffix} ({} B)", bytes.len())),
                is_null: false,
            }
        }
    }
}

fn cell_to_sqlite_value(cell: &DbCellValue) -> Value {
    if cell.is_null {
        return Value::Null;
    }
    let text = cell.text.clone().unwrap_or_default();
    match cell.cell_type {
        DbCellType::Null => Value::Null,
        DbCellType::Int => text
            .trim()
            .parse::<i64>()
            .map_or(Value::Text(text), Value::Integer),
        DbCellType::Float => text
            .trim()
            .parse::<f64>()
            .map_or(Value::Text(text), Value::Real),
        DbCellType::Bool => {
            let lower = text.trim().to_ascii_lowercase();
            Value::Integer(i64::from(lower == "true" || lower == "1"))
        }
        _ => Value::Text(text),
    }
}

#[allow(clippy::too_many_lines)]
fn read_table_meta(
    conn: &Connection,
    name: &str,
    kind: &str,
    ddl: Option<String>,
) -> Result<DbTableMeta, AppError> {
    let qname = quote_ident(name, SqlDialect::Sqlite);
    let mut columns = Vec::new();
    {
        let mut stmt = conn
            .prepare(&format!("PRAGMA table_info({qname})"))
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
        let mut rows = stmt
            .query([])
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
        while let Some(r) = rows
            .next()
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?
        {
            let col_name: String = r.get(1).unwrap_or_default();
            let data_type: String = r.get(2).unwrap_or_else(|_| "TEXT".to_string());
            let notnull: i64 = r.get(3).unwrap_or(0);
            let default_value: Option<String> = r.get(4).ok();
            let pk: i64 = r.get(5).unwrap_or(0);
            let is_auto = pk > 0
                && ddl
                    .as_deref()
                    .is_some_and(|d| d.to_ascii_uppercase().contains("AUTOINCREMENT"));
            columns.push(DbColumnMeta {
                name: col_name,
                data_type,
                nullable: notnull == 0 && pk == 0,
                is_primary_key: pk > 0,
                is_auto_increment: is_auto,
                default_value,
                comment: None,
            });
        }
    }

    let mut foreign_keys = Vec::new();
    if kind == "table" {
        if let Ok(mut stmt) = conn.prepare(&format!("PRAGMA foreign_key_list({qname})")) {
            if let Ok(mut rows) = stmt.query([]) {
                while let Ok(Some(r)) = rows.next() {
                    let id: i64 = r.get(0).unwrap_or(0);
                    let ref_table: String = r.get(2).unwrap_or_default();
                    let col_name: String = r.get(3).unwrap_or_default();
                    let ref_col: String = r.get(4).unwrap_or_default();
                    let on_update: Option<String> = r.get(5).ok();
                    let on_delete: Option<String> = r.get(6).ok();
                    foreign_keys.push(DbForeignKeyMeta {
                        name: format!("fk_{name}_{id}"),
                        column_name: col_name,
                        ref_schema: Some("main".to_string()),
                        ref_table,
                        ref_column: ref_col,
                        on_update,
                        on_delete,
                    });
                }
            }
        }
    }

    let mut indexes = Vec::new();
    if kind == "table" {
        if let Ok(mut stmt) = conn.prepare(&format!("PRAGMA index_list({qname})")) {
            if let Ok(mut rows) = stmt.query([]) {
                while let Ok(Some(r)) = rows.next() {
                    let idx_name: String = r.get(1).unwrap_or_default();
                    let unique: i64 = r.get(2).unwrap_or(0);
                    let origin: String = r.get(3).unwrap_or_default();
                    let mut idx_cols = Vec::new();
                    if let Ok(mut info_stmt) = conn.prepare(&format!(
                        "PRAGMA index_info({})",
                        quote_ident(&idx_name, SqlDialect::Sqlite)
                    )) {
                        if let Ok(mut info_rows) = info_stmt.query([]) {
                            while let Ok(Some(ir)) = info_rows.next() {
                                if let Ok(cname) = ir.get::<_, String>(2) {
                                    idx_cols.push(cname);
                                }
                            }
                        }
                    }
                    indexes.push(DbIndexMeta {
                        name: idx_name,
                        columns: idx_cols,
                        unique: unique != 0,
                        index_type: "BTREE".to_string(),
                        primary: origin == "pk",
                    });
                }
            }
        }
    }

    let mut triggers = Vec::new();
    if kind == "table" {
        if let Ok(mut stmt) = conn.prepare(
            "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?1 ORDER BY name",
        ) {
            if let Ok(mut rows) = stmt.query([name]) {
                while let Ok(Some(r)) = rows.next() {
                    let tname: String = r.get(0).unwrap_or_default();
                    let tsql: Option<String> = r.get(1).ok();
                    triggers.push(DbTriggerMeta {
                        name: tname,
                        timing: String::new(),
                        event: String::new(),
                        table_name: name.to_string(),
                        definition: tsql,
                    });
                }
            }
        }
    }

    Ok(DbTableMeta {
        schema: "main".to_string(),
        name: name.to_string(),
        kind: kind.to_string(),
        columns,
        foreign_keys,
        indexes,
        triggers,
        ddl,
        estimated_rows: None,
    })
}

fn execute_single_sqlite_stmt(
    conn: &Connection,
    sql: &str,
    max_rows: usize,
) -> Result<QueryResultSet, AppError> {
    let start = Instant::now();
    let mut stmt = conn
        .prepare(sql)
        .map_err(|err| AppError::new(ErrorCode::DbError, err.to_string()))?;
    let col_count = stmt.column_count();
    if col_count == 0 {
        let affected = stmt
            .execute([])
            .map_err(|err| AppError::new(ErrorCode::DbError, err.to_string()))?;
        return Ok(QueryResultSet {
            columns: Vec::new(),
            rows: Vec::new(),
            affected_rows: u64::try_from(affected).unwrap_or(0),
            total_rows: None,
            truncated: false,
            elapsed_ms: u64::try_from(start.elapsed().as_millis()).unwrap_or(0),
            source_table: None,
            source_schema: None,
        });
    }

    let col_defs: Vec<(String, String)> = (0..col_count)
        .map(|i| {
            let name = stmt
                .column_name(i)
                .map_or_else(|_| format!("col_{i}"), ToString::to_string);
            (name, "TEXT".to_string())
        })
        .collect();

    let mut rows_out = Vec::new();
    let mut truncated = false;
    let mut raw_rows = stmt
        .query([])
        .map_err(|err| AppError::new(ErrorCode::DbError, err.to_string()))?;
    while let Some(row) = raw_rows
        .next()
        .map_err(|err| AppError::new(ErrorCode::DbError, err.to_string()))?
    {
        if rows_out.len() >= max_rows {
            truncated = true;
            break;
        }
        let mut cells = Vec::with_capacity(col_count);
        for (i, (cname, decl)) in col_defs.iter().enumerate() {
            let vref = row
                .get_ref(i)
                .map_err(|err| AppError::new(ErrorCode::DbError, err.to_string()))?;
            cells.push(sqlite_val_to_cell(vref, Some(cname), Some(decl)));
        }
        rows_out.push(cells);
    }

    Ok(QueryResultSet {
        columns: enrich_columns_with_table_meta(&col_defs, None),
        rows: rows_out,
        affected_rows: 0,
        total_rows: None,
        truncated,
        elapsed_ms: u64::try_from(start.elapsed().as_millis()).unwrap_or(0),
        source_table: None,
        source_schema: None,
    })
}

impl DbDriver for SqliteDriver {
    fn replace_table_rows(
        &self,
        schema: Option<&str>,
        table: &str,
        write_rows: &mut super::ImportRows<'_>,
    ) -> Result<u64, AppError> {
        let db_error = |e: rusqlite::Error| AppError::new(ErrorCode::DbError, e.to_string());
        let mut conn = self.open(false)?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let target = qualify_table(schema, table, SqlDialect::Sqlite);
        tx.execute(&format!("DELETE FROM {target}"), [])
            .map_err(db_error)?;
        let rows = write_rows(&mut |batch| {
            for insert in batch {
                tx.execute(insert, []).map_err(db_error)?;
            }
            Ok(())
        })?;
        tx.commit().map_err(db_error)?;
        Ok(rows)
    }

    fn capabilities(&self) -> DriverCapabilities {
        super::sidecar::capabilities_for_engine(DbEngine::Sqlite)
    }

    fn inspect_schema(&self, _target: Option<&str>) -> Result<DbSchemaTree, AppError> {
        let conn = self.open(true)?;
        let mut master = conn
            .prepare(
                "SELECT type, name, sql FROM sqlite_master
                 WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'
                 ORDER BY type, name",
            )
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
        let mut rows = master
            .query([])
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;

        let mut tables = Vec::new();
        let mut views = Vec::new();
        while let Some(row) = rows
            .next()
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?
        {
            let kind: String = row.get(0).unwrap_or_default();
            let name: String = row.get(1).unwrap_or_default();
            let ddl: Option<String> = row.get(2).ok();
            let meta = read_table_meta(&conn, &name, &kind, ddl)?;
            if kind == "view" {
                views.push(meta);
            } else {
                tables.push(meta);
            }
        }

        let db_name = self
            .db_path
            .file_name()
            .and_then(|s| s.to_str())
            .map(ToString::to_string);

        Ok(DbSchemaTree {
            connection_id: self.connection_id.clone(),
            engine: DbEngine::Sqlite,
            database_name: db_name,
            schemas: vec![DbSchemaNode {
                schema_name: "main".to_string(),
                tables,
                views,
                routines: Vec::new(),
            }],
            fetched_at_epoch: Utc::now().timestamp(),
        })
    }

    fn query_table_page(&self, req: &TablePageRequest) -> Result<QueryResultSet, AppError> {
        validate_identifier(&req.table, "table")?;
        let start = Instant::now();
        let conn = self.open(true)?;
        let table_meta = read_table_meta(&conn, &req.table, "table", None)?;
        let target = qualify_table(req.schema.as_deref(), &req.table, SqlDialect::Sqlite);

        let where_sql = build_filter_where_literals(&req.filters, SqlDialect::Sqlite)?
            .map_or_else(String::new, |w| format!(" WHERE {w}"));
        let order_sql = if let Some(sort) = &req.sort {
            validate_identifier(&sort.column, "sort column")?;
            let dir = if sort.descending { "DESC" } else { "ASC" };
            format!(
                " ORDER BY {} {dir}",
                quote_ident(&sort.column, SqlDialect::Sqlite)
            )
        } else {
            String::new()
        };

        let count_sql = format!("SELECT COUNT(*) FROM {target}{where_sql}");
        let total_rows: Option<u64> = conn
            .query_row(&count_sql, [], |r| r.get::<_, i64>(0))
            .ok()
            .and_then(|n| u64::try_from(n).ok());

        let page_size = req.page_size.clamp(1, 1000);
        let offset = req.page.saturating_mul(page_size);
        let data_sql = format!(
            "SELECT * FROM {target}{where_sql}{order_sql} LIMIT {page_size} OFFSET {offset}"
        );
        let mut res = execute_single_sqlite_stmt(&conn, &data_sql, usize::MAX)?;
        let col_defs: Vec<(String, String)> = res
            .columns
            .iter()
            .map(|c| (c.name.clone(), c.data_type.clone()))
            .collect();
        res.columns = enrich_columns_with_table_meta(&col_defs, Some(&table_meta));
        res.total_rows = total_rows;
        res.elapsed_ms = u64::try_from(start.elapsed().as_millis()).unwrap_or(0);
        res.source_table = Some(req.table.clone());
        res.source_schema = Some("main".to_string());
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
        if read_only && is_write_sql_for_engine(sql, DbEngine::Sqlite) {
            return Err(AppError::new(
                ErrorCode::DbReadOnlyBlocked,
                "Write statement blocked by read-only protection",
            ));
        }
        if !opts.confirm_unsafe {
            if let Some(finding) = detect_unsafe_query_for_engine(sql, DbEngine::Sqlite) {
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

        let conn = self.open(read_only)?;
        let handle = conn.get_interrupt_handle();
        let watchdog_handle = conn.get_interrupt_handle();
        if let Ok(mut guard) = self.interrupts.lock() {
            guard.insert(query_id.to_string(), handle);
        }
        let done = Arc::new(AtomicBool::new(false));
        let timed_out = Arc::new(AtomicBool::new(false));
        if let Some(secs) = opts.timeout_secs {
            let deadline = Instant::now() + Duration::from_secs(u64::from(secs.clamp(1, 300)));
            let done_cl = Arc::clone(&done);
            let timed_out_cl = Arc::clone(&timed_out);
            std::thread::spawn(move || {
                while !done_cl.load(Ordering::Acquire) {
                    if Instant::now() >= deadline {
                        timed_out_cl.store(true, Ordering::Release);
                        watchdog_handle.interrupt();
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(25));
                }
            });
        }

        let max_rows =
            usize::try_from(opts.max_rows.unwrap_or(2000).clamp(1, 50_000)).unwrap_or(2000);

        let result = (|| -> Result<DbQueryExecResult, AppError> {
            let statements = split_sql_statements_for_engine(sql, DbEngine::Sqlite);
            if statements.is_empty() {
                return Err(AppError::new(
                    ErrorCode::InvalidInput,
                    "No SQL statement to execute",
                ));
            }

            let mut explain_plan_json: Option<String> = None;
            let mut result_sets = Vec::new();
            for raw_stmt in &statements {
                let target_sql =
                    if opts.explain && !raw_stmt.to_ascii_uppercase().starts_with("EXPLAIN") {
                        format!("EXPLAIN QUERY PLAN {raw_stmt}")
                    } else {
                        raw_stmt.clone()
                    };
                let rs = execute_single_sqlite_stmt(&conn, &target_sql, max_rows)?;
                if opts.explain && explain_plan_json.is_none() {
                    let plan_nodes: Vec<serde_json::Value> = rs
                        .rows
                        .iter()
                        .map(|r| {
                            serde_json::json!({
                                "id": r.first().and_then(|c| c.text.clone()).unwrap_or_default(),
                                "parent": r.get(1).and_then(|c| c.text.clone()).unwrap_or_default(),
                                "detail": r.last().and_then(|c| c.text.clone()).unwrap_or_default(),
                            })
                        })
                        .collect();
                    explain_plan_json = serde_json::to_string_pretty(&plan_nodes).ok();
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

        done.store(true, Ordering::Release);
        if let Ok(mut guard) = self.interrupts.lock() {
            guard.remove(query_id);
        }
        if timed_out.load(Ordering::Acquire) && result.is_err() {
            return Err(AppError::new(ErrorCode::Timeout, "SQLite query timed out"));
        }
        result
    }

    #[allow(clippy::too_many_lines)]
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
        let mut conn = self.open(false)?;
        let tx = conn
            .transaction()
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
        let mut applied_rows = 0u64;
        let mut executed_sql = Vec::with_capacity(mutations.len());

        for mut_item in mutations {
            let preview_sql = build_mutation_sql_preview(mut_item, SqlDialect::Sqlite)?;
            let target = qualify_table(
                mut_item.schema.as_deref(),
                &mut_item.table,
                SqlDialect::Sqlite,
            );
            let mut params_vec: Vec<Value> = Vec::new();
            let stmt_sql = match mut_item.kind {
                DbMutationKind::Insert => {
                    let mut cols: Vec<(&String, &DbCellValue)> = mut_item.values.iter().collect();
                    cols.sort_by(|a, b| a.0.cmp(b.0));
                    if cols.is_empty() {
                        format!("INSERT INTO {target} DEFAULT VALUES")
                    } else {
                        let col_sql = cols
                            .iter()
                            .map(|(k, _)| quote_ident(k, SqlDialect::Sqlite))
                            .collect::<Vec<_>>()
                            .join(", ");
                        let ph = vec!["?"; cols.len()].join(", ");
                        for (_, v) in cols {
                            params_vec.push(cell_to_sqlite_value(v));
                        }
                        format!("INSERT INTO {target} ({col_sql}) VALUES ({ph})")
                    }
                }
                DbMutationKind::Update => {
                    let mut vals: Vec<(&String, &DbCellValue)> = mut_item.values.iter().collect();
                    vals.sort_by(|a, b| a.0.cmp(b.0));
                    if vals.is_empty() {
                        return Err(AppError::new(
                            ErrorCode::InvalidInput,
                            "Empty update payload",
                        ));
                    }
                    let set_sql = vals
                        .iter()
                        .map(|(k, v)| {
                            params_vec.push(cell_to_sqlite_value(v));
                            format!("{} = ?", quote_ident(k, SqlDialect::Sqlite))
                        })
                        .collect::<Vec<_>>()
                        .join(", ");
                    let mut pks: Vec<(&String, &DbCellValue)> =
                        mut_item.primary_keys.iter().collect();
                    pks.sort_by(|a, b| a.0.cmp(b.0));
                    if pks.is_empty() {
                        return Err(AppError::new(
                            ErrorCode::InvalidInput,
                            "Missing primary key",
                        ));
                    }
                    let where_sql = pks
                        .iter()
                        .map(|(k, v)| {
                            let qk = quote_ident(k, SqlDialect::Sqlite);
                            if v.is_null {
                                format!("{qk} IS NULL")
                            } else {
                                params_vec.push(cell_to_sqlite_value(v));
                                format!("{qk} = ?")
                            }
                        })
                        .collect::<Vec<_>>()
                        .join(" AND ");
                    format!("UPDATE {target} SET {set_sql} WHERE {where_sql}")
                }
                DbMutationKind::Delete => {
                    let mut pks: Vec<(&String, &DbCellValue)> =
                        mut_item.primary_keys.iter().collect();
                    pks.sort_by(|a, b| a.0.cmp(b.0));
                    if pks.is_empty() {
                        return Err(AppError::new(
                            ErrorCode::InvalidInput,
                            "Missing primary key",
                        ));
                    }
                    let where_sql = pks
                        .iter()
                        .map(|(k, v)| {
                            let qk = quote_ident(k, SqlDialect::Sqlite);
                            if v.is_null {
                                format!("{qk} IS NULL")
                            } else {
                                params_vec.push(cell_to_sqlite_value(v));
                                format!("{qk} = ?")
                            }
                        })
                        .collect::<Vec<_>>()
                        .join(" AND ");
                    format!("DELETE FROM {target} WHERE {where_sql}")
                }
            };

            let refs: Vec<&dyn rusqlite::ToSql> = params_vec
                .iter()
                .map(|v| v as &dyn rusqlite::ToSql)
                .collect();
            let affected = tx
                .execute(&stmt_sql, refs.as_slice())
                .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
            applied_rows += u64::try_from(affected).unwrap_or(0);
            executed_sql.push(preview_sql);
        }

        tx.commit()
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
        Ok(MutationReceipt {
            applied_rows,
            executed_sql,
        })
    }

    fn cancel_running(&self, query_id: &str) -> Result<(), AppError> {
        if let Ok(guard) = self.interrupts.lock() {
            if let Some(handle) = guard.get(query_id) {
                handle.interrupt();
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use uuid::Uuid;

    use super::*;
    use crate::contracts::{
        DbEnvTag, DbFilterCondition, DbFilterOp, DbQueryRiskKind, DbSortSpec, DbSslMode,
    };

    fn make_temp_sqlite() -> Result<(PathBuf, DbConnectionConfig), AppError> {
        let path = std::env::temp_dir().join(format!("aiter-sqlite-{}.db", Uuid::new_v4()));
        let conn = Connection::open(&path)
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
        conn.execute_batch(
            "CREATE TABLE teams (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
             CREATE TABLE users (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               name TEXT NOT NULL,
               email TEXT,
               team_id INTEGER REFERENCES teams(id)
             );
             CREATE INDEX idx_users_email ON users(email);
             INSERT INTO teams (id, name) VALUES (1, 'Core'), (2, 'Platform');
             INSERT INTO users (name, email, team_id) VALUES
               ('Alice', 'alice@example.com', 1),
               ('Bob', '', 2),
               ('Charlie', NULL, 1);",
        )
        .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;

        let cfg = DbConnectionConfig {
            id: "sqlite-test".to_string(),
            name: "Local Test DB".to_string(),
            engine: DbEngine::Sqlite,
            env_tag: DbEnvTag::Dev,
            host: None,
            port: None,
            database: None,
            username: None,
            file_path: Some(path.to_string_lossy().to_string()),
            ssl_mode: DbSslMode::Disable,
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
        Ok((path, cfg))
    }

    #[test]
    fn introspects_schema_queries_pages_and_applies_mutations() -> Result<(), AppError> {
        let (path, cfg) = make_temp_sqlite()?;
        let (driver, ver) = SqliteDriver::connect(&cfg, false)?;
        assert!(ver.starts_with("SQLite"));

        let tree = driver.inspect_schema(None)?;
        let tables = &tree.schemas[0].tables;
        assert!(tables
            .iter()
            .any(|t| t.name == "users" && t.foreign_keys.len() == 1));

        let page = driver.query_table_page(&TablePageRequest {
            connection_id: cfg.id.clone(),
            schema: None,
            table: "users".to_string(),
            page: 0,
            page_size: 10,
            filters: vec![DbFilterCondition {
                column: "email".to_string(),
                op: DbFilterOp::IsNotNull,
                value: String::new(),
            }],
            sort: Some(DbSortSpec {
                column: "name".to_string(),
                descending: true,
            }),
        })?;
        assert_eq!(page.total_rows, Some(2));
        assert_eq!(page.rows[0][1].text.as_deref(), Some("Bob"));
        assert_eq!(page.columns[3].fk_target_table.as_deref(), Some("teams"));

        // Prod read-only guard blocks write queries & mutations
        let ro_err = driver.execute_query(
            "q-ro",
            "DELETE FROM users WHERE id = 1;",
            &ExecOptions::default(),
            true,
        );
        assert!(matches!(ro_err, Err(e) if e.code == ErrorCode::DbReadOnlyBlocked));

        // Unsafe delete without WHERE triggers confirmation prompt
        let unsafe_res = driver.execute_query(
            "q-unsafe",
            "DELETE FROM users;",
            &ExecOptions::default(),
            false,
        )?;
        assert!(unsafe_res.requires_unsafe_confirm);
        assert_eq!(
            unsafe_res.risk_kind,
            Some(DbQueryRiskKind::UnsafeDeleteWithoutWhere)
        );

        // Apply staged update mutation
        let mut pks = HashMap::new();
        pks.insert(
            "id".to_string(),
            DbCellValue {
                cell_type: DbCellType::Int,
                text: Some("1".to_string()),
                is_null: false,
            },
        );
        let mut vals = HashMap::new();
        vals.insert(
            "name".to_string(),
            DbCellValue {
                cell_type: DbCellType::Text,
                text: Some("Alice Updated".to_string()),
                is_null: false,
            },
        );
        let receipt = driver.apply_mutations(
            &[CellMutation {
                kind: DbMutationKind::Update,
                schema: None,
                table: "users".to_string(),
                primary_keys: pks,
                values: vals,
            }],
            false,
        )?;
        assert_eq!(receipt.applied_rows, 1);

        let _ = fs::remove_file(&path);
        Ok(())
    }
}
