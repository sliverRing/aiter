use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use crate::contracts::{
    DbCellType, DbCellValue, DbConnectionConfig, DbDdlPreviewResult, DbDiffChangeKind, DbEngine,
    DbExportFormat, DbExportRequest, DbExportResult, DbImportFormat, DbImportRequest,
    DbImportResult, DbSchemaDiffItem, DbSchemaDiffResult, DbSchemaTree, DbTableDesignSpec,
    DbTableMeta, DbTransferEngineMode, DbTransferProgressEvent, ExecOptions, TablePageRequest,
};
use crate::error::{AppError, ErrorCode};
use crate::services::db::sql_utils::{format_sql_literal, qualify_table, quote_ident, SqlDialect};
use crate::services::db::DbDriver;
use crate::services::env_probe::find_executable_in_path;

#[allow(clippy::too_many_lines)]
pub fn preview_table_ddl(
    spec: &DbTableDesignSpec,
    engine: DbEngine,
) -> Result<DbDdlPreviewResult, AppError> {
    if spec.table_name.trim().is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Table name cannot be empty",
        ));
    }
    if spec.columns.is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "At least one column is required",
        ));
    }

    let dialect = SqlDialect::from_engine(engine);
    let q_table = qualify_table(spec.schema.as_deref(), &spec.table_name, dialect);
    let mut statements = Vec::new();
    let mut warnings = Vec::new();

    if spec.is_new_table {
        let mut defs = Vec::new();
        let pk_cols: Vec<String> = spec
            .columns
            .iter()
            .filter(|c| c.primary_key)
            .map(|c| quote_ident(&c.name, dialect))
            .collect();
        let single_pk = pk_cols.len() == 1;

        for col in &spec.columns {
            let mut parts = vec![quote_ident(&col.name, dialect)];
            let mut dtype = col.data_type.trim().to_string();
            if let Some(lp) = col
                .length_precision
                .as_deref()
                .filter(|s| !s.trim().is_empty())
            {
                if !dtype.contains('(') {
                    dtype = format!("{dtype}({})", lp.trim());
                }
            }
            if col.auto_increment && dialect == SqlDialect::Postgres {
                dtype = "BIGSERIAL".to_string();
            }
            parts.push(dtype);
            if !col.nullable {
                parts.push("NOT NULL".to_string());
            }
            if let Some(def) = col
                .default_value
                .as_deref()
                .filter(|s| !s.trim().is_empty())
            {
                parts.push(format!("DEFAULT {}", def.trim()));
            }
            if col.primary_key && single_pk {
                parts.push("PRIMARY KEY".to_string());
                if col.auto_increment && dialect == SqlDialect::Sqlite {
                    parts.push("AUTOINCREMENT".to_string());
                } else if col.auto_increment && dialect == SqlDialect::Mysql {
                    parts.push("AUTO_INCREMENT".to_string());
                }
            }
            defs.push(format!("  {}", parts.join(" ")));
        }

        if pk_cols.len() > 1 {
            defs.push(format!("  PRIMARY KEY ({})", pk_cols.join(", ")));
        }

        for fk in &spec.foreign_keys {
            let cname = quote_ident(&fk.name, dialect);
            let col = quote_ident(&fk.column_name, dialect);
            let rtbl = quote_ident(&fk.ref_table, dialect);
            let rcol = quote_ident(&fk.ref_column, dialect);
            let mut line =
                format!("  CONSTRAINT {cname} FOREIGN KEY ({col}) REFERENCES {rtbl} ({rcol})");
            if let Some(od) = fk.on_delete.as_deref().filter(|s| !s.is_empty()) {
                let _ = write!(line, " ON DELETE {od}");
            }
            if let Some(ou) = fk.on_update.as_deref().filter(|s| !s.is_empty()) {
                let _ = write!(line, " ON UPDATE {ou}");
            }
            defs.push(line);
        }

        statements.push(format!(
            "CREATE TABLE {q_table} (\n{}\n);",
            defs.join(",\n")
        ));
    } else {
        let orig = spec
            .original_table_name
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(&spec.table_name);
        if orig != spec.table_name {
            let q_orig = qualify_table(spec.schema.as_deref(), orig, dialect);
            statements.push(format!(
                "ALTER TABLE {q_orig} RENAME TO {};",
                quote_ident(&spec.table_name, dialect)
            ));
        }
        for col in &spec.columns {
            let mut col_def = col.data_type.trim().to_string();
            if let Some(lp) = col
                .length_precision
                .as_deref()
                .filter(|s| !s.trim().is_empty())
            {
                if !col_def.contains('(') {
                    col_def = format!("{col_def}({})", lp.trim());
                }
            }
            if !col.nullable {
                col_def.push_str(" NOT NULL");
            }
            if let Some(def) = col
                .default_value
                .as_deref()
                .filter(|s| !s.trim().is_empty())
            {
                let _ = write!(col_def, " DEFAULT {}", def.trim());
            }
            statements.push(format!(
                "ALTER TABLE {q_table} ADD COLUMN {} {col_def};",
                quote_ident(&col.name, dialect)
            ));
        }
        warnings.push("ALTER mode generates ADD COLUMN statements; review before running against existing columns.".to_string());
    }

    for idx in &spec.indexes {
        if idx.columns.is_empty() {
            continue;
        }
        let uniq = if idx.unique { "UNIQUE " } else { "" };
        let idx_name = quote_ident(&idx.name, dialect);
        let cols = idx
            .columns
            .iter()
            .map(|c| quote_ident(c, dialect))
            .collect::<Vec<_>>()
            .join(", ");
        statements.push(format!(
            "CREATE {uniq}INDEX {idx_name} ON {q_table} ({cols});"
        ));
    }

    Ok(DbDdlPreviewResult {
        sql: statements.join("\n\n"),
        statements,
        warnings,
    })
}

