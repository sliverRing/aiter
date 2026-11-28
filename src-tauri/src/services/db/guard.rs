use crate::contracts::{DbEngine, DbQueryRiskKind};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnsafeQueryFinding {
    pub kind: DbQueryRiskKind,
    pub preview_sql: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SqlDialect {
    Generic,
    Postgres,
    Mysql,
    Sqlite,
}

impl From<DbEngine> for SqlDialect {
    fn from(engine: DbEngine) -> Self {
        match engine {
            DbEngine::Postgres => Self::Postgres,
            DbEngine::Mysql => Self::Mysql,
            DbEngine::Sqlite | DbEngine::Duckdb => Self::Sqlite,
            _ => Self::Generic,
        }
    }
}

fn match_dollar_quote_tag(bytes: &[u8], pos: usize) -> Option<&[u8]> {
    if bytes.get(pos) != Some(&b'$') {
        return None;
    }
    let next = *bytes.get(pos + 1)?;
    if next == b'$' {
        return Some(&bytes[pos..=pos + 1]);
    }
    if !(next.is_ascii_alphabetic() || next == b'_') {
        return None;
    }
    let mut j = pos + 2;
    while j < bytes.len() {
        let ch = bytes[j];
        if ch == b'$' {
            return Some(&bytes[pos..=j]);
        }
        if ch.is_ascii_alphanumeric() || ch == b'_' {
            j += 1;
            continue;
        }
        return None;
    }
    None
}

fn is_pg_escaped_string_prefix(bytes: &[u8], pos: usize) -> bool {
    if pos == 0 || bytes.get(pos) != Some(&b'\'') {
        return false;
    }
    let prev = bytes[pos - 1];
    if prev != b'E' && prev != b'e' {
        return false;
    }
    pos == 1 || !(bytes[pos - 2].is_ascii_alphanumeric() || bytes[pos - 2] == b'_')
}

fn mysql_conditional_prefix_len(bytes: &[u8], pos: usize) -> Option<usize> {
    if bytes.get(pos) != Some(&b'/') || bytes.get(pos + 1) != Some(&b'*') {
        return None;
    }
    let bang_idx = if bytes.get(pos + 2) == Some(&b'!') {
        pos + 2
    } else if matches!(bytes.get(pos + 2), Some(b'M' | b'm')) && bytes.get(pos + 3) == Some(&b'!') {
        pos + 3
    } else {
        return None;
    };
    let mut cur = bang_idx + 1;
    let max_digits_end = (cur + 6).min(bytes.len());
    while cur < max_digits_end && bytes[cur].is_ascii_digit() {
        cur += 1;
    }
    Some(cur - pos)
}

fn has_mysql_conditional_comment(sql: &str, _dialect: SqlDialect) -> bool {
    let bytes = sql.as_bytes();
    let mut i = 0usize;
    let mut quote: Option<(u8, bool)> = None;
    let mut dollar_tag: Option<&[u8]> = None;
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
        if let Some(tag) = dollar_tag {
            if bytes[i..].starts_with(tag) {
                i += tag.len();
                dollar_tag = None;
                continue;
            }
            i += 1;
            continue;
        }
        if let Some((q, esc)) = quote {
            if esc && b == b'\\' && i + 1 < bytes.len() {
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
            if mysql_conditional_prefix_len(bytes, i).is_some() {
                return true;
            }
            in_block_comment = true;
            i += 2;
            continue;
        }
        if let Some(tag) = match_dollar_quote_tag(bytes, i) {
            dollar_tag = Some(tag);
            i += tag.len();
            continue;
        }
        if b == b'\'' || b == b'"' || b == b'`' {
            let esc = b == b'\'' && is_pg_escaped_string_prefix(bytes, i);
            quote = Some((b, esc));
            i += 1;
            continue;
        }
        i += 1;
    }
    false
}

/// Split SQL text into statements while respecting dialect quotes, dollar-quoted strings,
/// `--` line comments, `#` line comments, and `/* ... */` block comments.
#[must_use]
pub fn split_sql_statements(sql: &str) -> Vec<String> {
    split_sql_statements_dialect(sql, SqlDialect::Generic)
}

#[must_use]
pub fn split_sql_statements_for_engine(sql: &str, engine: DbEngine) -> Vec<String> {
    split_sql_statements_dialect(sql, SqlDialect::from(engine))
}

#[allow(clippy::too_many_lines)]
fn split_sql_statements_dialect(sql: &str, dialect: SqlDialect) -> Vec<String> {
    let bytes = sql.as_bytes();
    let mut statements = Vec::new();
    let mut start = 0usize;
    let mut i = 0usize;
    let mut quote: Option<(u8, bool)> = None;
    let mut dollar_tag: Option<&[u8]> = None;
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
        if let Some(tag) = dollar_tag {
            if bytes[i..].starts_with(tag) {
                i += tag.len();
                dollar_tag = None;
                continue;
            }
            i += 1;
            continue;
        }
        if let Some((q, esc)) = quote {
            if esc && b == b'\\' && i + 1 < bytes.len() {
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
            if let Some(prefix_len) = mysql_conditional_prefix_len(bytes, i)
                .filter(|_| matches!(dialect, SqlDialect::Mysql | SqlDialect::Generic))
            {
                i += prefix_len;
                continue;
            }
            in_block_comment = true;
            i += 2;
            continue;
        }
        if matches!(dialect, SqlDialect::Mysql | SqlDialect::Generic)
            && b == b'*'
            && bytes.get(i + 1) == Some(&b'/')
        {
            i += 2;
            continue;
        }
        if let Some(tag) = match_dollar_quote_tag(bytes, i) {
            dollar_tag = Some(tag);
            i += tag.len();
            continue;
        }
        if b == b'\'' || b == b'"' || b == b'`' {
            let esc = b == b'\'' && is_pg_escaped_string_prefix(bytes, i);
            quote = Some((b, esc));
            i += 1;
            continue;
        }
        if b == b';' {
            let slice = sql[start..i].trim();
            if !slice.is_empty()
                && !strip_sql_comments_and_literals_dialect(slice, dialect)
                    .trim()
                    .is_empty()
            {
                statements.push(slice.to_string());
            }
            start = i + 1;
        }
        i += 1;
    }

    let tail = sql[start..].trim();
    if !tail.is_empty()
        && !strip_sql_comments_and_literals_dialect(tail, dialect)
            .trim()
            .is_empty()
    {
        statements.push(tail.to_string());
    }
    statements
}

/// Remove comments and replace string literals with `' '` so keyword classification
/// cannot be fooled by strings or comments.
#[must_use]
pub fn strip_sql_comments_and_literals(sql: &str) -> String {
    strip_sql_comments_and_literals_dialect(sql, SqlDialect::Generic)
}

#[must_use]
pub fn strip_sql_comments_and_literals_for_engine(sql: &str, engine: DbEngine) -> String {
    strip_sql_comments_and_literals_dialect(sql, SqlDialect::from(engine))
}

struct SqlStripState<'a> {
    quote: Option<(u8, bool)>,
    dollar_tag: Option<&'a [u8]>,
    in_line_comment: bool,
    in_block_comment: bool,
    mysql_cond_depth: usize,
}

