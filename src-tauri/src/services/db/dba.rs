mod import;
pub use import::import_data;

use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::fs::{self, File};
use std::io::Write;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use crate::contracts::{
    DbConnectionConfig, DbDdlPreviewResult, DbDesignerColumn, DbDiffChangeKind, DbEngine,
    DbExportFormat, DbExportRequest, DbExportResult, DbSchemaDiffItem, DbSchemaDiffResult,
    DbSchemaTree, DbTableDesignSpec, DbTableMeta, DbTransferEngineMode, DbTransferProgressEvent,
    ExecOptions, TablePageRequest,
};
use crate::error::{AppError, ErrorCode};
use crate::services::db::sql_utils::{
    format_sql_literal_for_dialect, qualify_table, quote_ident, validate_identifier, SqlDialect,
};
use crate::services::db::DbDriver;
use crate::services::env_probe::{command_with_env, find_executable_in_path, ResolvedEnv};

fn format_column_type(col: &DbDesignerColumn, dialect: SqlDialect) -> String {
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
    dtype
}

fn validate_design_spec(spec: &DbTableDesignSpec) -> Result<(), AppError> {
    if let Some(sc) = spec
        .schema
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        validate_identifier(sc, "schema")?;
    }
    validate_identifier(&spec.table_name, "table")?;
    if let Some(orig) = spec
        .original_table_name
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        validate_identifier(orig, "original table")?;
    }
    if spec.columns.is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "At least one column is required",
        ));
    }
    for col in &spec.columns {
        validate_identifier(&col.name, "column")?;
    }
    for idx in &spec.indexes {
        if !idx.columns.is_empty() {
            validate_identifier(&idx.name, "index")?;
            for c in &idx.columns {
                validate_identifier(c, "index column")?;
            }
        }
    }
    for fk in &spec.foreign_keys {
        validate_identifier(&fk.name, "foreign key")?;
        validate_identifier(&fk.column_name, "foreign key column")?;
        validate_identifier(&fk.ref_table, "referenced table")?;
        validate_identifier(&fk.ref_column, "referenced column")?;
    }
    Ok(())
}

pub fn preview_table_ddl(
    spec: &DbTableDesignSpec,
    engine: DbEngine,
) -> Result<DbDdlPreviewResult, AppError> {
    preview_table_ddl_with_existing(spec, engine, None)
}