#[allow(clippy::too_many_lines)]
pub fn compute_schema_diff(
    source_label: String,
    source_tree: &DbSchemaTree,
    source_schema: Option<&str>,
    target_label: String,
    target_tree: &DbSchemaTree,
    target_schema: Option<&str>,
    target_engine: DbEngine,
) -> DbSchemaDiffResult {
    let dialect = SqlDialect::from_engine(target_engine);
    let src_tables = collect_tables_map(source_tree, source_schema);
    let tgt_tables = collect_tables_map(target_tree, target_schema);

    let mut all_names: HashSet<String> = src_tables.keys().cloned().collect();
    all_names.extend(tgt_tables.keys().cloned());
    let mut sorted_names: Vec<String> = all_names.into_iter().collect();
    sorted_names.sort();

    let mut items = Vec::new();
    let mut migration_chunks = Vec::new();

    for name in sorted_names {
        match (src_tables.get(&name), tgt_tables.get(&name)) {
            (Some(src_tbl), None) => {
                let sql = src_tbl
                    .ddl
                    .clone()
                    .unwrap_or_else(|| synthesize_create_table_sql(src_tbl, dialect));
                items.push(DbSchemaDiffItem {
                    table_name: name.clone(),
                    kind: DbDiffChangeKind::Added,
                    summary: format!("Missing table `{name}` in target"),
                    detail: format!("{} columns", src_tbl.columns.len()),
                    migration_sql: sql.clone(),
                });
                migration_chunks.push(sql);
            }
            (None, Some(tgt_tbl)) => {
                let sql = format!("-- DROP TABLE {};", quote_ident(&tgt_tbl.name, dialect));
                items.push(DbSchemaDiffItem {
                    table_name: name.clone(),
                    kind: DbDiffChangeKind::Removed,
                    summary: format!("Extra table `{name}` only in target"),
                    detail: format!("{} columns", tgt_tbl.columns.len()),
                    migration_sql: sql.clone(),
                });
                migration_chunks.push(sql);
            }
            (Some(src_tbl), Some(tgt_tbl)) => {
                let mut diff_lines = Vec::new();
                let mut sql_lines = Vec::new();
                let tgt_cols: HashMap<&str, &crate::contracts::DbColumnMeta> = tgt_tbl
                    .columns
                    .iter()
                    .map(|c| (c.name.as_str(), c))
                    .collect();
                let src_cols: HashMap<&str, &crate::contracts::DbColumnMeta> = src_tbl
                    .columns
                    .iter()
                    .map(|c| (c.name.as_str(), c))
                    .collect();
                let q_tbl = quote_ident(&src_tbl.name, dialect);

                for sc in &src_tbl.columns {
                    match tgt_cols.get(sc.name.as_str()) {
                        None => {
                            diff_lines.push(format!("+ column `{}` ({})", sc.name, sc.data_type));
                            let nn = if sc.nullable { "" } else { " NOT NULL" };
                            let def = sc
                                .default_value
                                .as_deref()
                                .map_or_else(String::new, |d| format!(" DEFAULT {d}"));
                            sql_lines.push(format!(
                                "ALTER TABLE {q_tbl} ADD COLUMN {} {}{nn}{def};",
                                quote_ident(&sc.name, dialect),
                                sc.data_type
                            ));
                        }
                        Some(tc) => {
                            if !sc.data_type.eq_ignore_ascii_case(&tc.data_type)
                                || sc.nullable != tc.nullable
                            {
                                diff_lines.push(format!(
                                    "~ column `{}`: {} (null={}) vs {} (null={})",
                                    sc.name, sc.data_type, sc.nullable, tc.data_type, tc.nullable
                                ));
                                sql_lines.push(format!(
                                    "-- Review column `{}` type change: {} -> {}",
                                    sc.name, tc.data_type, sc.data_type
                                ));
                            }
                        }
                    }
                }
                for tc in &tgt_tbl.columns {
                    if !src_cols.contains_key(tc.name.as_str()) {
                        diff_lines.push(format!("- column `{}` ({})", tc.name, tc.data_type));
                        sql_lines.push(format!(
                            "-- ALTER TABLE {q_tbl} DROP COLUMN {};",
                            quote_ident(&tc.name, dialect)
                        ));
                    }
                }
                if !diff_lines.is_empty() {
                    let mig = sql_lines.join("\n");
                    items.push(DbSchemaDiffItem {
                        table_name: name.clone(),
                        kind: DbDiffChangeKind::Modified,
                        summary: format!("{} schema difference(s)", diff_lines.len()),
                        detail: diff_lines.join("; "),
                        migration_sql: mig.clone(),
                    });
                    migration_chunks.push(mig);
                }
            }
            (None, None) => {}
        }
    }

    DbSchemaDiffResult {
        source_label,
        target_label,
        items,
        migration_sql: migration_chunks.join("\n\n"),
    }
}

