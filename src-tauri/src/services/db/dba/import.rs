use std::collections::HashSet;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use crate::contracts::{
    DbCellType, DbCellValue, DbConnectionConfig, DbImportFormat, DbImportRequest, DbImportResult,
    DbTransferEngineMode, DbTransferProgressEvent, ExecOptions,
};
use crate::error::{AppError, ErrorCode};
use crate::services::db::sql_utils::{
    format_sql_literal_for_dialect, format_string_literal_for_dialect, qualify_table, quote_ident,
    validate_identifier, SqlDialect,
};
use crate::services::db::{DbDriver, ImportBatch};

fn invalid(msg: impl Into<String>) -> AppError {
    AppError::new(ErrorCode::InvalidInput, msg)
}

fn check_cancel(flag: &AtomicBool) -> Result<(), AppError> {
    if flag.load(Ordering::Acquire) {
        return Err(AppError::new(ErrorCode::DbError, "Import cancelled"));
    }
    Ok(())
}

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
    if req.format == DbImportFormat::Sql && req.truncate_before {
        return Err(invalid("SQL import cannot clear a target table"));
    }
    if let Some(schema) = req.schema.as_deref() {
        validate_identifier(schema, "schema")?;
    }
    check_cancel(cancel_flag)?;
    let path = Path::new(&req.input_path);
    if !path.is_file() {
        return Err(invalid("Select an existing import file"));
    }
    let file = File::open(path).map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
    let rows = if req.format == DbImportFormat::Sql {
        import_sql(driver, req, file, cancel_flag)?
    } else {
        import_table(
            driver,
            SqlDialect::from_engine(conn.engine),
            req,
            file,
            cancel_flag,
            &mut on_progress,
        )?
    };
    on_progress(DbTransferProgressEvent {
        transfer_id: req.transfer_id.clone(),
        direction: "import".to_owned(),
        processed_rows: rows,
        total_rows: Some(rows),
        done: true,
        message: None,
    });
    Ok(DbImportResult {
        transfer_id: req.transfer_id.clone(),
        rows_imported: rows,
        engine_mode: DbTransferEngineMode::RustStream,
        cli_used: None,
    })
}

fn import_sql(
    driver: &dyn DbDriver,
    req: &DbImportRequest,
    file: File,
    cancel_flag: &AtomicBool,
) -> Result<u64, AppError> {
    let mut rows_imported = 0;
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
        check_cancel(cancel_flag)?;
        chunk.push_str(&line);
        if chunk.len() >= 32 * 1024 && has_clean_top_level_semicolon(&chunk) {
            flush_chunk(&mut chunk, &mut rows_imported)?;
        }
        line.clear();
    }
    flush_chunk(&mut chunk, &mut rows_imported)?;

    Ok(rows_imported)
}

type Statements<'a> = Box<dyn Iterator<Item = Result<String, AppError>> + 'a>;

fn mapped_columns<'a>(
    req: &DbImportRequest,
    names: impl Iterator<Item = &'a str>,
    dialect: SqlDialect,
) -> Result<String, AppError> {
    let mut cols = Vec::new();
    let mut used = HashSet::new();
    for source in names {
        let name = req
            .column_mapping
            .get(source)
            .map_or(source, String::as_str);
        validate_identifier(name, "column")?;
        if !used.insert(name.to_owned()) {
            return Err(invalid("Duplicate target column"));
        }
        cols.push(quote_ident(name, dialect));
    }
    if cols.is_empty() {
        return Err(invalid("Import requires a column header"));
    }
    Ok(cols.join(", "))
}

fn table_statements(
    req: &DbImportRequest,
    file: File,
    target: String,
    dialect: SqlDialect,
) -> Result<Statements<'_>, AppError> {
    if req.format == DbImportFormat::Csv {
        let mut csv = csv::Reader::from_reader(file);
        let header = csv.headers().map_err(|e| invalid(e.to_string()))?;
        let columns = mapped_columns(req, header.iter(), dialect)?;
        return Ok(Box::new(csv.into_records().map(move |record| {
            let record = record.map_err(|e| invalid(e.to_string()))?;
            let values = record
                .iter()
                .map(|raw| infer_import_literal(raw, dialect))
                .collect::<Vec<_>>()
                .join(", ");
            Ok(format!(
                "INSERT INTO {target} ({columns}) VALUES ({values});"
            ))
        })));
    }
    Ok(Box::new(BufReader::new(file).lines().filter_map(
        move |line| {
            let row = || -> Result<Option<String>, AppError> {
                let line = line.map_err(|e| AppError::new(ErrorCode::FsError, e.to_string()))?;
                if line.trim().is_empty() {
                    return Ok(None);
                }
                let object: serde_json::Map<String, serde_json::Value> =
                    serde_json::from_str(&line).map_err(|e| invalid(e.to_string()))?;
                if object.is_empty() {
                    return Ok(None);
                }
                let columns = mapped_columns(req, object.keys().map(String::as_str), dialect)?;
                let values = object
                    .values()
                    .map(|v| json_value_to_sql_literal(v, dialect))
                    .collect::<Vec<_>>()
                    .join(", ");
                Ok(Some(format!(
                    "INSERT INTO {target} ({columns}) VALUES ({values});"
                )))
            };
            row().transpose()
        },
    )))
}

fn import_table(
    driver: &dyn DbDriver,
    dialect: SqlDialect,
    req: &DbImportRequest,
    file: File,
    cancel: &AtomicBool,
    on_progress: &mut impl FnMut(DbTransferProgressEvent),
) -> Result<u64, AppError> {
    let table = req
        .table
        .as_deref()
        .ok_or_else(|| invalid("Select an import table"))?;
    validate_identifier(table, "table")?;
    let schema = req.schema.as_deref();
    let mut records = table_statements(req, file, qualify_table(schema, table, dialect), dialect)?;
    let first = records.next().transpose()?;
    if req.truncate_before && first.is_none() {
        return Err(invalid("Replacement requires at least one input row"));
    }
    let mut records = first.into_iter().map(Ok).chain(records);
    let mut write_rows = |write: &mut ImportBatch<'_>| {
        let mut count = 0;
        let mut batch = Vec::with_capacity(100);
        for row in &mut records {
            check_cancel(cancel)?;
            batch.push(row?);
            if batch.len() == 100 {
                write(&batch)?;
                count += 100;
                batch.clear();
                on_progress(DbTransferProgressEvent {
                    transfer_id: req.transfer_id.clone(),
                    direction: "import".into(),
                    processed_rows: count,
                    total_rows: None,
                    done: false,
                    message: Some(table.to_owned()),
                });
            }
        }
        check_cancel(cancel)?;
        if !batch.is_empty() {
            write(&batch)?;
            count += batch.len() as u64;
        }
        check_cancel(cancel)?;
        Ok(count)
    };
    if req.truncate_before {
        return driver.replace_table_rows(schema, table, &mut write_rows);
    }
    write_rows(&mut |batch| {
        driver.execute_query(
            &format!("imp-{}", req.transfer_id),
            &batch.join("\n"),
            &ExecOptions {
                confirm_unsafe: true,
                ..ExecOptions::default()
            },
            false,
        )?;
        Ok(())
    })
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
