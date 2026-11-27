use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::db::{
    DbCellType, DbEngine, DbFilterOp, DbMutationKind, DbQueryRiskKind, DbRedisValueType,
};

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbColumnMeta {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    pub is_primary_key: bool,
    pub is_auto_increment: bool,
    pub default_value: Option<String>,
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbForeignKeyMeta {
    pub name: String,
    pub column_name: String,
    pub ref_schema: Option<String>,
    pub ref_table: String,
    pub ref_column: String,
    pub on_update: Option<String>,
    pub on_delete: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbIndexMeta {
    pub name: String,
    pub columns: Vec<String>,
    pub unique: bool,
    pub index_type: String,
    pub primary: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbTriggerMeta {
    pub name: String,
    pub timing: String,
    pub event: String,
    pub table_name: String,
    pub definition: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbRoutineMeta {
    pub name: String,
    pub kind: String,
    pub definition: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbTableMeta {
    pub schema: String,
    pub name: String,
    pub kind: String,
    pub columns: Vec<DbColumnMeta>,
    pub foreign_keys: Vec<DbForeignKeyMeta>,
    pub indexes: Vec<DbIndexMeta>,
    pub triggers: Vec<DbTriggerMeta>,
    pub ddl: Option<String>,
    pub estimated_rows: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbSchemaNode {
    pub schema_name: String,
    pub tables: Vec<DbTableMeta>,
    pub views: Vec<DbTableMeta>,
    pub routines: Vec<DbRoutineMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbSchemaTree {
    pub connection_id: String,
    pub engine: DbEngine,
    pub database_name: Option<String>,
    pub schemas: Vec<DbSchemaNode>,
    pub fetched_at_epoch: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbFilterCondition {
    pub column: String,
    pub op: DbFilterOp,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbSortSpec {
    pub column: String,
    pub descending: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TablePageRequest {
    pub connection_id: String,
    pub schema: Option<String>,
    pub table: String,
    pub page: u32,
    pub page_size: u32,
    #[serde(default)]
    pub filters: Vec<DbFilterCondition>,
    pub sort: Option<DbSortSpec>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbCellValue {
    pub cell_type: DbCellType,
    pub text: Option<String>,
    pub is_null: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct QueryColumnMeta {
    pub name: String,
    pub data_type: String,
    pub is_primary_key: bool,
    pub fk_target_schema: Option<String>,
    pub fk_target_table: Option<String>,
    pub fk_target_column: Option<String>,
    #[serde(default)]
    pub nullable: Option<bool>,
    #[serde(default)]
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct QueryResultSet {
    pub columns: Vec<QueryColumnMeta>,
    pub rows: Vec<Vec<DbCellValue>>,
    pub affected_rows: u64,
    pub total_rows: Option<u64>,
    pub truncated: bool,
    pub elapsed_ms: u64,
    pub source_table: Option<String>,
    pub source_schema: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ExecOptions {
    #[serde(default)]
    pub confirm_unsafe: bool,
    pub max_rows: Option<u32>,
    pub timeout_secs: Option<u32>,
    #[serde(default)]
    pub explain: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbQueryExecResult {
    pub query_id: String,
    pub result_sets: Vec<QueryResultSet>,
    pub elapsed_ms: u64,
    pub explain_plan_json: Option<String>,
    pub requires_unsafe_confirm: bool,
    pub risk_kind: Option<DbQueryRiskKind>,
    pub risk_preview_sql: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CellMutation {
    pub kind: DbMutationKind,
    pub schema: Option<String>,
    pub table: String,
    pub primary_keys: HashMap<String, DbCellValue>,
    pub values: HashMap<String, DbCellValue>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbMutationPreview {
    pub statements: Vec<String>,
    pub requires_unsafe_confirm: bool,
    pub risk_kind: Option<DbQueryRiskKind>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MutationReceipt {
    pub applied_rows: u64,
    pub executed_sql: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbQueryHistoryEntry {
    pub id: String,
    pub connection_id: String,
    pub connection_name: String,
    pub engine: DbEngine,
    pub sql_text: String,
    pub elapsed_ms: u64,
    pub row_count: u64,
    pub favorite: bool,
    pub error_message: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbRedisScanRequest {
    pub connection_id: String,
    pub cursor: String,
    pub pattern: Option<String>,
    pub count: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbRedisKeyEntry {
    pub key: String,
    pub value_type: DbRedisValueType,
    pub ttl_secs: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbRedisScanResult {
    pub next_cursor: String,
    pub keys: Vec<DbRedisKeyEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbRedisFieldEntry {
    pub key_or_index: String,
    pub value: String,
    pub score: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbRedisKeyDetail {
    pub key: String,
    pub value_type: DbRedisValueType,
    pub ttl_secs: i64,
    pub string_value: Option<String>,
    pub entries: Vec<DbRedisFieldEntry>,
    #[serde(default)]
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbRedisUpdateRequest {
    pub connection_id: String,
    pub key: String,
    pub value_type: DbRedisValueType,
    pub ttl_secs: Option<i64>,
    pub string_value: Option<String>,
    #[serde(default)]
    pub entries: Vec<DbRedisFieldEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbRedisCommandResult {
    pub output: String,
    pub elapsed_ms: u64,
}