fn collect_tables_map<'a>(
    tree: &'a DbSchemaTree,
    schema_filter: Option<&str>,
) -> HashMap<String, &'a DbTableMeta> {
    let mut map = HashMap::new();
    for sc in &tree.schemas {
        if let Some(f) = schema_filter.filter(|s| !s.is_empty()) {
            if sc.schema_name != f {
                continue;
            }
        }
        for tbl in &sc.tables {
            map.insert(tbl.name.clone(), tbl);
        }
    }
    map
}

fn synthesize_create_table_sql(tbl: &DbTableMeta, dialect: SqlDialect) -> String {
    let cols = tbl
        .columns
        .iter()
        .map(|c| {
            let nn = if c.nullable { "" } else { " NOT NULL" };
            let pk = if c.is_primary_key { " PRIMARY KEY" } else { "" };
            format!(
                "  {} {}{nn}{pk}",
                quote_ident(&c.name, dialect),
                c.data_type
            )
        })
        .collect::<Vec<_>>()
        .join(",\n");
    format!(
        "CREATE TABLE {} (\n{cols}\n);",
        quote_ident(&tbl.name, dialect)
    )
}

#[allow(clippy::too_many_arguments)]
#[allow(clippy::too_many_lines)]
pub fn export_data<F>(
    driver: &dyn DbDriver,
    conn: &DbConnectionConfig,
    password: Option<&str>,
    effective_host: Option<&str>,
    effective_port: Option<u16>,
    path_env: Option<&str>,
    req: &DbExportRequest,
    cancel_flag: &Arc<AtomicBool>,
    mut on_progress: F,
) -> Result<DbExportResult, AppError>
where
    F: FnMut(DbTransferProgressEvent),
{
    if let Some(parent) = Path::new(&req.output_path).parent() {
        fs::create_dir_all(parent).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    }

    // Native CLI fast path for full-table SQL dump when available
    if req.format == DbExportFormat::Sql && req.sql.is_none() {
        if let Some((cli_name, ok_result)) = try_native_cli_export(
            conn,
            password,
            effective_host,
            effective_port,
            path_env,
            req,
        )? {
            on_progress(DbTransferProgressEvent {
                transfer_id: req.transfer_id.clone(),
                direction: "export".to_string(),
                processed_rows: ok_result.rows_exported,
                total_rows: None,
                done: true,
                message: Some(format!("Exported via {cli_name}")),
            });
            return Ok(ok_result);
        }
    }

    let dialect = SqlDialect::from_engine(conn.engine);
    let mut file = File::create(&req.output_path)
        .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    let mut total_rows = 0u64;

    if let Some(custom_sql) = req.sql.as_deref().filter(|s| !s.trim().is_empty()) {
        let exec = driver.execute_query(
            &format!("exp-{}", req.transfer_id),
            custom_sql,
            &ExecOptions {
                confirm_unsafe: false,
                max_rows: Some(50_000),
                timeout_secs: Some(120),
                explain: false,
            },
            true,
        )?;
        if let Some(rs) = exec.result_sets.first() {
            total_rows +=
                write_result_set_to_file(&mut file, req.format, "query_result", rs, dialect, true)?;
        }
    } else {
        let schema_tree = if req.include_ddl && req.format == DbExportFormat::Sql {
            driver.inspect_schema(req.schema.as_deref()).ok()
        } else {
            None
        };
        for tbl_name in &req.tables {
            if cancel_flag.load(Ordering::Acquire) {
                return Err(AppError::new(ErrorCode::DbError, "Export cancelled"));
            }
            if req.format == DbExportFormat::Sql && req.include_ddl {
                if let Some(tree) = &schema_tree {
                    if let Some(tbl_meta) = tree
                        .schemas
                        .iter()
                        .flat_map(|s| s.tables.iter())
                        .find(|t| t.name == *tbl_name)
                    {
                        let ddl = tbl_meta
                            .ddl
                            .clone()
                            .unwrap_or_else(|| synthesize_create_table_sql(tbl_meta, dialect));
                        writeln!(file, "{ddl};\n")
                            .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
                    }
                }
            }
            let mut page = 0u32;
            let mut header_needed = true;
            loop {
                if cancel_flag.load(Ordering::Acquire) {
                    return Err(AppError::new(ErrorCode::DbError, "Export cancelled"));
                }
                let rs = driver.query_table_page(&TablePageRequest {
                    connection_id: conn.id.clone(),
                    schema: req.schema.clone(),
                    table: tbl_name.clone(),
                    page,
                    page_size: 500,
                    filters: Vec::new(),
                    sort: None,
                })?;
                let batch_len = u64::try_from(rs.rows.len()).unwrap_or(0);
                if batch_len == 0 {
                    break;
                }
                total_rows += write_result_set_to_file(
                    &mut file,
                    req.format,
                    tbl_name,
                    &rs,
                    dialect,
                    header_needed,
                )?;
                header_needed = false;
                on_progress(DbTransferProgressEvent {
                    transfer_id: req.transfer_id.clone(),
                    direction: "export".to_string(),
                    processed_rows: total_rows,
                    total_rows: rs.total_rows,
                    done: false,
                    message: Some(tbl_name.clone()),
                });
                if batch_len < 500 {
                    break;
                }
                page += 1;
            }
        }
    }

    file.flush()
        .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    let bytes_written = fs::metadata(&req.output_path).map(|m| m.len()).unwrap_or(0);
    on_progress(DbTransferProgressEvent {
        transfer_id: req.transfer_id.clone(),
        direction: "export".to_string(),
        processed_rows: total_rows,
        total_rows: Some(total_rows),
        done: true,
        message: None,
    });

    Ok(DbExportResult {
        transfer_id: req.transfer_id.clone(),
        output_path: req.output_path.clone(),
        rows_exported: total_rows,
        bytes_written,
        engine_mode: DbTransferEngineMode::RustStream,
        cli_used: None,
    })
}

