use std::collections::HashMap;

use crate::contracts::{
    CellMutation, DbCellType, DbCellValue, DbEngine, DbFilterCondition, DbFilterOp, DbMutationKind,
    DbTableMeta, QueryColumnMeta,
};
use crate::error::{AppError, ErrorCode};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SqlDialect {
    Sqlite,
    Postgres,
    Mysql,
}

impl SqlDialect {
    #[must_use]
    pub fn from_engine(engine: DbEngine) -> Self {
        match engine {
            DbEngine::Postgres | DbEngine::Duckdb | DbEngine::Clickhouse => Self::Postgres,
            DbEngine::Mysql => Self::Mysql,
            _ => Self::Sqlite,
        }
    }
}

#[must_use]
pub fn quote_ident(ident: &str, dialect: SqlDialect) -> String {
    match dialect {
        SqlDialect::Mysql => format!("`{}`", ident.replace('`', "``")),
        SqlDialect::Sqlite | SqlDialect::Postgres => {
            format!("\"{}\"", ident.replace('"', "\"\""))
        }
    }
}

#[must_use]
pub fn qualify_table(schema: Option<&str>, table: &str, dialect: SqlDialect) -> String {
    match schema
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "main")
    {
        Some(sc) => format!(
            "{}.{}",
            quote_ident(sc, dialect),
            quote_ident(table, dialect)
        ),
        None => quote_ident(table, dialect),
    }
}

pub fn validate_identifier(ident: &str, label: &str) -> Result<(), AppError> {
    if ident.trim().is_empty() || ident.contains('\0') {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            format!("Invalid {label} identifier"),
        ));
    }
    Ok(())
}

#[must_use]
pub fn null_cell() -> DbCellValue {
    DbCellValue {
        cell_type: DbCellType::Null,
        text: None,
        is_null: true,
    }
}

#[must_use]
pub fn text_cell(val: String, col_name: Option<&str>, decl_type: Option<&str>) -> DbCellValue {
    let cell_type = infer_text_cell_type(&val, col_name, decl_type);
    DbCellValue {
        cell_type,
        text: Some(val),
        is_null: false,
    }
}

#[must_use]
pub fn infer_text_cell_type(
    val: &str,
    col_name: Option<&str>,
    decl_type: Option<&str>,
) -> DbCellType {
    let dt = decl_type.unwrap_or("").to_ascii_lowercase();
    let cn = col_name.unwrap_or("").to_ascii_lowercase();
    if dt.contains("json") {
        return DbCellType::Json;
    }
    if dt.contains("timestamp") || dt.contains("datetime") || dt == "date" {
        return DbCellType::Timestamp;
    }
    if dt.contains("bool") {
        return DbCellType::Bool;
    }
    let trimmed = val.trim();
    if ((trimmed.starts_with('{') && trimmed.ends_with('}'))
        || (trimmed.starts_with('[') && trimmed.ends_with(']')))
        && serde_json::from_str::<serde_json::Value>(trimmed).is_ok()
    {
        return DbCellType::Json;
    }
    if (cn.ends_with("_at") || cn.ends_with("_time") || cn.contains("timestamp"))
        && trimmed.parse::<i64>().is_ok()
    {
        return DbCellType::Timestamp;
    }
    DbCellType::Text
}

#[must_use]
pub fn format_sql_literal(cell: &DbCellValue) -> String {
    if cell.is_null {
        return "NULL".to_string();
    }
    let text = cell.text.as_deref().unwrap_or("");
    match cell.cell_type {
        DbCellType::Null => "NULL".to_string(),
        DbCellType::Bool => {
            let lower = text.trim().to_ascii_lowercase();
            if lower == "true" || lower == "1" {
                "TRUE".to_string()
            } else {
                "FALSE".to_string()
            }
        }
        DbCellType::Int | DbCellType::Float => {
            if text.trim().parse::<f64>().is_ok() {
                text.trim().to_string()
            } else {
                format!("'{}'", text.replace('\'', "''"))
            }
        }
        _ => format!("'{}'", text.replace('\'', "''")),
    }
}

