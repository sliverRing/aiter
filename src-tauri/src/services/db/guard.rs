use crate::contracts::DbQueryRiskKind;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnsafeQueryFinding {
    pub kind: DbQueryRiskKind,
    pub preview_sql: String,
}

/// Split SQL text into statements while respecting quotes, dollar-quoted strings,
/// `--` line comments, `#` line comments, and `/* ... */` block comments.
#[must_use]
pub fn split_sql_statements(sql: &str) -> Vec<String> {
    let bytes = sql.as_bytes();
    let mut statements = Vec::new();
    let mut start = 0usize;
    let mut i = 0usize;
    let mut quote: Option<u8> = None;
    let mut in_line_comment = false;
    let mut in_block_comment = false;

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
        if let Some(q) = quote {
            if b == b'\\' && q != b'"' && i + 1 < bytes.len() {
                i += 2;
                continue;
            }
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

        if b == b'-' && bytes.get(i + 1) == Some(&b'-') {
            in_line_comment = true;
            i += 2;
            continue;
        }
        if b == b'#' {
            in_line_comment = true;
            i += 1;
            continue;
        }
        if b == b'/' && bytes.get(i + 1) == Some(&b'*') {
            in_block_comment = true;
            i += 2;
            continue;
        }
        if b == b'\'' || b == b'"' || b == b'`' {
            quote = Some(b);
            i += 1;
            continue;
        }
        if b == b';' {
            let slice = sql[start..i].trim();
            if !slice.is_empty() && !strip_sql_comments(slice).trim().is_empty() {
                statements.push(slice.to_string());
            }
            start = i + 1;
        }
        i += 1;
    }

    let tail = sql[start..].trim();
    if !tail.is_empty() && !strip_sql_comments(tail).trim().is_empty() {
        statements.push(tail.to_string());
    }
    statements
}