fn write_result_set_to_file(
    file: &mut File,
    format: DbExportFormat,
    table_name: &str,
    rs: &crate::contracts::QueryResultSet,
    dialect: SqlDialect,
    write_header: bool,
) -> Result<u64, AppError> {
    let mut written = 0u64;
    match format {
        DbExportFormat::Csv => {
            if write_header {
                let header = rs
                    .columns
                    .iter()
                    .map(|c| escape_csv_cell(&c.name))
                    .collect::<Vec<_>>()
                    .join(",");
                writeln!(file, "{header}")
                    .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
            }
            for row in &rs.rows {
                let line = row
                    .iter()
                    .map(|c| {
                        if c.is_null {
                            String::new()
                        } else {
                            escape_csv_cell(c.text.as_deref().unwrap_or(""))
                        }
                    })
                    .collect::<Vec<_>>()
                    .join(",");
                writeln!(file, "{line}")
                    .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
                written += 1;
            }
        }
        DbExportFormat::Jsonl => {
            for row in &rs.rows {
                let mut obj = serde_json::Map::new();
                for (col, cell) in rs.columns.iter().zip(row.iter()) {
                    let v = if cell.is_null {
                        serde_json::Value::Null
                    } else {
                        serde_json::Value::String(cell.text.clone().unwrap_or_default())
                    };
                    obj.insert(col.name.clone(), v);
                }
                let line = serde_json::to_string(&obj)
                    .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
                writeln!(file, "{line}")
                    .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
                written += 1;
            }
        }
        DbExportFormat::Sql => {
            let q_tbl = quote_ident(table_name, dialect);
            let cols = rs
                .columns
                .iter()
                .map(|c| quote_ident(&c.name, dialect))
                .collect::<Vec<_>>()
                .join(", ");
            for row in &rs.rows {
                let vals = row
                    .iter()
                    .map(format_sql_literal)
                    .collect::<Vec<_>>()
                    .join(", ");
                writeln!(file, "INSERT INTO {q_tbl} ({cols}) VALUES ({vals});")
                    .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
                written += 1;
            }
        }
    }
    Ok(written)
}