#[allow(clippy::too_many_lines)]
pub fn preview_table_ddl_with_existing(
    spec: &DbTableDesignSpec,
    engine: DbEngine,
    existing: Option<&DbTableMeta>,
) -> Result<DbDdlPreviewResult, AppError> {
    validate_design_spec(spec)?;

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
            parts.push(format_column_type(col, dialect));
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
        if let Some(meta) = existing {
            append_alter_column_diffs(
                &q_table,
                &spec.columns,
                meta,
                dialect,
                &mut statements,
                &mut warnings,
            );
        } else {
            warnings.push(
                "Existing table metadata unavailable; connect session to diff added/dropped/modified columns."
                    .to_string(),
            );
        }
    }

    let existing_idx_names: HashSet<&str> =
        existing.map_or_default(|m| m.indexes.iter().map(|i| i.name.as_str()).collect());
    for idx in &spec.indexes {
        if idx.columns.is_empty() || existing_idx_names.contains(idx.name.as_str()) {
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

fn append_alter_column_diffs(
    q_table: &str,
    desired: &[DbDesignerColumn],
    existing: &DbTableMeta,
    dialect: SqlDialect,
    statements: &mut Vec<String>,
    warnings: &mut Vec<String>,
) {
    let existing_by_name: HashMap<&str, &crate::contracts::DbColumnMeta> = existing
        .columns
        .iter()
        .map(|c| (c.name.as_str(), c))
        .collect();
    let desired_names: HashSet<&str> = desired.iter().map(|c| c.name.as_str()).collect();

    for col in desired {
        let dtype = format_column_type(col, dialect);
        let q_col = quote_ident(&col.name, dialect);
        match existing_by_name.get(col.name.as_str()) {
            None => {
                let mut col_def = dtype;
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
                    "ALTER TABLE {q_table} ADD COLUMN {q_col} {col_def};"
                ));
            }
            Some(old) => {
                let old_type = old.data_type.trim();
                let new_type = dtype.trim();
                let type_changed = !old_type.eq_ignore_ascii_case(new_type);
                let null_changed = old.nullable != col.nullable;
                let def_changed = old.default_value.as_deref().map_or("", str::trim)
                    != col.default_value.as_deref().map_or("", str::trim);
                if !type_changed && !null_changed && !def_changed {
                    continue;
                }
                match dialect {
                    SqlDialect::Sqlite => {
                        warnings.push(format!(
                            "SQLite cannot ALTER column `{}` directly; recreate table to modify its definition.",
                            col.name
                        ));
                    }
                    SqlDialect::Mysql => {
                        let null_sql = if col.nullable { "NULL" } else { "NOT NULL" };
                        let def_sql = col
                            .default_value
                            .as_deref()
                            .filter(|s| !s.trim().is_empty())
                            .map_or_else(String::new, |d| format!(" DEFAULT {}", d.trim()));
                        statements.push(format!(
                            "ALTER TABLE {q_table} MODIFY COLUMN {q_col} {new_type} {null_sql}{def_sql};"
                        ));
                    }
                    SqlDialect::Postgres => {
                        if type_changed {
                            statements.push(format!(
                                "ALTER TABLE {q_table} ALTER COLUMN {q_col} TYPE {new_type};"
                            ));
                        }
                        if null_changed {
                            let op = if col.nullable {
                                "DROP NOT NULL"
                            } else {
                                "SET NOT NULL"
                            };
                            statements
                                .push(format!("ALTER TABLE {q_table} ALTER COLUMN {q_col} {op};"));
                        }
                        if def_changed {
                            if let Some(def) = col
                                .default_value
                                .as_deref()
                                .filter(|s| !s.trim().is_empty())
                            {
                                statements.push(format!(
                                    "ALTER TABLE {q_table} ALTER COLUMN {q_col} SET DEFAULT {};",
                                    def.trim()
                                ));
                            } else {
                                statements.push(format!(
                                    "ALTER TABLE {q_table} ALTER COLUMN {q_col} DROP DEFAULT;"
                                ));
                            }
                        }
                    }
                }
            }
        }
    }

    for old in &existing.columns {
        if !desired_names.contains(old.name.as_str()) {
            statements.push(format!(
                "ALTER TABLE {q_table} DROP COLUMN {};",
                quote_ident(&old.name, dialect)
            ));
        }
    }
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
    resolved_env: Option<&ResolvedEnv>,
    path_env: Option<&str>,
    req: &DbExportRequest,
    cancel_flag: &Arc<AtomicBool>,
    mut on_progress: F,
) -> Result<DbExportResult, AppError>
where
    F: FnMut(DbTransferProgressEvent),
{
    let out_target = crate::services::fs_service::validate_safe_export_path(&req.output_path)?;
    let parent = out_target
        .parent()
        .ok_or_else(|| AppError::new(ErrorCode::FsError, "Missing export directory"))?;
    fs::create_dir_all(parent).map_err(export_io_error)?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(export_io_error)?;
    let file = temporary.as_file_mut();
    check_export_cancel(cancel_flag)?;
    let cli = if req.format == DbExportFormat::Sql && req.sql.is_none() {
        try_native_cli_export(
            conn,
            password,
            effective_host,
            effective_port,
            resolved_env,
            path_env,
            req,
            file,
        )?
    } else {
        None
    };
    let rows = if cli.is_some() {
        0 // Native dump tools report no row count.
    } else {
        export_stream(driver, conn, req, file, cancel_flag, &mut on_progress)?
    };
    file.sync_all().map_err(export_io_error)?;
    let bytes_written = file.metadata().map_err(export_io_error)?.len();
    if cli.is_some() && bytes_written == 0 {
        return Err(AppError::new(
            ErrorCode::DbError,
            "Dump tool produced no output",
        ));
    }
    check_export_cancel(cancel_flag)?;
    temporary
        .persist(out_target)
        .map_err(|e| export_io_error(e.error))?;
    on_progress(DbTransferProgressEvent {
        transfer_id: req.transfer_id.clone(),
        direction: "export".to_owned(),
        processed_rows: rows,
        total_rows: cli.is_none().then_some(rows),
        done: true,
        message: cli.map(|name| format!("Exported via {name}")),
    });
    Ok(DbExportResult {
        transfer_id: req.transfer_id.clone(),
        output_path: req.output_path.clone(),
        rows_exported: rows,
        bytes_written,
        engine_mode: if cli.is_some() {
            DbTransferEngineMode::NativeCli
        } else {
            DbTransferEngineMode::RustStream
        },
        cli_used: cli.map(str::to_owned),
    })
}

