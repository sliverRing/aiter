use std::collections::HashMap;
use std::error::Error as StdError;

use crate::contracts::{
    CellMutation, DbCellType, DbCellValue, DbEngine, DbFilterCondition, DbFilterOp, DbMutationKind,
    DbTableMeta, QueryColumnMeta,
};
use crate::error::{AppError, ErrorCode};

#[must_use]
pub fn format_std_error_chain(err: &dyn StdError) -> String {
    let mut parts: Vec<String> = Vec::new();
    let first = err.to_string();
    if !first.trim().is_empty() {
        parts.push(first);
    }
    let mut cur = err.source();
    while let Some(src) = cur {
        let msg = src.to_string();
        if !msg.trim().is_empty() && !parts.iter().any(|p| p == &msg || p.contains(&msg)) {
            parts.push(msg);
        }
        cur = src.source();
    }
    if parts.is_empty() {
        "Unknown error".to_string()
    } else {
        parts.join(": ")
    }
}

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
pub fn format_string_literal_for_dialect(raw: &str, dialect: SqlDialect) -> String {
    match dialect {
        SqlDialect::Mysql => {
            let escaped = raw.replace('\\', "\\\\").replace('\'', "''");
            format!("'{escaped}'")
        }
        SqlDialect::Postgres | SqlDialect::Sqlite => {
            format!("'{}'", raw.replace('\'', "''"))
        }
    }
}

#[must_use]
pub fn format_sql_literal_for_dialect(cell: &DbCellValue, dialect: SqlDialect) -> String {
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
            let trimmed = text.trim();
            if trimmed.parse::<f64>().is_ok_and(f64::is_finite) {
                trimmed.to_string()
            } else {
                format_string_literal_for_dialect(text, dialect)
            }
        }
        _ => format_string_literal_for_dialect(text, dialect),
    }
}

#[must_use]
pub fn format_sql_literal(cell: &DbCellValue) -> String {
    format_sql_literal_for_dialect(cell, SqlDialect::Postgres)
}

#[derive(Debug, Clone)]
pub struct SqlFilterParam {
    pub column: String,
    pub value: String,
    pub force_text: bool,
}

fn next_placeholder(dialect: SqlDialect, idx: usize) -> String {
    match dialect {
        SqlDialect::Postgres => format!("${}", idx + 1),
        SqlDialect::Mysql | SqlDialect::Sqlite => "?".to_string(),
    }
}

pub fn build_parameterized_mutation(
    mutation: &CellMutation,
    dialect: SqlDialect,
) -> Result<(String, Vec<(String, DbCellValue)>), AppError> {
    if let Some(sc) = mutation
        .schema
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        validate_identifier(sc, "schema")?;
    }
    validate_identifier(&mutation.table, "table")?;
    let target = qualify_table(mutation.schema.as_deref(), &mutation.table, dialect);
    let mut params: Vec<(String, DbCellValue)> = Vec::new();

    match mutation.kind {
        DbMutationKind::Insert => {
            let mut cols: Vec<(&String, &DbCellValue)> = mutation.values.iter().collect();
            cols.sort_by(|a, b| a.0.cmp(b.0));
            for (k, _) in &cols {
                validate_identifier(k, "column")?;
            }
            if cols.is_empty() {
                return Ok((format!("INSERT INTO {target} DEFAULT VALUES"), params));
            }
            let col_sql = cols
                .iter()
                .map(|(k, _)| quote_ident(k, dialect))
                .collect::<Vec<_>>()
                .join(", ");
            let mut val_parts = Vec::with_capacity(cols.len());
            for (k, v) in cols {
                if v.is_null || v.cell_type == DbCellType::Null {
                    val_parts.push("NULL".to_string());
                } else {
                    val_parts.push(next_placeholder(dialect, params.len()));
                    params.push((k.clone(), v.clone()));
                }
            }
            Ok((
                format!(
                    "INSERT INTO {target} ({col_sql}) VALUES ({})",
                    val_parts.join(", ")
                ),
                params,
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
            for (k, _) in &vals {
                validate_identifier(k, "column")?;
            }
            let set_sql = vals
                .into_iter()
                .map(|(k, v)| {
                    let qk = quote_ident(k, dialect);
                    if v.is_null || v.cell_type == DbCellType::Null {
                        format!("{qk} = NULL")
                    } else {
                        let ph = next_placeholder(dialect, params.len());
                        params.push((k.clone(), v.clone()));
                        format!("{qk} = {ph}")
                    }
                })
                .collect::<Vec<_>>()
                .join(", ");
            let where_sql =
                build_parameterized_pk_where(&mutation.primary_keys, dialect, &mut params)?;
            Ok((
                format!("UPDATE {target} SET {set_sql} WHERE {where_sql}"),
                params,
            ))
        }
        DbMutationKind::Delete => {
            let where_sql =
                build_parameterized_pk_where(&mutation.primary_keys, dialect, &mut params)?;
            Ok((format!("DELETE FROM {target} WHERE {where_sql}"), params))
        }
    }
}

fn build_parameterized_pk_where<S: std::hash::BuildHasher>(
    pks: &HashMap<String, DbCellValue, S>,
    dialect: SqlDialect,
    params: &mut Vec<(String, DbCellValue)>,
) -> Result<String, AppError> {
    if pks.is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Row mutation requires primary key values",
        ));
    }
    let mut keys: Vec<(&String, &DbCellValue)> = pks.iter().collect();
    keys.sort_by(|a, b| a.0.cmp(b.0));
    let mut parts = Vec::with_capacity(keys.len());
    for (k, v) in keys {
        validate_identifier(k, "primary key column")?;
        let qk = quote_ident(k, dialect);
        if v.is_null || v.cell_type == DbCellType::Null {
            parts.push(format!("{qk} IS NULL"));
        } else {
            let ph = next_placeholder(dialect, params.len());
            params.push((k.clone(), v.clone()));
            parts.push(format!("{qk} = {ph}"));
        }
    }
    Ok(parts.join(" AND "))
}

