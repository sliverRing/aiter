use chrono::Utc;
use rusqlite::{params, Connection};
use uuid::Uuid;

use crate::contracts::{DbEngine, DbQueryHistoryEntry};
use crate::error::AppError;
use crate::services::history::db::{build_fts_query, map_sqlite_err};
use crate::services::history::redact::redact_secrets;

fn engine_to_str(engine: DbEngine) -> &'static str {
    match engine {
        DbEngine::Sqlite => "sqlite",
        DbEngine::Postgres => "postgres",
        DbEngine::Mysql => "mysql",
        DbEngine::Redis => "redis",
        DbEngine::Mongodb => "mongodb",
        DbEngine::Duckdb => "duckdb",
        DbEngine::Clickhouse => "clickhouse",
        DbEngine::Mssql => "mssql",
    }
}

fn str_to_engine(raw: &str) -> DbEngine {
    match raw {
        "postgres" => DbEngine::Postgres,
        "mysql" => DbEngine::Mysql,
        "redis" => DbEngine::Redis,
        "mongodb" => DbEngine::Mongodb,
        "duckdb" => DbEngine::Duckdb,
        "clickhouse" => DbEngine::Clickhouse,
        "mssql" => DbEngine::Mssql,
        _ => DbEngine::Sqlite,
    }
}

#[allow(clippy::too_many_arguments)]
pub fn record_db_query(
    conn: &Connection,
    connection_id: &str,
    connection_name: &str,
    engine: DbEngine,
    sql_text: &str,
    elapsed_ms: u64,
    row_count: u64,
    error_message: Option<&str>,
) -> Result<Option<DbQueryHistoryEntry>, AppError> {
    let trimmed = sql_text.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let clean = redact_secrets(trimmed);
    let clean_err = error_message.map(redact_secrets);
    let id = format!("dbq-{}", Uuid::new_v4().simple());
    let created_at = Utc::now().to_rfc3339();
    let eng_str = engine_to_str(engine);
    conn.execute(
        "INSERT INTO db_query_history
         (id, connection_id, connection_name, engine, sql_text, elapsed_ms, row_count, favorite, error_message, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?9)",
        params![
            &id,
            connection_id,
            connection_name,
            eng_str,
            &clean,
            i64::try_from(elapsed_ms).unwrap_or(0),
            i64::try_from(row_count).unwrap_or(0),
            clean_err.as_deref(),
            &created_at
        ],
    )
    .map_err(|e| map_sqlite_err(&e))?;
    conn.execute(
        "INSERT INTO db_query_history_fts (id, sql_text, connection_name) VALUES (?1, ?2, ?3)",
        params![&id, &clean, connection_name],
    )
    .map_err(|e| map_sqlite_err(&e))?;
    let _ = conn.execute(
        "DELETE FROM db_query_history_fts WHERE id IN (
            SELECT id FROM db_query_history
            WHERE favorite = 0
            ORDER BY created_at DESC
            LIMIT -1 OFFSET 5000
        )",
        [],
    );
    let _ = conn.execute(
        "DELETE FROM db_query_history WHERE id IN (
            SELECT id FROM db_query_history
            WHERE favorite = 0
            ORDER BY created_at DESC
            LIMIT -1 OFFSET 5000
        )",
        [],
    );

    Ok(Some(DbQueryHistoryEntry {
        id,
        connection_id: connection_id.to_string(),
        connection_name: connection_name.to_string(),
        engine,
        sql_text: clean,
        elapsed_ms,
        row_count,
        favorite: false,
        error_message: clean_err,
        created_at,
    }))
}