fn escape_csv_cell(raw: &str) -> String {
    if raw.contains(',') || raw.contains('"') || raw.contains('\n') || raw.contains('\r') {
        format!("\"{}\"", raw.replace('"', "\"\""))
    } else {
        raw.to_string()
    }
}

fn try_native_cli_export(
    conn: &DbConnectionConfig,
    password: Option<&str>,
    effective_host: Option<&str>,
    effective_port: Option<u16>,
    path_env: Option<&str>,
    req: &DbExportRequest,
) -> Result<Option<(String, DbExportResult)>, AppError> {
    let pe = path_env.unwrap_or("/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin");
    match conn.engine {
        DbEngine::Postgres => {
            let Some(bin) = find_executable_in_path("pg_dump", pe) else {
                return Ok(None);
            };
            let mut cmd = Command::new(bin);
            if let Some(h) = effective_host.or(conn.host.as_deref()) {
                cmd.args(["-h", h]);
            }
            if let Some(p) = effective_port.or(conn.port) {
                cmd.args(["-p", &p.to_string()]);
            }
            if let Some(u) = conn.username.as_deref() {
                cmd.args(["-U", u]);
            }
            for tbl in &req.tables {
                cmd.args(["-t", tbl]);
            }
            if !req.include_ddl {
                cmd.arg("--data-only");
            }
            cmd.args(["-f", &req.output_path]);
            if let Some(db) = conn.database.as_deref() {
                cmd.arg(db);
            }
            if let Some(pw) = password {
                cmd.env("PGPASSWORD", pw);
            }
            let status = cmd.stdin(Stdio::null()).status().ok();
            if status.is_some_and(|s| s.success()) {
                let bytes = fs::metadata(&req.output_path).map(|m| m.len()).unwrap_or(0);
                return Ok(Some((
                    "pg_dump".to_string(),
                    DbExportResult {
                        transfer_id: req.transfer_id.clone(),
                        output_path: req.output_path.clone(),
                        rows_exported: 0,
                        bytes_written: bytes,
                        engine_mode: DbTransferEngineMode::NativeCli,
                        cli_used: Some("pg_dump".to_string()),
                    },
                )));
            }
            Ok(None)
        }
        DbEngine::Mysql => {
            let Some(bin) = find_executable_in_path("mysqldump", pe) else {
                return Ok(None);
            };
            let mut cmd = Command::new(bin);
            if let Some(h) = effective_host.or(conn.host.as_deref()) {
                cmd.args(["-h", h]);
            }
            if let Some(p) = effective_port.or(conn.port) {
                cmd.args(["-P", &p.to_string()]);
            }
            if let Some(u) = conn.username.as_deref() {
                cmd.args(["-u", u]);
            }
            if let Some(pw) = password {
                cmd.env("MYSQL_PWD", pw);
            }
            if !req.include_ddl {
                cmd.arg("--no-create-info");
            }
            if let Some(db) = conn.database.as_deref() {
                cmd.arg(db);
            }
            for tbl in &req.tables {
                cmd.arg(tbl);
            }
            let out_file = File::create(&req.output_path)
                .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
            let status = cmd
                .stdin(Stdio::null())
                .stdout(Stdio::from(out_file))
                .status()
                .ok();
            if status.is_some_and(|s| s.success()) {
                let bytes = fs::metadata(&req.output_path).map(|m| m.len()).unwrap_or(0);
                return Ok(Some((
                    "mysqldump".to_string(),
                    DbExportResult {
                        transfer_id: req.transfer_id.clone(),
                        output_path: req.output_path.clone(),
                        rows_exported: 0,
                        bytes_written: bytes,
                        engine_mode: DbTransferEngineMode::NativeCli,
                        cli_used: Some("mysqldump".to_string()),
                    },
                )));
            }
            Ok(None)
        }
        _ => Ok(None),
    }
}