pub fn build_mutation_sql_preview(
    mutation: &CellMutation,
    dialect: SqlDialect,
) -> Result<String, AppError> {
    if let Some(sc) = mutation
        .schema
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        validate_identifier(sc, "schema")?;
    }
    validate_identifier(&mutation.table, "table")?;
    let target = qualify_table(mutation.schema.as_deref(), &mutation.table, dialect);
    match mutation.kind {
        DbMutationKind::Insert => {
            let mut cols: Vec<(&String, &DbCellValue)> = mutation.values.iter().collect();
            cols.sort_by(|a, b| a.0.cmp(b.0));
            for (k, _) in &cols {
                validate_identifier(k, "column")?;
            }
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
                .map(|(_, v)| format_sql_literal_for_dialect(v, dialect))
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
            for (k, _) in &vals {
                validate_identifier(k, "column")?;
            }
            let set_clause = vals
                .iter()
                .map(|(k, v)| {
                    format!(
                        "{} = {}",
                        quote_ident(k, dialect),
                        format_sql_literal_for_dialect(v, dialect)
                    )
                })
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
    let mut parts = Vec::with_capacity(keys.len());
    for (k, v) in keys {
        validate_identifier(k, "primary key column")?;
        let qk = quote_ident(k, dialect);
        if v.is_null {
            parts.push(format!("{qk} IS NULL"));
        } else {
            parts.push(format!(
                "{qk} = {}",
                format_sql_literal_for_dialect(v, dialect)
            ));
        }
    }
    Ok(parts.join(" AND "))
}

pub fn build_parameterized_filter_where(
    filters: &[DbFilterCondition],
    dialect: SqlDialect,
) -> Result<(Option<String>, Vec<SqlFilterParam>), AppError> {
    if filters.is_empty() {
        return Ok((None, Vec::new()));
    }
    let mut clauses = Vec::with_capacity(filters.len());
    let mut params = Vec::new();
    for f in filters {
        validate_identifier(&f.column, "column")?;
        let col = quote_ident(&f.column, dialect);
        let cast_col = match dialect {
            SqlDialect::Postgres | SqlDialect::Sqlite => format!("CAST({col} AS TEXT)"),
            SqlDialect::Mysql => format!("CAST({col} AS CHAR)"),
        };
        let clause = match f.op {
            DbFilterOp::IsNull => format!("{col} IS NULL"),
            DbFilterOp::IsNotNull => format!("{col} IS NOT NULL"),
            DbFilterOp::Eq
            | DbFilterOp::Neq
            | DbFilterOp::Gt
            | DbFilterOp::Gte
            | DbFilterOp::Lt
            | DbFilterOp::Lte => {
                let op = match f.op {
                    DbFilterOp::Neq => "<>",
                    DbFilterOp::Gt => ">",
                    DbFilterOp::Gte => ">=",
                    DbFilterOp::Lt => "<",
                    DbFilterOp::Lte => "<=",
                    _ => "=",
                };
                let ph = next_placeholder(dialect, params.len());
                params.push(SqlFilterParam {
                    column: f.column.clone(),
                    value: f.value.clone(),
                    force_text: dialect == SqlDialect::Postgres,
                });
                if dialect == SqlDialect::Postgres {
                    format!("{cast_col} {op} {ph}")
                } else {
                    format!("{col} {op} {ph}")
                }
            }
            DbFilterOp::Contains => {
                let ph = next_placeholder(dialect, params.len());
                params.push(SqlFilterParam {
                    column: f.column.clone(),
                    value: format!("%{}%", f.value),
                    force_text: true,
                });
                match dialect {
                    SqlDialect::Postgres => format!("{cast_col} ILIKE {ph}"),
                    SqlDialect::Mysql | SqlDialect::Sqlite => format!("{cast_col} LIKE {ph}"),
                }
            }
            DbFilterOp::In => {
                let items: Vec<String> = f
                    .value
                    .split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .collect();
                if items.is_empty() {
                    "1 = 0".to_string()
                } else {
                    let mut phs = Vec::with_capacity(items.len());
                    for item in items {
                        phs.push(next_placeholder(dialect, params.len()));
                        params.push(SqlFilterParam {
                            column: f.column.clone(),
                            value: item,
                            force_text: dialect == SqlDialect::Postgres,
                        });
                    }
                    if dialect == SqlDialect::Postgres {
                        format!("{cast_col} IN ({})", phs.join(", "))
                    } else {
                        format!("{col} IN ({})", phs.join(", "))
                    }
                }
            }
        };
        clauses.push(clause);
    }
    Ok((Some(clauses.join(" AND ")), params))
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
        let lit = format_string_literal_for_dialect(&f.value, dialect);
        let clause = match f.op {
            DbFilterOp::IsNull => format!("{col} IS NULL"),
            DbFilterOp::IsNotNull => format!("{col} IS NOT NULL"),
            DbFilterOp::Eq => format!("{col} = {lit}"),
            DbFilterOp::Neq => format!("{col} <> {lit}"),
            DbFilterOp::Gt => format!("{col} > {lit}"),
            DbFilterOp::Gte => format!("{col} >= {lit}"),
            DbFilterOp::Lt => format!("{col} < {lit}"),
            DbFilterOp::Lte => format!("{col} <= {lit}"),
            DbFilterOp::Contains => {
                let pat = format_string_literal_for_dialect(&format!("%{}%", f.value), dialect);
                match dialect {
                    SqlDialect::Postgres => format!("CAST({col} AS TEXT) ILIKE {pat}"),
                    SqlDialect::Mysql => format!("CAST({col} AS CHAR) LIKE {pat}"),
                    SqlDialect::Sqlite => format!("CAST({col} AS TEXT) LIKE {pat}"),
                }
            }
            DbFilterOp::In => {
                let items = f
                    .value
                    .split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| format_string_literal_for_dialect(s, dialect))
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
            let col_meta = table_meta.and_then(|tm| tm.columns.iter().find(|c| c.name == *name));
            let is_pk = col_meta.is_some_and(|c| c.is_primary_key);
            let fk =
                table_meta.and_then(|tm| tm.foreign_keys.iter().find(|fk| fk.column_name == *name));
            QueryColumnMeta {
                name: name.clone(),
                data_type: col_meta.map_or_else(|| dtype.clone(), |c| c.data_type.clone()),
                is_primary_key: is_pk,
                fk_target_schema: fk.and_then(|f| f.ref_schema.clone()),
                fk_target_table: fk.map(|f| f.ref_table.clone()),
                fk_target_column: fk.map(|f| f.ref_column.clone()),
                nullable: col_meta.map(|c| c.nullable),
                comment: col_meta.and_then(|c| c.comment.clone()),
            }
        })
        .collect()
}