fn export_io_error(error: impl std::fmt::Display) -> AppError {
    AppError::new(ErrorCode::FsError, error.to_string())
}

fn check_export_cancel(flag: &AtomicBool) -> Result<(), AppError> {
    if flag.load(Ordering::Acquire) {
        return Err(AppError::new(ErrorCode::DbError, "Export cancelled"));
    }
    Ok(())
}

#[allow(clippy::too_many_lines)]
fn export_stream(
    driver: &dyn DbDriver,
    conn: &DbConnectionConfig,
    req: &DbExportRequest,
    file: &mut File,
    cancel_flag: &AtomicBool,
    on_progress: &mut impl FnMut(DbTransferProgressEvent),
) -> Result<u64, AppError> {
    let dialect = SqlDialect::from_engine(conn.engine);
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
                write_result_set_to_file(file, req.format, "query_result", rs, dialect, true)?;
        }
    } else {
        let need_schema =
            req.tables.is_empty() || (req.include_ddl && req.format == DbExportFormat::Sql);
        let schema_tree = if need_schema {
            Some(driver.inspect_schema(req.schema.as_deref())?)
        } else {
            None
        };
        let target_tables: Vec<String> = if req.tables.is_empty() {
            schema_tree.as_ref().map_or_default(|tree| {
                tree.schemas
                    .iter()
                    .filter(|s| {
                        req.schema
                            .as_deref()
                            .is_none_or(|target| s.schema_name == target)
                    })
                    .flat_map(|s| s.tables.iter().map(|t| t.name.clone()))
                    .collect()
            })
        } else {
            req.tables.clone()
        };
        for tbl_name in &target_tables {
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
                    file,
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

    Ok(total_rows)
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
                    .map(|c| format_sql_literal_for_dialect(c, dialect))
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

#[cfg(unix)]
struct TempSecretFile {
    path: PathBuf,
}

#[cfg(unix)]
impl TempSecretFile {
    fn write_restricted(prefix: &str, content: &str) -> Result<Self, AppError> {
        use std::os::unix::fs::OpenOptionsExt;
        let dir = std::env::temp_dir();
        let file_path = dir.join(format!("{prefix}-{}", uuid::Uuid::new_v4().simple()));
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&file_path)
            .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        file.write_all(content.as_bytes())
            .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        Ok(Self { path: file_path })
    }
}

#[cfg(unix)]
impl Drop for TempSecretFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

#[cfg(unix)]
fn escape_pgpass_field(raw: &str) -> String {
    raw.replace('\\', "\\\\").replace(':', "\\:")
}

fn default_native_cli_path() -> String {
    #[cfg(windows)]
    {
        let mut dirs: Vec<String> = Vec::new();
        if let Some(pf) = std::env::var_os("ProgramFiles").map(PathBuf::from) {
            for tool in ["PostgreSQL", "MySQL", "MariaDB"] {
                if let Ok(entries) = fs::read_dir(pf.join(tool)) {
                    for entry in entries.flatten() {
                        let bin = entry.path().join("bin");
                        if bin.is_dir() {
                            dirs.push(bin.to_string_lossy().into_owned());
                        }
                    }
                }
            }
        }
        if let Some(profile) = std::env::var_os("USERPROFILE").map(PathBuf::from) {
            let scoop = profile.join("scoop").join("shims");
            if scoop.is_dir() {
                dirs.push(scoop.to_string_lossy().into_owned());
            }
        }
        if let Some(pd) = std::env::var_os("ProgramData").map(PathBuf::from) {
            let choco = pd.join("chocolatey").join("bin");
            if choco.is_dir() {
                dirs.push(choco.to_string_lossy().into_owned());
            }
        }
        if let Some(sys) = std::env::var_os("SystemRoot").map(PathBuf::from) {
            dirs.push(sys.join("System32").to_string_lossy().into_owned());
        }
        dirs.join(";")
    }
    #[cfg(not(windows))]
    {
        "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin".to_string()
    }
}

fn validate_cli_operand(raw: &str, field: &str) -> Result<(), AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            format!("Invalid {field} operand"),
        ));
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn try_native_cli_export(
    conn: &DbConnectionConfig,
    password: Option<&str>,
    effective_host: Option<&str>,
    effective_port: Option<u16>,
    resolved_env: Option<&ResolvedEnv>,
    path_env: Option<&str>,
    req: &DbExportRequest,
    file: &File,
) -> Result<Option<&'static str>, AppError> {
    let fallback_pe = path_env
        .or_else(|| resolved_env.map(|e| e.native_path.as_str()))
        .map_or_else(default_native_cli_path, str::to_string);
    let map_pe = resolved_env
        .and_then(|e| {
            e.env_map
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case("PATH"))
                .map(|(_, v)| v.as_str())
        })
        .filter(|s| !s.is_empty())
        .unwrap_or(&fallback_pe);

    match conn.engine {
        DbEngine::Postgres => try_pg_dump_export(
            conn,
            password,
            effective_host,
            effective_port,
            resolved_env,
            map_pe,
            file,
            req,
        ),
        DbEngine::Mysql => try_mysqldump_export(
            conn,
            password,
            effective_host,
            effective_port,
            resolved_env,
            map_pe,
            file,
            req,
        ),
        _ => Ok(None),
    }
}

