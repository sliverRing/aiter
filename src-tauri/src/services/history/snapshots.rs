use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use uuid::Uuid;

use crate::contracts::{
    NamedLayoutTemplate, ProjectLastLayout, SplitLayoutNode, WorkspaceSnapshotRecord,
};
use crate::error::{AppError, ErrorCode};

use super::db::map_sqlite_err;
use super::redact::{redact_layout, strip_ghost_tail};

pub const MAX_ROLLING_UNPINNED_SNAPSHOTS: usize = 20;

fn count_split_leaves(node: &SplitLayoutNode) -> u32 {
    match node {
        SplitLayoutNode::Leaf { .. } => 1,
        SplitLayoutNode::Split { first, second, .. } => {
            count_split_leaves(first).saturating_add(count_split_leaves(second))
        }
    }
}

pub fn count_layout_panes(layout: &ProjectLastLayout) -> (u32, u32) {
    let tab_count = u32::try_from(layout.tabs.len()).unwrap_or(u32::MAX);
    let pane_count = layout.tabs.iter().fold(0_u32, |acc, tab| {
        acc.saturating_add(count_split_leaves(&tab.root))
    });
    (tab_count, pane_count)
}

pub fn compute_layout_hash(layout: &ProjectLastLayout) -> String {
    let stripped = strip_ghost_tail(layout);
    let bytes = serde_json::to_vec(&stripped).unwrap_or_default();
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in bytes {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn row_to_snapshot(row: &rusqlite::Row<'_>) -> rusqlite::Result<WorkspaceSnapshotRecord> {
    let layout_json: String = row.get(7)?;
    let layout: ProjectLastLayout = serde_json::from_str(&layout_json).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(7, rusqlite::types::Type::Text, Box::new(err))
    })?;
    let pinned_int: i64 = row.get(4)?;
    let tab_count_int: i64 = row.get(5)?;
    let pane_count_int: i64 = row.get(6)?;
    Ok(WorkspaceSnapshotRecord {
        id: row.get(0)?,
        project_root: row.get(1)?,
        created_at: row.get(2)?,
        label: row.get(3)?,
        pinned: pinned_int != 0,
        tab_count: u32::try_from(tab_count_int.max(0)).unwrap_or(u32::MAX),
        pane_count: u32::try_from(pane_count_int.max(0)).unwrap_or(u32::MAX),
        layout,
    })
}

pub fn save_snapshot(
    conn: &Connection,
    project_root: &str,
    label: Option<&str>,
    pinned: bool,
    layout: &ProjectLastLayout,
) -> Result<WorkspaceSnapshotRecord, AppError> {
    let cleaned = redact_layout(layout);
    let structure_hash = compute_layout_hash(&cleaned);
    let (tab_count, pane_count) = count_layout_panes(&cleaned);
    let layout_json = serde_json::to_string(&cleaned)
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
    let now = Utc::now().to_rfc3339();
    let clean_label = label.map(str::trim).filter(|s| !s.is_empty());

    if clean_label.is_none() && !pinned {
        let latest: Option<(String, i64, String)> = conn
            .query_row(
                "SELECT id, pinned, structure_hash FROM workspace_snapshots WHERE project_root = ?1 ORDER BY created_at DESC LIMIT 1",
                params![project_root],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|err| map_sqlite_err(&err))?;
        if let Some((latest_id, latest_pinned, latest_hash)) = latest {
            if latest_pinned == 0 && latest_hash == structure_hash {
                conn.execute(
                    "UPDATE workspace_snapshots SET created_at = ?1, tab_count = ?2, pane_count = ?3, layout_json = ?4 WHERE id = ?5",
                    params![now, i64::from(tab_count), i64::from(pane_count), layout_json, latest_id],
                )
                .map_err(|err| map_sqlite_err(&err))?;
                return Ok(WorkspaceSnapshotRecord {
                    id: latest_id,
                    project_root: project_root.to_string(),
                    created_at: now,
                    label: None,
                    pinned: false,
                    tab_count,
                    pane_count,
                    layout: cleaned,
                });
            }
        }
    }

    let id = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO workspace_snapshots (id, project_root, created_at, label, pinned, structure_hash, tab_count, pane_count, layout_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            id,
            project_root,
            now,
            clean_label,
            i32::from(pinned),
            structure_hash,
            i64::from(tab_count),
            i64::from(pane_count),
            layout_json
        ],
    )
    .map_err(|err| map_sqlite_err(&err))?;

    let keep_limit = i64::try_from(MAX_ROLLING_UNPINNED_SNAPSHOTS).unwrap_or(20);
    conn.execute(
        "DELETE FROM workspace_snapshots WHERE id IN (SELECT id FROM workspace_snapshots WHERE project_root = ?1 AND pinned = 0 ORDER BY created_at DESC LIMIT -1 OFFSET ?2)",
        params![project_root, keep_limit],
    )
    .map_err(|err| map_sqlite_err(&err))?;

    Ok(WorkspaceSnapshotRecord {
        id,
        project_root: project_root.to_string(),
        created_at: now,
        label: clean_label.map(str::to_string),
        pinned,
        tab_count,
        pane_count,
        layout: cleaned,
    })
}