#[allow(clippy::too_many_arguments)]
#[allow(clippy::too_many_lines)]
pub fn import_data<F>(
    driver: &dyn DbDriver,
    conn: &DbConnectionConfig,
    read_only: bool,
    req: &DbImportRequest,
    cancel_flag: &Arc<AtomicBool>,
    mut on_progress: F,
) -> Result<DbImportResult, AppError>
where
    F: FnMut(DbTransferProgressEvent),
{
    if read_only {
        return Err(AppError::new(
            ErrorCode::DbReadOnlyBlocked,
            "Import blocked by read-only protection",
        ));
    }
    let path = Path::new(&req.input_path);
    if !path.is_file() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            format!("Import file not found: {}", req.input_path),
        ));
    }

    let dialect = SqlDialect::from_engine(conn.engine);
    if req.truncate_before {
        if let Some(tbl) = req.table.as_deref().filter(|s| !s.is_empty()) {
            let q = qualify_table(req.schema.as_deref(), tbl, dialect);
            driver.execute_query(
                &format!("imp-trunc-{}", req.transfer_id),
                &format!("DELETE FROM {q};"),
                &ExecOptions {
                    confirm_unsafe: true,
                    ..ExecOptions::default()
                },
                false,
            )?;
        }
    }

    let mut rows_imported = 0u64;
    match req.format {
        DbImportFormat::Sql => {
            let content = fs::read_to_string(path)
                .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
            let res = driver.execute_query(
                &format!("imp-sql-{}", req.transfer_id),
                &content,
                &ExecOptions {
                    confirm_unsafe: true,
                    max_rows: Some(10_000),
                    timeout_secs: Some(300),
                    explain: false,
                },
                false,
            )?;
            rows_imported = res.result_sets.iter().map(|rs| rs.affected_rows).sum();
        }
        DbImportFormat::Csv => {
            let tbl = req
                .table
                .as_deref()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    AppError::new(
                        ErrorCode::InvalidInput,
                        "Target table required for CSV import",
                    )
                })?;
            let file =
                File::open(path).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
            let mut lines = BufReader::new(file).lines();
            let header_line = lines
                .next()
                .transpose()
                .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?
                .ok_or_else(|| AppError::new(ErrorCode::InvalidInput, "CSV file is empty"))?;
            let src_cols = parse_csv_line(&header_line);
            let mapped_cols: Vec<String> = src_cols
                .iter()
                .map(|c| {
                    req.column_mapping
                        .get(c)
                        .cloned()
                        .unwrap_or_else(|| c.clone())
                })
                .collect();

            let mut batch_sql = Vec::new();
            let q_tbl = qualify_table(req.schema.as_deref(), tbl, dialect);
            let col_list = mapped_cols
                .iter()
                .map(|c| quote_ident(c, dialect))
                .collect::<Vec<_>>()
                .join(", ");

            for raw_line in lines {
                if cancel_flag.load(Ordering::Acquire) {
                    return Err(AppError::new(ErrorCode::DbError, "Import cancelled"));
                }
                let line =
                    raw_line.map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
                if line.trim().is_empty() {
                    continue;
                }
                let fields = parse_csv_line(&line);
                let vals = (0..mapped_cols.len())
                    .map(|i| {
                        let raw = fields.get(i).map_or("", String::as_str);
                        infer_import_literal(raw)
                    })
                    .collect::<Vec<_>>()
                    .join(", ");
                batch_sql.push(format!("INSERT INTO {q_tbl} ({col_list}) VALUES ({vals});"));
                rows_imported += 1;
                if batch_sql.len() >= 100 {
                    flush_import_batch(driver, &req.transfer_id, &mut batch_sql)?;
                    on_progress(DbTransferProgressEvent {
                        transfer_id: req.transfer_id.clone(),
                        direction: "import".to_string(),
                        processed_rows: rows_imported,
                        total_rows: None,
                        done: false,
                        message: Some(tbl.to_string()),
                    });
                }
            }
            if !batch_sql.is_empty() {
                flush_import_batch(driver, &req.transfer_id, &mut batch_sql)?;
            }
        }
        DbImportFormat::Jsonl => {
            let tbl = req
                .table
                .as_deref()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    AppError::new(
                        ErrorCode::InvalidInput,
                        "Target table required for JSONL import",
                    )
                })?;
            let file =
                File::open(path).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
            let q_tbl = qualify_table(req.schema.as_deref(), tbl, dialect);
            let mut batch_sql = Vec::new();
            for raw_line in BufReader::new(file).lines() {
                if cancel_flag.load(Ordering::Acquire) {
                    return Err(AppError::new(ErrorCode::DbError, "Import cancelled"));
                }
                let line =
                    raw_line.map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
                if line.trim().is_empty() {
                    continue;
                }
                let obj: serde_json::Map<String, serde_json::Value> =
                    serde_json::from_str(&line)
                        .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
                let mut cols = Vec::new();
                let mut vals = Vec::new();
                for (k, v) in obj {
                    let target_col = req.column_mapping.get(&k).cloned().unwrap_or(k);
                    cols.push(quote_ident(&target_col, dialect));
                    vals.push(json_value_to_sql_literal(&v));
                }
                if cols.is_empty() {
                    continue;
                }
                batch_sql.push(format!(
                    "INSERT INTO {q_tbl} ({}) VALUES ({});",
                    cols.join(", "),
                    vals.join(", ")
                ));
                rows_imported += 1;
                if batch_sql.len() >= 100 {
                    flush_import_batch(driver, &req.transfer_id, &mut batch_sql)?;
                }
            }
            if !batch_sql.is_empty() {
                flush_import_batch(driver, &req.transfer_id, &mut batch_sql)?;
            }
        }
    }

    on_progress(DbTransferProgressEvent {
        transfer_id: req.transfer_id.clone(),
        direction: "import".to_string(),
        processed_rows: rows_imported,
        total_rows: Some(rows_imported),
        done: true,
        message: None,
    });

    Ok(DbImportResult {
        transfer_id: req.transfer_id.clone(),
        rows_imported,
        engine_mode: DbTransferEngineMode::RustStream,
        cli_used: None,
    })
}

