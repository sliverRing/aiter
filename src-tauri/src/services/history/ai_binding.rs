use super::{
    ai_parsers::{clean_single_line, cwd_matches_root, truncate_chars},
    ai_parsers_extra::{extract_active_agy_conversation_from_log, load_antigravity_hints},
    ai_scanner::{self, cli_kind_str, row_to_summary},
    db::map_sqlite_err,
    HistoryService,
};
use crate::{
    contracts::{AiSessionBindRequest, AiSessionSummary, SessionCliKind},
    error::{AppError, ErrorCode},
    services::pty_service::agy_log_path_for_pty,
};
use rusqlite::{params, Connection};
use std::{
    collections::HashMap,
    path::Path,
    time::{Duration, Instant},
};

// Mirrors summarizePromptForTitle. Index only a digest of the observable hint.
pub(super) fn prompt_digest(raw: &str) -> Vec<u8> {
    use sha2::{Digest, Sha256};
    let normalized = clean_single_line(raw);
    let hint = if normalized.chars().count() > 40 {
        let prefix: String = normalized.chars().take(39).collect();
        format!("{}…", prefix.trim_end())
    } else {
        normalized
    };
    Sha256::digest(hint).to_vec()
}

fn query_exact_session(
    conn: &Connection,
    cli_type: SessionCliKind,
    session_id: &str,
) -> Result<Option<AiSessionSummary>, AppError> {
    let cli_str = cli_kind_str(cli_type);
    let mut stmt = conn
        .prepare(
            "SELECT id, cli_type, session_id, cwd, git_branch, title, preview, message_count, archived_path, pinned, updated_at
             FROM ai_sessions WHERE cli_type = ?1 AND session_id = ?2 LIMIT 1",
        )
        .map_err(|err| map_sqlite_err(&err))?;
    let mut rows = stmt
        .query_map(params![cli_str, session_id], row_to_summary)
        .map_err(|err| map_sqlite_err(&err))?;
    rows.next().transpose().map_err(|err| map_sqlite_err(&err))
}

pub(super) type Claims = HashMap<(&'static str, String), String>;
impl HistoryService {
    pub(super) fn refresh_index(&self, home_dir: &Path, binding: bool) -> Result<(), AppError> {
        let mut last = self
            .scans
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "AI scan lock poisoned"))?;
        if binding && last.is_some_and(|at| at.elapsed() < Duration::from_millis(500)) {
            return Ok(());
        }

        let snap = {
            let conn = self.lock_conn()?;
            ai_scanner::load_scan_snapshot(&conn)?
        };
        let staged = ai_scanner::collect_changed_ai_sessions(home_dir, &snap);
        let mut conn = self.lock_conn()?;
        ai_scanner::apply_staged_ai_sessions(&mut conn, snap.deletion_epoch, &staged)?;
        *last = Some(Instant::now());
        Ok(())
    }

    pub fn claim_ai_session(
        &self,
        summary: &AiSessionSummary,
        pty: &str,
        live: impl Fn(&str) -> bool,
    ) -> Result<bool, AppError> {
        let mut claims = self
            .claims
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Session claim lock poisoned"))?;
        claims.retain(|_, owner| live(owner));
        let key = (cli_kind_str(summary.cli_type), summary.session_id.clone());
        if !live(pty) || claims.get(&key).is_some_and(|owner| owner != pty) {
            return Ok(false);
        }
        claims.retain(|_, owner| owner != pty);
        claims.insert(key, pty.to_owned());
        Ok(true)
    }

    fn exact(&self, cli: SessionCliKind, id: &str) -> Result<Option<AiSessionSummary>, AppError> {
        let conn = self.lock_conn()?;
        query_exact_session(&conn, cli, id)
    }

    pub fn bind_latest_ai_session(
        &self,
        home_dir: &Path,
        temp_root: &Path,
        req: &AiSessionBindRequest,
    ) -> Result<Option<AiSessionSummary>, AppError> {
        // 1. Authoritative per-PTY Antigravity `--log-file` conversation tracking.
        if req.cli_type == SessionCliKind::Antigravity {
            if let Some(pty_id) = req
                .pty_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                if let Some(log_path) = agy_log_path_for_pty(temp_root, pty_id) {
                    if log_path.is_file() {
                        let Some(active_cid) = extract_active_agy_conversation_from_log(&log_path)
                        else {
                            return Ok(None);
                        };
                        if let Some(existing) =
                            self.exact(SessionCliKind::Antigravity, &active_cid)?
                        {
                            return Ok(Some(existing));
                        }
                        let hints = load_antigravity_hints(home_dir);
                        let hint = hints.get(&active_cid);
                        let fallback_title = req
                            .prompt_hint
                            .as_deref()
                            .map(clean_single_line)
                            .filter(|s| !s.is_empty())
                            .or_else(|| hint.and_then(|h| h.title.clone()))
                            .unwrap_or_else(|| "Antigravity".to_string());
                        let title = truncate_chars(&fallback_title, 96);
                        let resolved_cwd = hint
                            .and_then(|h| h.cwd.clone())
                            .filter(|c| !c.is_empty())
                            .unwrap_or_else(|| req.cwd.clone());
                        return Ok(Some(AiSessionSummary {
                            id: format!("antigravity:{active_cid}"),
                            cli_type: SessionCliKind::Antigravity,
                            session_id: active_cid,
                            cwd: resolved_cwd,
                            git_branch: None,
                            title: title.clone(),
                            preview: title,
                            message_count: 1,
                            pinned: false,
                            archived: false,
                            updated_at: chrono::Utc::now().to_rfc3339(),
                        }));
                    }
                }
            }
        }

        let expected = req
            .expected_session_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if let Some(id) = expected {
            if req.exclude_session_ids.iter().any(|s| s.trim() == id) {
                return Ok(None);
            }
            if let Some(found) = self.exact(req.cli_type, id)? {
                return Ok(Some(found));
            }
            self.refresh_index(home_dir, true)?;
            return self.exact(req.cli_type, id);
        }
        let Some(start) = req.spawned_after_ms else {
            return Ok(None);
        };
        let Some(prompt) = req
            .prompt_hint
            .as_deref()
            .map(clean_single_line)
            .filter(|s| !s.is_empty())
        else {
            return Ok(None);
        };
        self.refresh_index(home_dir, true)?;
        let conn = self.lock_conn()?;
        unique_candidate(&conn, req, &prompt, start)
    }
}