pub fn search_db_queries(
    conn: &Connection,
    query: &str,
    connection_id: Option<&str>,
    favorites_only: bool,
    limit: u32,
) -> Result<Vec<DbQueryHistoryEntry>, AppError> {
    let lim = i64::from(limit.clamp(1, 200));
    let mut out = Vec::new();
    let fav_clause = if favorites_only {
        " AND h.favorite = 1"
    } else {
        ""
    };
    let conn_clause = if connection_id.is_some_and(|c| !c.trim().is_empty()) {
        " AND h.connection_id = ?1"
    } else {
        ""
    };

    if let Some(fts) = build_fts_query(query) {
        let sql = format!(
            "SELECT h.id, h.connection_id, h.connection_name, h.engine, h.sql_text,
                    h.elapsed_ms, h.row_count, h.favorite, h.error_message, h.created_at
             FROM db_query_history_fts f
             JOIN db_query_history h ON h.id = f.id
             WHERE db_query_history_fts MATCH ?2{conn_clause}{fav_clause}
             ORDER BY h.favorite DESC, h.created_at DESC
             LIMIT ?3"
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| map_sqlite_err(&e))?;
        let cid_bind = connection_id.unwrap_or("");
        let mut rows = stmt
            .query(params![cid_bind, fts, lim])
            .map_err(|e| map_sqlite_err(&e))?;
        while let Some(r) = rows.next().map_err(|e| map_sqlite_err(&e))? {
            out.push(map_row(r)?);
        }
    } else {
        let sql = format!(
            "SELECT h.id, h.connection_id, h.connection_name, h.engine, h.sql_text,
                    h.elapsed_ms, h.row_count, h.favorite, h.error_message, h.created_at
             FROM db_query_history h
             WHERE 1=1{conn_clause}{fav_clause}
             ORDER BY h.favorite DESC, h.created_at DESC
             LIMIT ?2"
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| map_sqlite_err(&e))?;
        let cid_bind = connection_id.unwrap_or("");
        let mut rows = stmt
            .query(params![cid_bind, lim])
            .map_err(|e| map_sqlite_err(&e))?;
        while let Some(r) = rows.next().map_err(|e| map_sqlite_err(&e))? {
            out.push(map_row(r)?);
        }
    }
    Ok(out)
}

pub fn toggle_favorite_db_query(conn: &Connection, id: &str) -> Result<bool, AppError> {
    conn.execute(
        "UPDATE db_query_history SET favorite = CASE WHEN favorite = 0 THEN 1 ELSE 0 END WHERE id = ?1",
        params![id],
    )
    .map_err(|e| map_sqlite_err(&e))?;
    let fav: i64 = conn
        .query_row(
            "SELECT favorite FROM db_query_history WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .unwrap_or(0);
    Ok(fav != 0)
}

pub fn delete_db_query(conn: &Connection, id: &str) -> Result<(), AppError> {
    conn.execute("DELETE FROM db_query_history WHERE id = ?1", params![id])
        .map_err(|e| map_sqlite_err(&e))?;
    conn.execute(
        "DELETE FROM db_query_history_fts WHERE id = ?1",
        params![id],
    )
    .map_err(|e| map_sqlite_err(&e))?;
    Ok(())
}

fn map_row(r: &rusqlite::Row<'_>) -> Result<DbQueryHistoryEntry, AppError> {
    let eng_raw: String = r.get(3).map_err(|e| map_sqlite_err(&e))?;
    let elapsed_i: i64 = r.get(5).map_err(|e| map_sqlite_err(&e))?;
    let rows_i: i64 = r.get(6).map_err(|e| map_sqlite_err(&e))?;
    let fav_i: i64 = r.get(7).map_err(|e| map_sqlite_err(&e))?;
    Ok(DbQueryHistoryEntry {
        id: r.get(0).map_err(|e| map_sqlite_err(&e))?,
        connection_id: r.get(1).map_err(|e| map_sqlite_err(&e))?,
        connection_name: r.get(2).map_err(|e| map_sqlite_err(&e))?,
        engine: str_to_engine(&eng_raw),
        sql_text: r.get(4).map_err(|e| map_sqlite_err(&e))?,
        elapsed_ms: u64::try_from(elapsed_i).unwrap_or(0),
        row_count: u64::try_from(rows_i).unwrap_or(0),
        favorite: fav_i != 0,
        error_message: r.get(8).map_err(|e| map_sqlite_err(&e))?,
        created_at: r.get(9).map_err(|e| map_sqlite_err(&e))?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::history::db::open_history_db;

    #[test]
    fn record_db_query_redacts_secrets_before_persisting() -> Result<(), AppError> {
        let dir = std::env::temp_dir().join(format!("aiter-dbh-{}", Uuid::new_v4().simple()));
        let db_path = dir.join("history.db");
        let conn = open_history_db(&db_path)?;
        let entry = record_db_query(
            &conn,
            "c1",
            "local",
            DbEngine::Postgres,
            "CREATE USER svc WITH PASSWORD 's3cr3t_pw'; -- postgres://u:pass@host/db",
            12,
            1,
            Some("TOKEN=tok_12345"),
        )?;
        let _ = std::fs::remove_dir_all(&dir);
        if let Some(rec) = entry {
            assert!(!rec.sql_text.contains("pass@host"));
            assert!(rec.sql_text.contains("[REDACTED]@host"));
            assert!(!rec.error_message.unwrap_or_default().contains("tok_12345"));
        }
        Ok(())
    }
}
