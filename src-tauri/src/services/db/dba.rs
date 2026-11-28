use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use crate::contracts::{
    DbCellType, DbCellValue, DbConnectionConfig, DbDdlPreviewResult, DbDesignerColumn,
    DbDiffChangeKind, DbEngine, DbExportFormat, DbExportRequest, DbExportResult, DbImportFormat,
    DbImportRequest, DbImportResult, DbSchemaDiffItem, DbSchemaDiffResult, DbSchemaTree,
    DbTableDesignSpec, DbTableMeta, DbTransferEngineMode, DbTransferProgressEvent, ExecOptions,
    TablePageRequest,
};
use crate::error::{AppError, ErrorCode};
use crate::services::db::sql_utils::{
    format_sql_literal_for_dialect, format_string_literal_for_dialect, qualify_table, quote_ident,
    validate_identifier, SqlDialect,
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

    let existing_idx_names: HashSet<&str> = existing
        .map(|m| m.indexes.iter().map(|i| i.name.as_str()).collect())
        .unwrap_or_default();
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
    if let Some(parent) = out_target.parent() {
        fs::create_dir_all(parent).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    }

    // Native CLI fast path for full-table SQL dump when available
    if req.format == DbExportFormat::Sql && req.sql.is_none() {
        if let Some((cli_name, ok_result)) = try_native_cli_export(
            conn,
            password,
            effective_host,
            effective_port,
            resolved_env,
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
    let out_target = Path::new(&req.output_path);
    let tmp_out = out_target.with_extension(format!("tmp.{}", uuid::Uuid::new_v4().simple()));
    let mut file =
        File::create(&tmp_out).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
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
        let need_schema =
            req.tables.is_empty() || (req.include_ddl && req.format == DbExportFormat::Sql);
        let schema_tree = if need_schema {
            driver.inspect_schema(req.schema.as_deref()).ok()
        } else {
            None
        };
        let target_tables: Vec<String> = if req.tables.is_empty() {
            schema_tree
                .as_ref()
                .map(|tree| {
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
                .unwrap_or_default()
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
    drop(file);
    fs::rename(&tmp_out, out_target).map_err(|e| {
        let _ = fs::remove_file(&tmp_out);
        AppError::new(ErrorCode::FsError, e.to_string())
    })?;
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

struct TempSecretFile {
    path: PathBuf,
}

impl TempSecretFile {
    fn write_restricted(prefix: &str, content: &str) -> Result<Self, AppError> {
        let dir = std::env::temp_dir();
        let file_path = dir.join(format!("{prefix}-{}", uuid::Uuid::new_v4().simple()));
        #[cfg(unix)]
        let mut file = {
            use std::os::unix::fs::OpenOptionsExt;
            fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&file_path)
                .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?
        };
        #[cfg(not(unix))]
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&file_path)
            .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        file.write_all(content.as_bytes())
            .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
        Ok(Self { path: file_path })
    }
}

impl Drop for TempSecretFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

fn escape_pgpass_field(raw: &str) -> String {
    raw.replace('\\', "\\\\").replace(':', "\\:")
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

fn try_native_cli_export(
    conn: &DbConnectionConfig,
    password: Option<&str>,
    effective_host: Option<&str>,
    effective_port: Option<u16>,
    resolved_env: Option<&ResolvedEnv>,
    path_env: Option<&str>,
    req: &DbExportRequest,
) -> Result<Option<(String, DbExportResult)>, AppError> {
    let fallback_pe = path_env
        .or_else(|| resolved_env.map(|e| e.native_path.as_str()))
        .unwrap_or("/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin");
    let map_pe = resolved_env
        .and_then(|e| e.env_map.get("PATH").map(String::as_str))
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback_pe);
    let out_target = Path::new(&req.output_path);
    let tmp_out = out_target.with_extension(format!("tmp.{}", uuid::Uuid::new_v4().simple()));

    match conn.engine {
        DbEngine::Postgres => try_pg_dump_export(
            conn,
            password,
            effective_host,
            effective_port,
            resolved_env,
            map_pe,
            out_target,
            &tmp_out,
            req,
        ),
        DbEngine::Mysql => try_mysqldump_export(
            conn,
            password,
            effective_host,
            effective_port,
            resolved_env,
            map_pe,
            out_target,
            &tmp_out,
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
    out_target: &Path,
    tmp_out: &Path,
    req: &DbExportRequest,
) -> Result<Option<(String, DbExportResult)>, AppError> {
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
    for tbl in &req.tables {
        validate_cli_operand(tbl, "table")?;
        cmd.args(["-t", tbl]);
    }
    if !req.include_ddl {
        cmd.arg("--data-only");
    }
    cmd.arg("--file").arg(tmp_out);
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
    if let Some(db) = conn.database.as_deref() {
        validate_cli_operand(db, "database")?;
        cmd.arg("--").arg(db);
    }
    finalize_cli_export(cmd, "pg_dump", tmp_out, out_target, req)
}

#[allow(clippy::too_many_arguments)]
fn try_mysqldump_export(
    conn: &DbConnectionConfig,
    password: Option<&str>,
    effective_host: Option<&str>,
    effective_port: Option<u16>,
    resolved_env: Option<&ResolvedEnv>,
    map_pe: &str,
    out_target: &Path,
    tmp_out: &Path,
    req: &DbExportRequest,
) -> Result<Option<(String, DbExportResult)>, AppError> {
    let Some(bin) = find_executable_in_path("mysqldump", map_pe) else {
        return Ok(None);
    };
    let mut cmd = command_with_env(&bin.to_string_lossy(), resolved_env);
    let _cred_guard = if let Some(pw) = password {
        let esc = pw.replace('\\', "\\\\").replace('"', "\\\"");
        let cnf = format!("[client]\npassword=\"{esc}\"\n");
        let tf = TempSecretFile::write_restricted("aiter-mycnf", &cnf)?;
        cmd.arg(format!("--defaults-extra-file={}", tf.path.display()));
        Some(tf)
    } else {
        None
    };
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
    if let Some(db) = conn.database.as_deref() {
        validate_cli_operand(db, "database")?;
        cmd.arg(db);
    }
    for tbl in &req.tables {
        validate_cli_operand(tbl, "table")?;
        cmd.arg(tbl);
    }
    let tmp_file =
        File::create(tmp_out).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    cmd.stdout(Stdio::from(tmp_file));
    finalize_cli_export(cmd, "mysqldump", tmp_out, out_target, req)
}

fn finalize_cli_export(
    mut cmd: std::process::Command,
    cli_name: &str,
    tmp_out: &Path,
    out_target: &Path,
    req: &DbExportRequest,
) -> Result<Option<(String, DbExportResult)>, AppError> {
    let out = cmd.stdin(Stdio::null()).output().map_err(|e| {
        let _ = fs::remove_file(tmp_out);
        AppError::new(ErrorCode::DbError, e.to_string())
    })?;
    if !out.status.success() {
        let _ = fs::remove_file(tmp_out);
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
    fs::rename(tmp_out, out_target)
        .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    let bytes = fs::metadata(out_target).map(|m| m.len()).unwrap_or(0);
    Ok(Some((
        cli_name.to_string(),
        DbExportResult {
            transfer_id: req.transfer_id.clone(),
            output_path: req.output_path.clone(),
            rows_exported: 0,
            bytes_written: bytes,
            engine_mode: DbTransferEngineMode::NativeCli,
            cli_used: Some(cli_name.to_string()),
        },
    )))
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
    if let Some(sc) = req
        .schema
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        validate_identifier(sc, "schema")?;
    }
    if req.truncate_before {
        if let Some(tbl) = req.table.as_deref().filter(|s| !s.is_empty()) {
            validate_identifier(tbl, "table")?;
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
            let file =
                File::open(path).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
            let mut reader = BufReader::new(file);
            let mut line = String::new();
            let mut chunk = String::new();
            let exec_opts = ExecOptions {
                confirm_unsafe: true,
                max_rows: Some(10_000),
                timeout_secs: Some(300),
                explain: false,
            };
            let flush_chunk = |sql_chunk: &mut String, rows: &mut u64| -> Result<(), AppError> {
                let trimmed = sql_chunk.trim();
                if trimmed.is_empty() {
                    sql_chunk.clear();
                    return Ok(());
                }
                let res = driver.execute_query(
                    &format!("imp-sql-{}", req.transfer_id),
                    trimmed,
                    &exec_opts,
                    false,
                )?;
                *rows += res
                    .result_sets
                    .iter()
                    .map(|rs| rs.affected_rows)
                    .sum::<u64>();
                sql_chunk.clear();
                Ok(())
            };
            while reader
                .read_line(&mut line)
                .map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?
                > 0
            {
                if cancel_flag.load(Ordering::Acquire) {
                    return Err(AppError::new(ErrorCode::DbError, "Import cancelled"));
                }
                chunk.push_str(&line);
                if chunk.len() >= 32 * 1024 && has_clean_top_level_semicolon(&chunk) {
                    flush_chunk(&mut chunk, &mut rows_imported)?;
                }
                line.clear();
            }
            flush_chunk(&mut chunk, &mut rows_imported)?;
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
            validate_identifier(tbl, "table")?;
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
            for col in &mapped_cols {
                validate_identifier(col, "column")?;
            }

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
                        infer_import_literal(raw, dialect)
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
            validate_identifier(tbl, "table")?;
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
                    validate_identifier(&target_col, "column")?;
                    cols.push(quote_ident(&target_col, dialect));
                    vals.push(json_value_to_sql_literal(&v, dialect));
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

fn infer_import_literal(raw: &str, dialect: SqlDialect) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("null") {
        return format_sql_literal_for_dialect(
            &DbCellValue {
                cell_type: DbCellType::Null,
                text: None,
                is_null: true,
            },
            dialect,
        );
    }
    if trimmed.eq_ignore_ascii_case("true") || trimmed.eq_ignore_ascii_case("false") {
        return format_sql_literal_for_dialect(
            &DbCellValue {
                cell_type: DbCellType::Bool,
                text: Some(trimmed.to_string()),
                is_null: false,
            },
            dialect,
        );
    }
    if trimmed.parse::<i64>().is_ok() {
        return format_sql_literal_for_dialect(
            &DbCellValue {
                cell_type: DbCellType::Int,
                text: Some(trimmed.to_string()),
                is_null: false,
            },
            dialect,
        );
    }
    if trimmed.parse::<f64>().is_ok_and(f64::is_finite) {
        return format_sql_literal_for_dialect(
            &DbCellValue {
                cell_type: DbCellType::Float,
                text: Some(trimmed.to_string()),
                is_null: false,
            },
            dialect,
        );
    }
    format_sql_literal_for_dialect(
        &DbCellValue {
            cell_type: DbCellType::Text,
            text: Some(raw.to_string()),
            is_null: false,
        },
        dialect,
    )
}

fn json_value_to_sql_literal(v: &serde_json::Value, dialect: SqlDialect) -> String {
    match v {
        serde_json::Value::Null => "NULL".to_string(),
        serde_json::Value::Bool(b) => if *b { "TRUE" } else { "FALSE" }.to_string(),
        serde_json::Value::Number(n) => n.to_string(),
        serde_json::Value::String(s) => format_string_literal_for_dialect(s, dialect),
        other => format_string_literal_for_dialect(&other.to_string(), dialect),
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

fn has_clean_top_level_semicolon(sql: &str) -> bool {
    let bytes = sql.as_bytes();
    let mut i = 0usize;
    let mut quote: Option<u8> = None;
    let mut dollar_tag: Option<&[u8]> = None;
    let mut in_line_comment = false;
    let mut in_block_comment = false;
    let mut last_non_ws_is_top_semi = false;

    while i < bytes.len() {
        let b = bytes[i];
        if in_line_comment {
            if b == b'\n' {
                in_line_comment = false;
            }
            i += 1;
            continue;
        }
        if in_block_comment {
            if b == b'*' && bytes.get(i + 1) == Some(&b'/') {
                in_block_comment = false;
                i += 2;
            } else {
                i += 1;
            }
            continue;
        }
        if let Some(tag) = dollar_tag {
            if bytes[i..].starts_with(tag) {
                i += tag.len();
                dollar_tag = None;
            } else {
                i += 1;
            }
            continue;
        }
        if let Some(q) = quote {
            if b == q {
                if bytes.get(i + 1) == Some(&q) {
                    i += 2;
                    continue;
                }
                quote = None;
            }
            i += 1;
            continue;
        }
        if (b == b'-' && bytes.get(i + 1) == Some(&b'-')) || b == b'#' {
            in_line_comment = true;
            i += if b == b'#' { 1 } else { 2 };
            continue;
        }
        if b == b'/' && bytes.get(i + 1) == Some(&b'*') {
            in_block_comment = true;
            i += 2;
            continue;
        }
        if b == b'$' {
            let mut end = i + 1;
            if bytes.get(end) == Some(&b'$') {
                dollar_tag = Some(&bytes[i..=end]);
                last_non_ws_is_top_semi = false;
                i = end + 1;
                continue;
            }
            if bytes
                .get(end)
                .is_some_and(|c| c.is_ascii_alphabetic() || *c == b'_')
            {
                end += 1;
                while bytes
                    .get(end)
                    .is_some_and(|c| c.is_ascii_alphanumeric() || *c == b'_')
                {
                    end += 1;
                }
                if bytes.get(end) == Some(&b'$') {
                    dollar_tag = Some(&bytes[i..=end]);
                    last_non_ws_is_top_semi = false;
                    i = end + 1;
                    continue;
                }
            }
        }
        if b == b'\'' || b == b'"' || b == b'`' {
            quote = Some(b);
            last_non_ws_is_top_semi = false;
            i += 1;
            continue;
        }
        if !b.is_ascii_whitespace() {
            last_non_ws_is_top_semi = b == b';';
        }
        i += 1;
    }

    quote.is_none()
        && dollar_tag.is_none()
        && !in_line_comment
        && !in_block_comment
        && last_non_ws_is_top_semi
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