/// Remove comments and replace string literals with `' '` so keyword classification
/// cannot be fooled by strings or comments.
#[must_use]
pub fn strip_sql_comments_and_literals(sql: &str) -> String {
    let bytes = sql.as_bytes();
    let mut out = String::with_capacity(sql.len());
    let mut i = 0usize;
    let mut quote: Option<u8> = None;
    let mut in_line_comment = false;
    let mut in_block_comment = false;

    while i < bytes.len() {
        let b = bytes[i];
        if in_line_comment {
            if b == b'\n' {
                in_line_comment = false;
                out.push('\n');
            }
            i += 1;
            continue;
        }
        if in_block_comment {
            if b == b'*' && bytes.get(i + 1) == Some(&b'/') {
                in_block_comment = false;
                out.push(' ');
                i += 2;
            } else {
                i += 1;
            }
            continue;
        }
        if let Some(q) = quote {
            if b == b'\\' && i + 1 < bytes.len() {
                i += 2;
                continue;
            }
            if b == q {
                if bytes.get(i + 1) == Some(&q) {
                    i += 2;
                    continue;
                }
                quote = None;
                out.push(' ');
            }
            i += 1;
            continue;
        }

        if b == b'-' && bytes.get(i + 1) == Some(&b'-') {
            in_line_comment = true;
            i += 2;
            continue;
        }
        if b == b'#' {
            in_line_comment = true;
            i += 1;
            continue;
        }
        if b == b'/' && bytes.get(i + 1) == Some(&b'*') {
            in_block_comment = true;
            i += 2;
            continue;
        }
        if b == b'\'' || b == b'"' || b == b'`' {
            quote = Some(b);
            out.push(' ');
            i += 1;
            continue;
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

#[must_use]
pub fn strip_sql_comments(sql: &str) -> String {
    let bytes = sql.as_bytes();
    let mut out = String::with_capacity(sql.len());
    let mut i = 0usize;
    let mut quote: Option<u8> = None;
    let mut in_line_comment = false;
    let mut in_block_comment = false;

    while i < bytes.len() {
        let b = bytes[i];
        if in_line_comment {
            if b == b'\n' {
                in_line_comment = false;
                out.push('\n');
            }
            i += 1;
            continue;
        }
        if in_block_comment {
            if b == b'*' && bytes.get(i + 1) == Some(&b'/') {
                in_block_comment = false;
                out.push(' ');
                i += 2;
            } else {
                i += 1;
            }
            continue;
        }
        if let Some(q) = quote {
            if let Some(ch) = sql[i..].chars().next() {
                out.push(ch);
                i += ch.len_utf8();
                if b == q {
                    quote = None;
                }
            } else {
                break;
            }
            continue;
        }
        if b == b'-' && bytes.get(i + 1) == Some(&b'-') {
            in_line_comment = true;
            i += 2;
            continue;
        }
        if b == b'/' && bytes.get(i + 1) == Some(&b'*') {
            in_block_comment = true;
            i += 2;
            continue;
        }
        if b == b'\'' || b == b'"' || b == b'`' {
            quote = Some(b);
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

fn sql_tokens(sql: &str) -> Vec<String> {
    let clean = strip_sql_comments_and_literals(sql);
    clean
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_uppercase)
        .collect()
}

/// Returns true if any statement mutates data or schema, or starts a write transaction.
#[must_use]
pub fn is_write_sql(sql: &str) -> bool {
    for stmt in split_sql_statements(sql) {
        let tokens = sql_tokens(&stmt);
        let Some(first) = tokens.first().map(String::as_str) else {
            continue;
        };
        if matches!(
            first,
            "INSERT"
                | "UPDATE"
                | "DELETE"
                | "REPLACE"
                | "UPSERT"
                | "MERGE"
                | "DROP"
                | "ALTER"
                | "CREATE"
                | "TRUNCATE"
                | "GRANT"
                | "REVOKE"
                | "VACUUM"
                | "REINDEX"
                | "ANALYZE"
                | "ATTACH"
                | "DETACH"
                | "CALL"
                | "EXEC"
                | "EXECUTE"
                | "COPY"
                | "LOCK"
        ) {
            return true;
        }
        // CTE write (`WITH ... INSERT/UPDATE/DELETE`)
        if first == "WITH"
            && tokens.iter().any(|tok| {
                matches!(
                    tok.as_str(),
                    "INSERT" | "UPDATE" | "DELETE" | "MERGE" | "DROP" | "ALTER" | "TRUNCATE"
                )
            })
        {
            return true;
        }
        // `PRAGMA x = y` mutates SQLite pragma state
        if first == "PRAGMA" && strip_sql_comments_and_literals(&stmt).contains('=') {
            return true;
        }
        // `SET` can mutate session read-only settings on prod
        if first == "SET" {
            return true;
        }
    }
    false
}

/// Detects high-risk statements that require explicit preview confirmation in any env.
#[must_use]
pub fn detect_unsafe_query(sql: &str) -> Option<UnsafeQueryFinding> {
    for stmt in split_sql_statements(sql) {
        let tokens = sql_tokens(&stmt);
        let Some(first) = tokens.first().map(String::as_str) else {
            continue;
        };
        if first == "DROP" || first == "TRUNCATE" {
            return Some(UnsafeQueryFinding {
                kind: DbQueryRiskKind::DestructiveDdl,
                preview_sql: stmt,
            });
        }
        if first == "DELETE" && !tokens.iter().any(|t| t == "WHERE") {
            return Some(UnsafeQueryFinding {
                kind: DbQueryRiskKind::UnsafeDeleteWithoutWhere,
                preview_sql: stmt,
            });
        }
        if first == "UPDATE" && !tokens.iter().any(|t| t == "WHERE") {
            return Some(UnsafeQueryFinding {
                kind: DbQueryRiskKind::UnsafeUpdateWithoutWhere,
                preview_sql: stmt,
            });
        }
        if first == "WITH" {
            if tokens.iter().any(|t| t == "DELETE") && !tokens.iter().any(|t| t == "WHERE") {
                return Some(UnsafeQueryFinding {
                    kind: DbQueryRiskKind::UnsafeDeleteWithoutWhere,
                    preview_sql: stmt,
                });
            }
            if tokens.iter().any(|t| t == "UPDATE") && !tokens.iter().any(|t| t == "WHERE") {
                return Some(UnsafeQueryFinding {
                    kind: DbQueryRiskKind::UnsafeUpdateWithoutWhere,
                    preview_sql: stmt,
                });
            }
        }
    }
    None
}

/// Returns true if a Redis command mutates data, TTL, ACLs, or server state.
#[must_use]
pub fn is_redis_write_command(cmd_line: &str) -> bool {
    let mut parts = cmd_line.split_whitespace();
    let Some(first) = parts.next() else {
        return false;
    };
    let upper = first.to_ascii_uppercase();
    if upper == "FLUSHALL"
        || upper == "FLUSHDB"
        || upper.starts_with("SET")
        || upper.starts_with("DEL")
        || upper.starts_with("UNLINK")
        || upper.starts_with("EXPIRE")
        || upper.starts_with("PERSIST")
        || upper.starts_with("RENAME")
        || upper.starts_with("MSET")
        || upper.starts_with("INCR")
        || upper.starts_with("DECR")
        || upper.starts_with("APPEND")
        || upper.starts_with("HSET")
        || upper.starts_with("HDEL")
        || upper.starts_with("HINCR")
        || upper.starts_with("LPUSH")
        || upper.starts_with("RPUSH")
        || upper.starts_with("LPOP")
        || upper.starts_with("RPOP")
        || upper.starts_with("LSET")
        || upper.starts_with("LREM")
        || upper.starts_with("LTRIM")
        || upper.starts_with("SADD")
        || upper.starts_with("SREM")
        || upper.starts_with("SPOP")
        || upper.starts_with("ZADD")
        || upper.starts_with("ZREM")
        || upper.starts_with("ZINCRBY")
        || upper.starts_with("XADD")
        || upper.starts_with("XDEL")
    {
        return true;
    }
    matches!(
        upper.as_str(),
        "EVAL"
            | "EVALSHA"
            | "FUNCTION"
            | "FCALL"
            | "MIGRATE"
            | "RESTORE"
            | "MOVE"
            | "COPY"
            | "SWAPDB"
            | "SHUTDOWN"
            | "BGSAVE"
            | "BGREWRITEAOF"
            | "SAVE"
            | "SLAVEOF"
            | "REPLICAOF"
            | "ACL"
            | "CONFIG"
            | "FLUSH"
            | "SCRIPT"
            | "PEXPIRE"
            | "PEXPIREAT"
            | "GETDEL"
            | "GETSET"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_sql_respecting_quotes_and_comments() {
        let sql = r"
            -- leading comment; not a split
            SELECT 'a;b' AS txt FROM users;
            /* multi-line;
               comment */
            SELECT * FROM orders WHERE note = 'x''y;z';
        ";
        let stmts = split_sql_statements(sql);
        assert_eq!(stmts.len(), 2);
        assert!(stmts[0].contains("'a;b'"));
        assert!(stmts[1].contains("'x''y;z'"));
    }

    #[test]
    fn classifies_write_sql_and_allows_read_queries() {
        assert!(!is_write_sql(
            "SELECT * FROM users WHERE note = 'DELETE FROM users';"
        ));
        assert!(!is_write_sql(
            "-- UPDATE users SET name='x'\nSELECT count(*) FROM users;"
        ));
        assert!(!is_write_sql(
            "WITH cte AS (SELECT id FROM users) SELECT * FROM cte;"
        ));
        assert!(!is_write_sql("EXPLAIN SELECT * FROM users;"));
        assert!(!is_write_sql("PRAGMA table_info('users');"));

        assert!(is_write_sql("INSERT INTO users(name) VALUES ('a');"));
        assert!(is_write_sql("UPDATE users SET name='b' WHERE id=1;"));
        assert!(is_write_sql("DELETE FROM users WHERE id=1;"));
        assert!(is_write_sql(
            "WITH d AS (SELECT 1) DELETE FROM users WHERE id IN (SELECT * FROM d);"
        ));
        assert!(is_write_sql("DROP TABLE users;"));
        assert!(is_write_sql("PRAGMA query_only = OFF;"));
        assert!(is_write_sql("SET SESSION TRANSACTION READ WRITE;"));
    }

    #[test]
    fn detects_unsafe_delete_update_without_where_and_destructive_ddl() {
        assert_eq!(
            detect_unsafe_query("DELETE FROM users;").map(|f| f.kind),
            Some(DbQueryRiskKind::UnsafeDeleteWithoutWhere)
        );
        assert_eq!(
            detect_unsafe_query("UPDATE users SET active = 0;").map(|f| f.kind),
            Some(DbQueryRiskKind::UnsafeUpdateWithoutWhere)
        );
        assert_eq!(
            detect_unsafe_query("TRUNCATE TABLE audit_logs;").map(|f| f.kind),
            Some(DbQueryRiskKind::DestructiveDdl)
        );
        assert_eq!(
            detect_unsafe_query("DROP TABLE temp_cache;").map(|f| f.kind),
            Some(DbQueryRiskKind::DestructiveDdl)
        );

        assert_eq!(
            detect_unsafe_query("DELETE FROM users WHERE id = 10;"),
            None
        );
        assert_eq!(
            detect_unsafe_query("UPDATE users SET active = 0 WHERE id = 10;"),
            None
        );
        assert_eq!(
            detect_unsafe_query("SELECT * FROM users WHERE note = 'DELETE FROM users';"),
            None
        );
    }

    #[test]
    fn classifies_redis_write_vs_read_commands() {
        assert!(!is_redis_write_command("GET user:1"));
        assert!(!is_redis_write_command("HGETALL session:abc"));
        assert!(!is_redis_write_command("SCAN 0 MATCH user:* COUNT 100"));
        assert!(!is_redis_write_command("TTL session:abc"));

        assert!(is_redis_write_command("SET foo bar"));
        assert!(is_redis_write_command("del user:1"));
        assert!(is_redis_write_command("FLUSHDB"));
        assert!(is_redis_write_command("HSET user:1 name alice"));
        assert!(is_redis_write_command("EXPIRE foo 60"));
        assert!(is_redis_write_command(
            "EVAL \"return redis.call('SET','k','v')\" 0"
        ));
    }
}