pub fn list_snapshots(
    conn: &Connection,
    project_root: &str,
) -> Result<Vec<WorkspaceSnapshotRecord>, AppError> {
    let mut stmt = conn
        .prepare(
            "SELECT id, project_root, created_at, label, pinned, tab_count, pane_count, layout_json FROM workspace_snapshots WHERE project_root = ?1 ORDER BY created_at DESC LIMIT 60",
        )
        .map_err(|err| map_sqlite_err(&err))?;
    let rows = stmt
        .query_map(params![project_root], row_to_snapshot)
        .map_err(|err| map_sqlite_err(&err))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|err| map_sqlite_err(&err))
}

pub fn toggle_pin_snapshot(
    conn: &Connection,
    snapshot_id: &str,
) -> Result<WorkspaceSnapshotRecord, AppError> {
    let changed = conn
        .execute(
            "UPDATE workspace_snapshots SET pinned = CASE WHEN pinned = 0 THEN 1 ELSE 0 END WHERE id = ?1",
            params![snapshot_id],
        )
        .map_err(|err| map_sqlite_err(&err))?;
    if changed == 0 {
        return Err(AppError::new(ErrorCode::InvalidInput, "Snapshot not found"));
    }
    conn.query_row(
        "SELECT id, project_root, created_at, label, pinned, tab_count, pane_count, layout_json FROM workspace_snapshots WHERE id = ?1",
        params![snapshot_id],
        row_to_snapshot,
    )
    .map_err(|err| map_sqlite_err(&err))
}

pub fn delete_snapshot(conn: &Connection, snapshot_id: &str) -> Result<(), AppError> {
    conn.execute(
        "DELETE FROM workspace_snapshots WHERE id = ?1",
        params![snapshot_id],
    )
    .map_err(|err| map_sqlite_err(&err))?;
    Ok(())
}

pub fn save_layout_template(
    conn: &Connection,
    name: &str,
    project_root: Option<&str>,
    layout: &ProjectLastLayout,
) -> Result<NamedLayoutTemplate, AppError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Layout template name cannot be empty",
        ));
    }
    let clean_root = project_root.map(str::trim).filter(|s| !s.is_empty());
    let cleaned = strip_ghost_tail(layout);
    let layout_json = serde_json::to_string(&cleaned)
        .map_err(|err| AppError::new(ErrorCode::ConfigIoError, err.to_string()))?;
    let now = Utc::now().to_rfc3339();
    let id = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO named_layouts (id, name, project_root, created_at, updated_at, layout_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![id, trimmed, clean_root, now, now, layout_json],
    )
    .map_err(|err| map_sqlite_err(&err))?;
    Ok(NamedLayoutTemplate {
        id,
        name: trimmed.to_string(),
        project_root: clean_root.map(str::to_string),
        created_at: now.clone(),
        updated_at: now,
        layout: cleaned,
    })
}

pub fn list_layout_templates(
    conn: &Connection,
    project_root: Option<&str>,
) -> Result<Vec<NamedLayoutTemplate>, AppError> {
    let clean_root = project_root.map(str::trim).filter(|s| !s.is_empty());
    let mut stmt = conn
        .prepare(
            "SELECT id, name, project_root, created_at, updated_at, layout_json FROM named_layouts WHERE project_root IS NULL OR project_root = ?1 ORDER BY updated_at DESC LIMIT 60",
        )
        .map_err(|err| map_sqlite_err(&err))?;
    let rows = stmt
        .query_map(params![clean_root.unwrap_or("")], |row| {
            let raw: String = row.get(5)?;
            let layout: ProjectLastLayout = serde_json::from_str(&raw).map_err(|err| {
                rusqlite::Error::FromSqlConversionFailure(
                    5,
                    rusqlite::types::Type::Text,
                    Box::new(err),
                )
            })?;
            Ok(NamedLayoutTemplate {
                id: row.get(0)?,
                name: row.get(1)?,
                project_root: row.get(2)?,
                created_at: row.get(3)?,
                updated_at: row.get(4)?,
                layout,
            })
        })
        .map_err(|err| map_sqlite_err(&err))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|err| map_sqlite_err(&err))
}

pub fn delete_layout_template(conn: &Connection, template_id: &str) -> Result<(), AppError> {
    conn.execute(
        "DELETE FROM named_layouts WHERE id = ?1",
        params![template_id],
    )
    .map_err(|err| map_sqlite_err(&err))?;
    Ok(())
}