fn flush_import_batch(
    driver: &dyn DbDriver,
    transfer_id: &str,
    batch_sql: &mut Vec<String>,
) -> Result<(), AppError> {
    let sql = batch_sql.join("\n");
    batch_sql.clear();
    driver.execute_query(
        &format!("imp-{transfer_id}"),
        &sql,
        &ExecOptions {
            confirm_unsafe: true,
            ..ExecOptions::default()
        },
        false,
    )?;
    Ok(())
}

fn infer_import_literal(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("null") {
        return format_sql_literal(&DbCellValue {
            cell_type: DbCellType::Null,
            text: None,
            is_null: true,
        });
    }
    if trimmed.eq_ignore_ascii_case("true") || trimmed.eq_ignore_ascii_case("false") {
        return format_sql_literal(&DbCellValue {
            cell_type: DbCellType::Bool,
            text: Some(trimmed.to_string()),
            is_null: false,
        });
    }
    if trimmed.parse::<i64>().is_ok() {
        return format_sql_literal(&DbCellValue {
            cell_type: DbCellType::Int,
            text: Some(trimmed.to_string()),
            is_null: false,
        });
    }
    if trimmed.parse::<f64>().is_ok() {
        return format_sql_literal(&DbCellValue {
            cell_type: DbCellType::Float,
            text: Some(trimmed.to_string()),
            is_null: false,
        });
    }
    format_sql_literal(&DbCellValue {
        cell_type: DbCellType::Text,
        text: Some(raw.to_string()),
        is_null: false,
    })
}

fn json_value_to_sql_literal(v: &serde_json::Value) -> String {
    match v {
        serde_json::Value::Null => "NULL".to_string(),
        serde_json::Value::Bool(b) => if *b { "TRUE" } else { "FALSE" }.to_string(),
        serde_json::Value::Number(n) => n.to_string(),
        serde_json::Value::String(s) => format!("'{}'", s.replace('\'', "''")),
        other => format!("'{}'", other.to_string().replace('\'', "''")),
    }
}

fn parse_csv_line(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut chars = line.chars().peekable();
    let mut in_quotes = false;
    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    cur.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                cur.push(ch);
            }
        } else if ch == '"' {
            in_quotes = true;
        } else if ch == ',' {
            out.push(std::mem::take(&mut cur));
        } else {
            cur.push(ch);
        }
    }
    out.push(cur);
    out
}

#[cfg(test)]
mod tests {
    use rusqlite::Connection;
    use uuid::Uuid;

    use super::*;
    use crate::contracts::{DbDesignerColumn, DbEnvTag, DbSslMode};
    use crate::services::db::driver_sqlite::SqliteDriver;