#[allow(clippy::too_many_arguments)]
fn try_pg_dump_export(
    conn: &DbConnectionConfig,
    password: Option<&str>,
    effective_host: Option<&str>,
    effective_port: Option<u16>,
    resolved_env: Option<&ResolvedEnv>,
    map_pe: &str,
    file: &File,
    req: &DbExportRequest,
) -> Result<Option<&'static str>, AppError> {
    let Some(bin) = find_executable_in_path("pg_dump", map_pe) else {
        return Ok(None);
    };
    let mut cmd = command_with_env(&bin.to_string_lossy(), resolved_env);
    if let Some(h) = effective_host.or(conn.host.as_deref()) {
        cmd.args(["-h", h]);
    }
    if let Some(p) = effective_port.or(conn.port) {
        cmd.args(["-p", &p.to_string()]);
    }
    if let Some(u) = conn.username.as_deref() {
        cmd.args(["-U", u]);
    }
    if let Some(schema) = req.schema.as_deref() {
        validate_cli_operand(schema, "schema")?;
        cmd.arg("--schema")
            .arg(quote_ident(schema, SqlDialect::Postgres));
    }
    for tbl in &req.tables {
        validate_cli_operand(tbl, "table")?;
        cmd.arg("-t").arg(qualify_table(
            req.schema.as_deref(),
            tbl,
            SqlDialect::Postgres,
        ));
    }
    if !req.include_ddl {
        cmd.arg("--data-only");
    }
    #[cfg(unix)]
    let _cred_guard = if let Some(pw) = password {
        let h = effective_host.or(conn.host.as_deref()).unwrap_or("*");
        let p = effective_port
            .or(conn.port)
            .map_or_else(|| "*".to_string(), |n| n.to_string());
        let db = conn.database.as_deref().unwrap_or("*");
        let u = conn.username.as_deref().unwrap_or("*");
        let line = format!(
            "{}:{p}:{}:{}:{}\n",
            escape_pgpass_field(h),
            escape_pgpass_field(db),
            escape_pgpass_field(u),
            escape_pgpass_field(pw)
        );
        let tf = TempSecretFile::write_restricted("aiter-pgpass", &line)?;
        cmd.arg("-w").env("PGPASSFILE", &tf.path);
        Some(tf)
    } else {
        None
    };
    #[cfg(windows)]
    if let Some(pw) = password {
        cmd.arg("-w").env("PGPASSWORD", pw);
    }
    if let Some(db) = conn.database.as_deref() {
        validate_cli_operand(db, "database")?;
        cmd.arg("--").arg(db);
    }
    run_dump(cmd, "pg_dump", file)
}