fn unique_candidate(
    conn: &Connection,
    req: &AiSessionBindRequest,
    prompt: &str,
    start: i64,
) -> Result<Option<AiSessionSummary>, AppError> {
    let digest = prompt_digest(prompt);
    let mut stmt = conn.prepare(
        "SELECT s.id, s.cli_type, s.session_id, s.cwd, s.git_branch, s.title, s.preview,
                s.message_count, s.archived_path, s.pinned, s.updated_at,
                e.prompt_digest, e.created_ms
         FROM ai_sessions s JOIN ai_binding_evidence e ON s.id=e.id
         WHERE s.cli_type=?1 AND
             (CASE WHEN s.source_mtime>10000000000 THEN s.source_mtime/1000 ELSE s.source_mtime END)>=?2",
    )
    .map_err(|e| map_sqlite_err(&e))?;
    let rows = stmt
        .query_map(params![cli_kind_str(req.cli_type), start / 1000], |r| {
            Ok((
                row_to_summary(r)?,
                r.get::<_, Vec<u8>>(11)?,
                r.get::<_, Option<i64>>(12)?,
            ))
        })
        .map_err(|e| map_sqlite_err(&e))?;
    let mut candidate = None;
    for row in rows {
        let (summary, last_prompt, created) = row.map_err(|e| map_sqlite_err(&e))?;
        if !cwd_matches_root(&summary.cwd, &req.cwd)
            || !cwd_matches_root(&req.cwd, &summary.cwd)
            || req
                .exclude_session_ids
                .iter()
                .any(|ex| ex.trim() == summary.session_id)
            || created.is_some_and(|t| t < start.saturating_sub(1000))
            || digest != last_prompt
        {
            continue;
        }
        if candidate.is_some() {
            return Ok(None);
        }
        candidate = Some(summary);
    }
    Ok(candidate)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    fn request() -> AiSessionBindRequest {
        AiSessionBindRequest {
            cli_type: SessionCliKind::Codex,
            cwd: "/repo/app".into(),
            pty_id: None,
            spawned_after_ms: Some(1_700_000_000_000),
            exclude_session_ids: vec![],
            expected_session_id: None,
            prompt_hint: Some("Alpha database".into()),
        }
    }

    #[test]
    fn unique_prompt_exact_directory_and_concurrent_pty_ownership(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        let home = dir.path();
        let sessions = home.join(".codex/sessions");
        fs::create_dir_all(&sessions)?;
        let write = |id: &str| {
            fs::write(
                sessions.join(format!("{id}.jsonl")),
                format!(
                    "{}\n{}\n{}\n",
                    json!({"type":"session_meta","payload":{"id":id,"cwd":"/repo/app","title":"Banana orange"}}),
                    json!({"type":"event_msg","payload":{"type":"user_message","message":"Alpha database"}}),
                    json!({"type":"event_msg","payload":{"type":"agent_message","message":"Assistant answer"}})
                ),
            )
        };
        write("a")?;
        let svc = HistoryService::new(home.to_owned())?;
        let bind = |req: &AiSessionBindRequest| svc.bind_latest_ai_session(home, home, req);
        for hint in [
            None,
            Some("Banana orange"),
            Some("Alpha"),
            Some("Assistant answer"),
        ] {
            assert!(bind(&AiSessionBindRequest {
                prompt_hint: hint.map(str::to_owned),
                ..request()
            })?
            .is_none());
        }
        assert!(bind(&AiSessionBindRequest {
            cwd: "/repo".into(),
            ..request()
        })?
        .is_none());
        let found = bind(&request())?.ok_or("missing a")?;
        assert_eq!(found.session_id, "a");
        let claims = std::thread::scope(|scope| {
            let a = scope.spawn(|| svc.claim_ai_session(&found, "a", |_| true));
            let b = scope.spawn(|| svc.claim_ai_session(&found, "b", |_| true));
            [
                a.join().ok().and_then(Result::ok),
                b.join().ok().and_then(Result::ok),
            ]
        });
        assert!(claims.contains(&Some(true)) && claims.contains(&Some(false)));
        assert!(svc.claim_ai_session(&found, "c", |p| p == "c")?);
        write("b")?;
        svc.refresh_index(home, false)?;
        assert!(bind(&request())?.is_none());
        let exact = AiSessionBindRequest {
            expected_session_id: Some("b".into()),
            ..request()
        };
        assert!(bind(&AiSessionBindRequest {
            exclude_session_ids: vec!["b".into()],
            ..exact.clone()
        })?
        .is_none());
        *svc.scans.lock().map_err(|_| "scan lock")? = None;
        for _ in 0..8 {
            assert_eq!(bind(&exact)?.ok_or("missing b")?.session_id, "b");
        }
        assert!(svc.scans.lock().map_err(|_| "scan lock")?.is_none());
        assert_eq!(
            prompt_digest(&"字".repeat(41)),
            prompt_digest(&format!("{}…", "字".repeat(39)))
        );
        Ok(())
    }

    #[test]
    fn opencode_existing_session_uses_newer_schema_and_preserves_message_order(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        let home = dir.path();
        let source = home.join(".local/share/opencode");
        std::fs::create_dir_all(&source)?;
        let db = Connection::open(source.join("opencode.db"))?;
        db.execute_batch("
        CREATE TABLE session (id TEXT PRIMARY KEY,directory TEXT,title TEXT,time_updated INTEGER);
        CREATE TABLE session_v2 (id TEXT PRIMARY KEY,parent_id TEXT,fork_session_id TEXT,directory TEXT,title TEXT,time_created INTEGER,time_updated INTEGER);
        CREATE TABLE session_message(id TEXT,session_id TEXT,type TEXT,seq INTEGER,time_created INTEGER,data TEXT);
        CREATE TABLE session_part(message_id TEXT,session_id TEXT,type TEXT,ordinal INTEGER,data TEXT);
        INSERT INTO session VALUES ('fork','/repo','duplicate',1700000000100);
        INSERT INTO session_v2 VALUES ('fork',NULL,'root','/repo','new',1700000000000,1700000000000);
        INSERT INTO session_v2 VALUES ('agent','root',NULL,'/repo','agent',1700000000000,1700000000000);
    ")?;
        let svc = HistoryService::new(home.to_owned())?;
        let mut req = AiSessionBindRequest {
            cli_type: SessionCliKind::Opencode,
            cwd: "/repo".into(),
            pty_id: None,
            spawned_after_ms: Some(1_700_000_000_000),
            exclude_session_ids: vec![],
            expected_session_id: Some("fork".into()),
            prompt_hint: None,
        };
        let fork = svc
            .bind_latest_ai_session(home, home, &req)?
            .ok_or("missing fork")?;
        assert_eq!(fork.session_id, "fork");
        assert_eq!(fork.title, "new");
        assert_eq!(fork.message_count, 0);
        assert!(svc.exact(SessionCliKind::Opencode, "agent")?.is_none());
        req.expected_session_id = None;
        assert!(svc.bind_latest_ai_session(home, home, &req)?.is_none());
        db.execute_batch(r#"
        INSERT INTO session_message VALUES ('a','fork','assistant',2,1700000000100,'{}'),('b','fork','user',1,1700000000100,'{}');
        INSERT INTO session_part VALUES ('a','fork','text',1,'{"text":"result"}'),('b','fork','text',2,'{"text":"part2"}'),('b','fork','text',1,'{"text":"part1"}');
        UPDATE session_v2 SET time_updated=1700000000200 WHERE id='fork';
    "#)?;
        svc.refresh_index(home, false)?;
        req.prompt_hint = Some("part1 part2".into());
        let found = svc
            .bind_latest_ai_session(home, home, &req)?
            .ok_or("missing prompt")?;
        let detail = svc.read_ai_session_detail(&found.id)?;
        assert_eq!(detail.messages.len(), 2);
        assert_eq!(detail.messages[0].content, "part1\npart2");
        assert_eq!(detail.messages[1].content, "result");
        Ok(())
    }
}