    #[test]
    #[allow(clippy::too_many_lines)]
    fn generates_ddl_computes_diff_and_roundtrips_export_import() -> Result<(), AppError> {
        let spec = DbTableDesignSpec {
            connection_id: "c1".to_string(),
            schema: None,
            table_name: "orders".to_string(),
            is_new_table: true,
            original_table_name: None,
            columns: vec![
                DbDesignerColumn {
                    name: "id".to_string(),
                    data_type: "INTEGER".to_string(),
                    length_precision: None,
                    nullable: false,
                    primary_key: true,
                    auto_increment: true,
                    default_value: None,
                },
                DbDesignerColumn {
                    name: "total".to_string(),
                    data_type: "DECIMAL".to_string(),
                    length_precision: Some("10,2".to_string()),
                    nullable: false,
                    primary_key: false,
                    auto_increment: false,
                    default_value: Some("0".to_string()),
                },
            ],
            indexes: vec![],
            foreign_keys: vec![],
        };
        let ddl = preview_table_ddl(&spec, DbEngine::Postgres)?;
        assert!(ddl.sql.contains("BIGSERIAL"));
        assert!(ddl.sql.contains("DECIMAL(10,2)"));

        let dir = std::env::temp_dir().join(format!("aiter-dba-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        let db1 = dir.join("src.db");
        let db2 = dir.join("tgt.db");
        let conn1 =
            Connection::open(&db1).map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
        conn1
            .execute_batch(
                "CREATE TABLE items (id INTEGER PRIMARY KEY, title TEXT NOT NULL, price INTEGER);
                 INSERT INTO items VALUES (1, 'Book', 25), (2, 'Pen, Blue', 5);",
            )
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
        let conn2 =
            Connection::open(&db2).map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
        conn2
            .execute_batch("CREATE TABLE items (id INTEGER PRIMARY KEY, title TEXT NOT NULL);")
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;

        let mk_cfg = |id: &str, p: &Path| DbConnectionConfig {
            id: id.to_string(),
            name: id.to_string(),
            engine: DbEngine::Sqlite,
            env_tag: DbEnvTag::Dev,
            host: None,
            port: None,
            database: None,
            username: None,
            file_path: Some(p.to_string_lossy().to_string()),
            ssl_mode: DbSslMode::Disable,
            ssh_host_id: None,
            secret_ref_id: None,
            tls_secret_ref_id: None,
            read_only: false,
            mcp_readonly_allowed: false,
            pinned_project_roots: vec![],
            redis_db: None,
            extra_params: HashMap::new(),
        };
        let c1 = mk_cfg("src", &db1);
        let c2 = mk_cfg("tgt", &db2);
        let (d1, _) = SqliteDriver::connect(&c1, false)?;
        let (d2, _) = SqliteDriver::connect(&c2, false)?;
        let diff = compute_schema_diff(
            "src".to_string(),
            &d1.inspect_schema(None)?,
            None,
            "tgt".to_string(),
            &d2.inspect_schema(None)?,
            None,
            DbEngine::Sqlite,
        );
        assert_eq!(diff.items.len(), 1);
        assert!(diff.migration_sql.contains("ADD COLUMN \"price\""));

        let csv_path = dir.join("items.csv");
        let cancel = Arc::new(AtomicBool::new(false));
        let exp = export_data(
            &d1,
            &c1,
            None,
            None,
            None,
            None,
            &DbExportRequest {
                transfer_id: "t1".to_string(),
                connection_id: c1.id.clone(),
                schema: None,
                tables: vec!["items".to_string()],
                sql: None,
                format: DbExportFormat::Csv,
                output_path: csv_path.to_string_lossy().to_string(),
                include_ddl: false,
            },
            &cancel,
            |_| {},
        )?;
        assert_eq!(exp.rows_exported, 2);

        conn2
            .execute_batch("ALTER TABLE items ADD COLUMN price INTEGER;")
            .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
        let imp = import_data(
            &d2,
            &c2,
            false,
            &DbImportRequest {
                transfer_id: "t2".to_string(),
                connection_id: c2.id.clone(),
                schema: None,
                table: Some("items".to_string()),
                format: DbImportFormat::Csv,
                input_path: csv_path.to_string_lossy().to_string(),
                column_mapping: HashMap::new(),
                truncate_before: true,
            },
            &cancel,
            |_| {},
        )?;
        assert_eq!(imp.rows_imported, 2);

        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }
}