#[allow(clippy::too_many_arguments)]
fn try_mysqldump_export(
    conn: &DbConnectionConfig,
    password: Option<&str>,
    effective_host: Option<&str>,
    effective_port: Option<u16>,
    resolved_env: Option<&ResolvedEnv>,
    map_pe: &str,
    file: &File,
    req: &DbExportRequest,
) -> Result<Option<&'static str>, AppError> {
    let Some(bin) = find_executable_in_path("mysqldump", map_pe) else {
        return Ok(None);
    };
    let mut cmd = command_with_env(&bin.to_string_lossy(), resolved_env);
    #[cfg(unix)]
    let _cred_guard = if let Some(pw) = password {
        let esc = pw.replace('\\', "\\\\").replace('"', "\\\"");
        let cnf = format!("[client]\npassword=\"{esc}\"\n");
        let tf = TempSecretFile::write_restricted("aiter-mycnf", &cnf)?;
        cmd.arg(format!("--defaults-extra-file={}", tf.path.display()));
        Some(tf)
    } else {
        None
    };
    #[cfg(windows)]
    if let Some(pw) = password {
        cmd.env("MYSQL_PWD", pw);
    }
    if let Some(h) = effective_host.or(conn.host.as_deref()) {
        cmd.args(["-h", h]);
    }
    if let Some(p) = effective_port.or(conn.port) {
        cmd.args(["-P", &p.to_string()]);
    }
    if let Some(u) = conn.username.as_deref() {
        cmd.args(["-u", u]);
    }
    if !req.include_ddl {
        cmd.arg("--no-create-info");
    }
    cmd.arg("--");
    if let Some(db) = req.schema.as_deref().or(conn.database.as_deref()) {
        validate_cli_operand(db, "database")?;
        cmd.arg(db);
    }
    for tbl in &req.tables {
        validate_cli_operand(tbl, "table")?;
        cmd.arg(tbl);
    }
    run_dump(cmd, "mysqldump", file)
}

fn run_dump(
    mut cmd: std::process::Command,
    cli_name: &'static str,
    file: &File,
) -> Result<Option<&'static str>, AppError> {
    let out = cmd
        .stdin(Stdio::null())
        .stdout(file.try_clone().map_err(export_io_error)?)
        .output()
        .map_err(|e| AppError::new(ErrorCode::DbError, e.to_string()))?;
    if !out.status.success() {
        let msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(AppError::new(
            ErrorCode::DbError,
            if msg.is_empty() {
                format!("{cli_name} exited with failure")
            } else {
                msg
            },
        ));
    }
    Ok(Some(cli_name))
}

#[cfg(test)]
mod tests {
    use rusqlite::Connection;
    use uuid::Uuid;

    use super::*;
    use crate::contracts::{
        DbDesignerColumn, DbEnvTag, DbImportFormat, DbImportRequest, DbSslMode,
    };
    use crate::services::db::driver_sqlite::SqliteDriver;

    fn sqlite_config(id: &str, p: &std::path::Path) -> DbConnectionConfig {
        DbConnectionConfig {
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
        }
    }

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