fn step_active_sql_state(
    bytes: &[u8],
    i: &mut usize,
    out: &mut String,
    st: &mut SqlStripState<'_>,
) -> bool {
    let b = bytes[*i];
    if st.in_line_comment {
        if b == b'\n' {
            st.in_line_comment = false;
            out.push('\n');
        }
        *i += 1;
        return true;
    }
    if st.in_block_comment {
        if b == b'*' && bytes.get(*i + 1) == Some(&b'/') {
            st.in_block_comment = false;
            out.push(' ');
            *i += 2;
        } else {
            *i += 1;
        }
        return true;
    }
    if let Some(tag) = st.dollar_tag {
        if bytes[*i..].starts_with(tag) {
            *i += tag.len();
            st.dollar_tag = None;
            out.push(' ');
        } else {
            *i += 1;
        }
        return true;
    }
    if let Some((q, esc)) = st.quote {
        if esc && b == b'\\' && *i + 1 < bytes.len() {
            *i += 2;
            return true;
        }
        if b == q {
            if bytes.get(*i + 1) == Some(&q) {
                *i += 2;
                return true;
            }
            st.quote = None;
            out.push(' ');
        }
        *i += 1;
        return true;
    }
    false
}

fn strip_sql_comments_and_literals_dialect(sql: &str, dialect: SqlDialect) -> String {
    let bytes = sql.as_bytes();
    let mut out = String::with_capacity(sql.len());
    let mut i = 0usize;
    let mut st = SqlStripState {
        quote: None,
        dollar_tag: None,
        in_line_comment: false,
        in_block_comment: false,
        mysql_cond_depth: 0,
    };

    while i < bytes.len() {
        if step_active_sql_state(bytes, &mut i, &mut out, &mut st) {
            continue;
        }
        let b = bytes[i];
        if st.mysql_cond_depth > 0 && b == b'*' && bytes.get(i + 1) == Some(&b'/') {
            st.mysql_cond_depth -= 1;
            out.push(' ');
            i += 2;
            continue;
        }
        if (b == b'-' && bytes.get(i + 1) == Some(&b'-')) || b == b'#' {
            st.in_line_comment = true;
            i += if b == b'#' { 1 } else { 2 };
            continue;
        }
        if b == b'/' && bytes.get(i + 1) == Some(&b'*') {
            if let Some(prefix_len) = mysql_conditional_prefix_len(bytes, i)
                .filter(|_| matches!(dialect, SqlDialect::Mysql | SqlDialect::Generic))
            {
                st.mysql_cond_depth += 1;
                i += prefix_len;
            } else {
                st.in_block_comment = true;
                i += 2;
            }
            out.push(' ');
            continue;
        }
        if let Some(tag) = match_dollar_quote_tag(bytes, i) {
            st.dollar_tag = Some(tag);
            out.push(' ');
            i += tag.len();
            continue;
        }
        if b == b'\'' || b == b'"' || b == b'`' {
            let esc = b == b'\'' && is_pg_escaped_string_prefix(bytes, i);
            st.quote = Some((b, esc));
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
    let mut dollar_tag: Option<&[u8]> = None;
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
        if let Some(tag) = dollar_tag {
            if bytes[i..].starts_with(tag) {
                out.push_str(&String::from_utf8_lossy(tag));
                i += tag.len();
                dollar_tag = None;
                continue;
            }
            if let Some(ch) = sql[i..].chars().next() {
                out.push(ch);
                i += ch.len_utf8();
            } else {
                break;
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
        if let Some(tag) = match_dollar_quote_tag(bytes, i) {
            dollar_tag = Some(tag);
            out.push_str(&String::from_utf8_lossy(tag));
            i += tag.len();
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

fn sql_tokens_dialect(sql: &str, dialect: SqlDialect) -> Vec<String> {
    let clean = strip_sql_comments_and_literals_dialect(sql, dialect);
    clean
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_uppercase)
        .collect()
}

fn contains_write_keyword(tokens: &[String]) -> bool {
    tokens.iter().any(|tok| {
        matches!(
            tok.as_str(),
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
                | "ATTACH"
                | "DETACH"
                | "CALL"
                | "DO"
                | "EXEC"
                | "EXECUTE"
                | "COPY"
                | "INSTALL"
                | "LOAD"
                | "EXPORT"
                | "IMPORT"
                | "OPTIMIZE"
                | "KILL"
                | "SYSTEM"
                | "LOCK"
                | "OUTFILE"
                | "DUMPFILE"
        )
    })
}

fn is_read_only_statement(stmt: &str, dialect: SqlDialect) -> bool {
    let tokens = sql_tokens_dialect(stmt, dialect);
    let Some(first) = tokens.first().map(String::as_str) else {
        return true;
    };
    if contains_write_keyword(&tokens) {
        return false;
    }
    match first {
        "SELECT" => !tokens.iter().any(|t| t == "INTO"),
        "VALUES" | "TABLE" | "SHOW" | "DESCRIBE" | "DESC" => true,
        "WITH" => {
            tokens
                .iter()
                .any(|t| matches!(t.as_str(), "SELECT" | "VALUES" | "TABLE"))
                && !tokens.iter().any(|t| t == "INTO")
        }
        "EXPLAIN" => {
            tokens.iter().skip(1).any(|t| {
                matches!(
                    t.as_str(),
                    "SELECT" | "VALUES" | "TABLE" | "WITH" | "SHOW" | "DESCRIBE" | "DESC"
                )
            }) && !tokens.iter().any(|t| t == "INTO")
        }
        "PRAGMA" => {
            !strip_sql_comments_and_literals_dialect(stmt, dialect).contains('=')
                && !tokens.iter().any(|t| {
                    matches!(
                        t.as_str(),
                        "OPTIMIZE" | "INCREMENTAL_VACUUM" | "SHRINK_MEMORY" | "WAL_CHECKPOINT"
                    )
                })
        }
        _ => false,
    }
}

/// Returns true if any statement mutates data, schema, or uses non-read-only SQL.
#[must_use]
pub fn is_write_sql(sql: &str) -> bool {
    is_write_sql_dialect(sql, SqlDialect::Generic)
}

#[must_use]
pub fn is_write_sql_for_engine(sql: &str, engine: DbEngine) -> bool {
    is_write_sql_dialect(sql, SqlDialect::from(engine))
}

fn is_write_sql_dialect(sql: &str, dialect: SqlDialect) -> bool {
    if matches!(dialect, SqlDialect::Mysql | SqlDialect::Generic)
        && has_mysql_conditional_comment(sql, dialect)
    {
        return true;
    }
    for stmt in split_sql_statements_dialect(sql, dialect) {
        if !is_read_only_statement(&stmt, dialect) {
            return true;
        }
    }
    false
}

/// Detects high-risk statements that require explicit preview confirmation in any env.
#[must_use]
pub fn detect_unsafe_query(sql: &str) -> Option<UnsafeQueryFinding> {
    detect_unsafe_query_dialect(sql, SqlDialect::Generic)
}

#[must_use]
pub fn detect_unsafe_query_for_engine(sql: &str, engine: DbEngine) -> Option<UnsafeQueryFinding> {
    detect_unsafe_query_dialect(sql, SqlDialect::from(engine))
}

fn detect_unsafe_query_dialect(sql: &str, dialect: SqlDialect) -> Option<UnsafeQueryFinding> {
    for stmt in split_sql_statements_dialect(sql, dialect) {
        let tokens = sql_tokens_dialect(&stmt, dialect);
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

const REDIS_READ_ONLY_CMDS: &[&str] = &[
    "GET",
    "MGET",
    "GETRANGE",
    "SUBSTR",
    "STRLEN",
    "GETBIT",
    "BITCOUNT",
    "BITPOS",
    "HGET",
    "HMGET",
    "HGETALL",
    "HKEYS",
    "HVALS",
    "HLEN",
    "HEXISTS",
    "HSTRLEN",
    "HSCAN",
    "HRANDFIELD",
    "LLEN",
    "LRANGE",
    "LINDEX",
    "LPOS",
    "SCARD",
    "SMEMBERS",
    "SISMEMBER",
    "SMISMEMBER",
    "SRANDMEMBER",
    "SSCAN",
    "ZCARD",
    "ZRANGE",
    "ZREVRANGE",
    "ZRANGEBYSCORE",
    "ZREVRANGEBYSCORE",
    "ZRANGEBYLEX",
    "ZREVRANGEBYLEX",
    "ZSCORE",
    "ZMSCORE",
    "ZRANK",
    "ZREVRANK",
    "ZCOUNT",
    "ZLEXCOUNT",
    "ZSCAN",
    "ZRANDMEMBER",
    "KEYS",
    "SCAN",
    "TYPE",
    "TTL",
    "PTTL",
    "EXPIRETIME",
    "PEXPIRETIME",
    "EXISTS",
    "DBSIZE",
    "RANDOMKEY",
    "DUMP",
    "PING",
    "ECHO",
    "INFO",
    "TIME",
    "XLEN",
    "XRANGE",
    "XREVRANGE",
    "XINFO",
    "XPENDING",
    "XREAD",
    "PFCOUNT",
    "GEOPOS",
    "GEODIST",
    "GEOHASH",
    "GEORADIUS_RO",
    "GEORADIUSBYMEMBER_RO",
    "GEOSEARCH",
    "JSON.GET",
    "JSON.MGET",
    "JSON.TYPE",
    "JSON.OBJLEN",
    "JSON.OBJKEYS",
    "JSON.ARRLEN",
    "JSON.STRLEN",
    "FT.SEARCH",
    "FT.INFO",
    "FT.EXPLAIN",
];

/// Canonical Redis CLI argument tokenizer (supports single/double quotes and backslash escapes).
#[must_use]
pub fn split_redis_args(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut esc = false;
    for ch in line.trim().chars() {
        if esc {
            current.push(ch);
            esc = false;
            continue;
        }
        if ch == '\\' && quote.is_some() {
            esc = true;
            continue;
        }
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            } else {
                current.push(ch);
            }
            continue;
        }
        if ch == '"' || ch == '\'' {
            quote = Some(ch);
            continue;
        }
        if ch.is_whitespace() {
            if !current.is_empty() {
                out.push(std::mem::take(&mut current));
            }
            continue;
        }
        current.push(ch);
    }
    if !current.is_empty() {
        out.push(current);
    }
    out
}

/// Returns true if a Redis command mutates data, TTL, ACLs, or server state (allowlist approach).
#[must_use]
pub fn is_redis_write_command(cmd_line: &str) -> bool {
    let args = split_redis_args(cmd_line);
    let Some(first) = args.first() else {
        return false;
    };
    let upper = first.to_ascii_uppercase();
    let rest: Vec<String> = args[1..].iter().map(|s| s.to_ascii_uppercase()).collect();
    if upper == "SORT" {
        return rest.iter().any(|tok| tok == "STORE");
    }
    if upper == "XREAD" {
        return rest.iter().any(|tok| tok == "BLOCK");
    }
    if upper == "SLOWLOG" {
        return !matches!(rest.first().map(String::as_str), Some("GET" | "LEN"));
    }
    if upper == "COMMAND" {
        return !matches!(
            rest.first().map(String::as_str),
            None | Some("COUNT" | "INFO" | "LIST" | "DOCS" | "GETKEYS")
        );
    }
    if upper == "MEMORY" {
        return !matches!(
            rest.first().map(String::as_str),
            Some("USAGE" | "STATS" | "DOCTOR")
        );
    }
    if upper == "OBJECT" {
        return !matches!(
            rest.first().map(String::as_str),
            Some("ENCODING" | "FREQ" | "IDLETIME" | "REFCOUNT")
        );
    }
    if upper == "CLUSTER" {
        return !matches!(
            rest.first().map(String::as_str),
            Some("INFO" | "NODES" | "SLOTS" | "SHARDS" | "KEYSLOT")
        );
    }
    !REDIS_READ_ONLY_CMDS.contains(&upper.as_str())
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
        assert!(is_redis_write_command("BITOP XOR dest k1 k2"));
        assert!(is_redis_write_command("PFADD hll a b"));
        assert!(is_redis_write_command("GEOADD places 1 2 home"));
        assert!(is_redis_write_command("LMOVE src dst LEFT RIGHT"));
        assert!(is_redis_write_command("ZUNIONSTORE out 2 z1 z2"));
        assert!(is_redis_write_command("XGROUP CREATE mystream grp 0"));
        assert!(is_redis_write_command("JSON.SET doc $ '{\"a\":1}'"));
        assert!(is_redis_write_command("SORT mylist \"STORE\" out_key"));
        assert!(is_redis_write_command("SORT mylist 'store' out_key"));
        assert!(!is_redis_write_command("SORT mylist BY weight_*"));
        assert!(is_redis_write_command("XREAD BLOCK 0 STREAMS s 0"));
        assert!(!is_redis_write_command("XREAD COUNT 10 STREAMS s 0"));
    }

    #[test]
    fn blocks_dialect_escape_dollar_tag_and_conditional_comment_bypass_vectors() {
        // Postgres disables backslash escape in string literals
        assert!(is_write_sql_for_engine(
            "SELECT '\\'; DROP TABLE users; --",
            DbEngine::Postgres
        ));
        // Dollar-quoted blocks cannot smuggle DML
        assert!(is_write_sql_for_engine(
            "DO $$ BEGIN DELETE FROM users; END $$;",
            DbEngine::Postgres
        ));
        // MySQL & MariaDB conditional execution comments blocked in read-only mode
        // AND still detected as destructive DDL / unsafe DML when unlocked!
        assert!(is_write_sql_for_engine(
            "/*!50000 DELETE FROM users */",
            DbEngine::Mysql
        ));
        assert!(is_write_sql_for_engine(
            "SELECT 1 /*M!100100 DROP TABLE users */",
            DbEngine::Mysql
        ));
        assert_eq!(
            detect_unsafe_query_for_engine("/*!50000 DROP TABLE users */", DbEngine::Mysql)
                .map(|f| f.kind),
            Some(DbQueryRiskKind::DestructiveDdl)
        );
        assert_eq!(
            detect_unsafe_query_for_engine("/*M!100100 DELETE FROM users */", DbEngine::Mysql)
                .map(|f| f.kind),
            Some(DbQueryRiskKind::UnsafeDeleteWithoutWhere)
        );
        // EXPLAIN ANALYZE on DML actually executes the statement in Postgres
        assert!(is_write_sql_for_engine(
            "EXPLAIN ANALYZE DELETE FROM users WHERE id = 1",
            DbEngine::Postgres
        ));
        // SELECT INTO creates tables
        assert!(is_write_sql_for_engine(
            "SELECT * INTO backup_users FROM users",
            DbEngine::Postgres
        ));
        assert!(!is_write_sql_for_engine(
            "WITH top_users AS (SELECT id, name FROM users) SELECT * FROM top_users",
            DbEngine::Postgres
        ));
        // MySQL sessions enforce NO_BACKSLASH_ESCAPES: trailing '\' closes the literal
        assert!(is_write_sql_for_engine(
            "WITH c AS (SELECT '\\') DELETE FROM users -- ')",
            DbEngine::Mysql
        ));
        assert_eq!(
            detect_unsafe_query_for_engine(
                "UPDATE users SET role='admin', note='\\' -- ' WHERE id=1",
                DbEngine::Mysql
            )
            .map(|f| f.kind),
            Some(DbQueryRiskKind::UnsafeUpdateWithoutWhere)
        );
    }
}