pub fn build_mutation_sql_preview(
    mutation: &CellMutation,
    dialect: SqlDialect,
) -> Result<String, AppError> {
    validate_identifier(&mutation.table, "table")?;
    let target = qualify_table(mutation.schema.as_deref(), &mutation.table, dialect);
    match mutation.kind {
        DbMutationKind::Insert => {
            let mut cols: Vec<(&String, &DbCellValue)> = mutation.values.iter().collect();
            cols.sort_by(|a, b| a.0.cmp(b.0));
            if cols.is_empty() {
                return Ok(format!("INSERT INTO {target} DEFAULT VALUES;"));
            }
            let col_list = cols
                .iter()
                .map(|(k, _)| quote_ident(k, dialect))
                .collect::<Vec<_>>()
                .join(", ");
            let val_list = cols
                .iter()
                .map(|(_, v)| format_sql_literal(v))
                .collect::<Vec<_>>()
                .join(", ");
            Ok(format!(
                "INSERT INTO {target} ({col_list}) VALUES ({val_list});"
            ))
        }
        DbMutationKind::Update => {
            let mut vals: Vec<(&String, &DbCellValue)> = mutation.values.iter().collect();
            vals.sort_by(|a, b| a.0.cmp(b.0));
            if vals.is_empty() {
                return Err(AppError::new(
                    ErrorCode::InvalidInput,
                    "Update mutation requires at least one column value",
                ));
            }
            let set_clause = vals
                .iter()
                .map(|(k, v)| format!("{} = {}", quote_ident(k, dialect), format_sql_literal(v)))
                .collect::<Vec<_>>()
                .join(", ");
            let where_clause = build_pk_where(&mutation.primary_keys, dialect)?;
            Ok(format!(
                "UPDATE {target} SET {set_clause} WHERE {where_clause};"
            ))
        }
        DbMutationKind::Delete => {
            let where_clause = build_pk_where(&mutation.primary_keys, dialect)?;
            Ok(format!("DELETE FROM {target} WHERE {where_clause};"))
        }
    }
}

pub fn build_pk_where<S: std::hash::BuildHasher>(
    pks: &HashMap<String, DbCellValue, S>,
    dialect: SqlDialect,
) -> Result<String, AppError> {
    if pks.is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Row mutation requires primary key values",
        ));
    }
    let mut keys: Vec<(&String, &DbCellValue)> = pks.iter().collect();
    keys.sort_by(|a, b| a.0.cmp(b.0));
    let parts = keys
        .into_iter()
        .map(|(k, v)| {
            let qk = quote_ident(k, dialect);
            if v.is_null {
                format!("{qk} IS NULL")
            } else {
                format!("{qk} = {}", format_sql_literal(v))
            }
        })
        .collect::<Vec<_>>();
    Ok(parts.join(" AND "))
}

pub fn build_filter_where_literals(
    filters: &[DbFilterCondition],
    dialect: SqlDialect,
) -> Result<Option<String>, AppError> {
    if filters.is_empty() {
        return Ok(None);
    }
    let mut clauses = Vec::with_capacity(filters.len());
    for f in filters {
        validate_identifier(&f.column, "column")?;
        let col = quote_ident(&f.column, dialect);
        let clause = match f.op {
            DbFilterOp::IsNull => format!("{col} IS NULL"),
            DbFilterOp::IsNotNull => format!("{col} IS NOT NULL"),
            DbFilterOp::Eq => format!("{col} = '{}'", f.value.replace('\'', "''")),
            DbFilterOp::Neq => format!("{col} <> '{}'", f.value.replace('\'', "''")),
            DbFilterOp::Gt => format!("{col} > '{}'", f.value.replace('\'', "''")),
            DbFilterOp::Gte => format!("{col} >= '{}'", f.value.replace('\'', "''")),
            DbFilterOp::Lt => format!("{col} < '{}'", f.value.replace('\'', "''")),
            DbFilterOp::Lte => format!("{col} <= '{}'", f.value.replace('\'', "''")),
            DbFilterOp::Contains => {
                let pat = f.value.replace('\'', "''");
                match dialect {
                    SqlDialect::Postgres => format!("CAST({col} AS TEXT) ILIKE '%{pat}%'"),
                    SqlDialect::Mysql => format!("CAST({col} AS CHAR) LIKE '%{pat}%'"),
                    SqlDialect::Sqlite => format!("CAST({col} AS TEXT) LIKE '%{pat}%'"),
                }
            }
            DbFilterOp::In => {
                let items = f
                    .value
                    .split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| format!("'{}'", s.replace('\'', "''")))
                    .collect::<Vec<_>>();
                if items.is_empty() {
                    "1 = 0".to_string()
                } else {
                    format!("{col} IN ({})", items.join(", "))
                }
            }
        };
        clauses.push(clause);
    }
    Ok(Some(clauses.join(" AND ")))
}

#[must_use]
pub fn enrich_columns_with_table_meta(
    col_names: &[(String, String)],
    table_meta: Option<&DbTableMeta>,
) -> Vec<QueryColumnMeta> {
    col_names
        .iter()
        .map(|(name, dtype)| {
            let is_pk = table_meta.is_some_and(|tm| {
                tm.columns
                    .iter()
                    .any(|c| c.name == *name && c.is_primary_key)
            });
            let fk =
                table_meta.and_then(|tm| tm.foreign_keys.iter().find(|fk| fk.column_name == *name));
            QueryColumnMeta {
                name: name.clone(),
                data_type: dtype.clone(),
                is_primary_key: is_pk,
                fk_target_schema: fk.and_then(|f| f.ref_schema.clone()),
                fk_target_table: fk.map(|f| f.ref_table.clone()),
                fk_target_column: fk.map(|f| f.ref_column.clone()),
            }
        })
        .collect()
}