        let c1 = sqlite_config("src", &db1);
        let c2 = sqlite_config("tgt", &db2);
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
    #[test]
    fn replacement_rolls_back_failures_cancellation_and_hidden_sql_intent(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        let path = root.path().join("test.db");
        let conn = Connection::open(&path)?;
        conn.execute_batch(
            "CREATE TABLE items(v INTEGER PRIMARY KEY); INSERT INTO items VALUES(-1);",
        )?;
        let cfg = sqlite_config("test", &path);
        let (driver, _) = SqliteDriver::connect(&cfg, false)?;
        let input = root.path().join("input");
        let mut req = DbImportRequest {
            transfer_id: "t".into(),
            connection_id: "test".into(),
            schema: None,
            table: Some("items".into()),
            format: DbImportFormat::Csv,
            input_path: input.display().to_string(),
            column_mapping: HashMap::new(),
            truncate_before: true,
        };
        let cancel = Arc::new(AtomicBool::new(false));
        let check_old = || -> Result<(), rusqlite::Error> {
            let reopened = Connection::open(&path)?;
            let summary: (u64, i64) =
                reopened.query_row("SELECT COUNT(*), MIN(v) FROM items", [], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })?;
            assert_eq!(summary, (1, -1));
            Ok(())
        };
        for (source, format) in [
            ("", DbImportFormat::Csv),
            ("  \n", DbImportFormat::Jsonl),
            ("INSERT INTO items VALUES(999);", DbImportFormat::Sql),
        ] {
            fs::write(&input, source)?;
            req.format = format;
            assert!(import_data(&driver, &cfg, false, &req, &cancel, |_| {}).is_err());
            check_old()?;
        }
        req.format = DbImportFormat::Csv;
        let mut rows = String::from("v\n");
        for n in 0..100 {
            writeln!(rows, "{n}")?;
        }
        fs::write(&input, format!("{rows}50\n"))?;
        assert!(import_data(&driver, &cfg, false, &req, &cancel, |_| {}).is_err());
        check_old()?;
        fs::write(&input, &rows)?;
        assert!(import_data(&driver, &cfg, false, &req, &cancel, |event| {
            if !event.done && event.processed_rows == 100 {
                cancel.store(true, Ordering::Release);
            }
        })
        .is_err());
        check_old()?;
        cancel.store(false, Ordering::Release);
        let result = import_data(&driver, &cfg, false, &req, &cancel, |_| {})?;
        assert_eq!(result.rows_imported, 100);
        let summary: (u64, i64) =
            conn.query_row("SELECT COUNT(*), MIN(v) FROM items", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })?;
        assert_eq!(summary, (100, 0));
        Ok(())
    }

    #[test]
    fn failed_schema_read_preserves_previous_dump_and_cleans_temp_file(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        let path = root.path().join("db");
        let cfg = sqlite_config("test", &path);
        let (driver, _) = SqliteDriver::connect(&cfg, false)?;
        let out = root.path().join("backup.sql");
        let req = DbExportRequest {
            transfer_id: "t".into(),
            connection_id: "test".into(),
            schema: None,
            tables: vec![],
            sql: None,
            format: DbExportFormat::Sql,
            output_path: out.display().to_string(),
            include_ddl: true,
        };
        let cancel = Arc::new(AtomicBool::new(false));
        let dump = || {
            export_data(
                &driver,
                &cfg,
                None,
                None,
                None,
                None,
                None,
                &req,
                &cancel,
                |_| {},
            )
        };
        assert_eq!(dump()?.rows_exported, 0);
        Connection::open(&path)?
            .execute_batch("CREATE TABLE sample(id INTEGER); INSERT INTO sample VALUES (42);")?;
        assert_eq!(dump()?.rows_exported, 1);
        let previous = fs::read(&out)?;
        assert!(String::from_utf8_lossy(&previous).contains("42"));
        fs::remove_file(path)?;
        assert!(driver.inspect_schema(None).is_err());
        assert!(dump().is_err());
        assert_eq!(fs::read(out)?, previous);
        assert_eq!(fs::read_dir(root.path())?.count(), 1);
        Ok(())
    }
}