#[must_use]
pub fn build_empty_result_set(
    elapsed_ms: u64,
    total_rows: Option<u64>,
    source_schema: Option<&str>,
    source_table: Option<&str>,
) -> crate::contracts::QueryResultSet {
    crate::contracts::QueryResultSet {
        columns: Vec::new(),
        rows: Vec::new(),
        affected_rows: 0,
        total_rows,
        truncated: false,
        elapsed_ms,
        source_table: source_table.map(ToString::to_string),
        source_schema: source_schema.map(ToString::to_string),
    }
}

pub fn build_table_order_clause(
    sort: Option<&crate::contracts::DbSortSpec>,
    dialect: SqlDialect,
) -> Result<String, AppError> {
    let Some(sort_spec) = sort else {
        return Ok(String::new());
    };
    validate_identifier(&sort_spec.column, "sort column")?;
    let dir = if sort_spec.descending { "DESC" } else { "ASC" };
    Ok(format!(
        " ORDER BY {} {dir}",
        quote_ident(&sort_spec.column, dialect)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contracts::{
        CellMutation, DbCellType, DbCellValue, DbFilterCondition, DbFilterOp, DbMutationKind,
    };

    #[test]
    fn dialect_literals_escape_mysql_backslashes_and_reject_non_finite_numbers() {
        let mysql_s = format_string_literal_for_dialect(r"a\'b\n", SqlDialect::Mysql);
        assert_eq!(mysql_s, r"'a\\''b\\n'");

        let pg_s = format_string_literal_for_dialect(r"a\'b", SqlDialect::Postgres);
        assert_eq!(pg_s, r"'a\''b'");

        let nan_cell = DbCellValue {
            cell_type: DbCellType::Float,
            text: Some("NaN".to_string()),
            is_null: false,
        };
        assert_eq!(
            format_sql_literal_for_dialect(&nan_cell, SqlDialect::Postgres),
            "'NaN'"
        );
        let inf_cell = DbCellValue {
            cell_type: DbCellType::Float,
            text: Some("inf".to_string()),
            is_null: false,
        };
        assert_eq!(
            format_sql_literal_for_dialect(&inf_cell, SqlDialect::Mysql),
            "'inf'"
        );
        let ok_num = DbCellValue {
            cell_type: DbCellType::Float,
            text: Some("42.5".to_string()),
            is_null: false,
        };
        assert_eq!(
            format_sql_literal_for_dialect(&ok_num, SqlDialect::Postgres),
            "42.5"
        );
    }

    #[test]
    fn parameterized_filters_and_mutations_bind_values_cleanly() -> Result<(), AppError> {
        let filters = vec![
            DbFilterCondition {
                column: "age".to_string(),
                op: DbFilterOp::Gte,
                value: "18".to_string(),
            },
            DbFilterCondition {
                column: "deleted_at".to_string(),
                op: DbFilterOp::IsNull,
                value: String::new(),
            },
        ];
        let (where_sql, params) = build_parameterized_filter_where(&filters, SqlDialect::Postgres)?;
        assert_eq!(
            where_sql,
            Some("CAST(\"age\" AS TEXT) >= $1 AND \"deleted_at\" IS NULL".to_string())
        );
        assert_eq!(params.len(), 1);

        let mut values = std::collections::HashMap::new();
        values.insert(
            "name".to_string(),
            DbCellValue {
                cell_type: DbCellType::Text,
                text: Some("Alice".to_string()),
                is_null: false,
            },
        );
        let mut pks = std::collections::HashMap::new();
        pks.insert(
            "id".to_string(),
            DbCellValue {
                cell_type: DbCellType::Int,
                text: Some("1".to_string()),
                is_null: false,
            },
        );
        let (sql, mparams) = build_parameterized_mutation(
            &CellMutation {
                kind: DbMutationKind::Update,
                schema: Some("public".to_string()),
                table: "users".to_string(),
                primary_keys: pks,
                values,
            },
            SqlDialect::Mysql,
        )?;
        assert_eq!(sql, "UPDATE `public`.`users` SET `name` = ? WHERE `id` = ?");
        assert_eq!(mparams.len(), 2);
        Ok(())
    }
}
