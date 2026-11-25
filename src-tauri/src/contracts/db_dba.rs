use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::db::{DbDiffChangeKind, DbExportFormat, DbImportFormat, DbTransferEngineMode};

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbDesignerColumn {
    pub name: String,
    pub data_type: String,
    pub length_precision: Option<String>,
    pub nullable: bool,
    pub primary_key: bool,
    pub auto_increment: bool,
    pub default_value: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbDesignerIndex {
    pub name: String,
    pub columns: Vec<String>,
    pub unique: bool,
    pub index_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbDesignerForeignKey {
    pub name: String,
    pub column_name: String,
    pub ref_table: String,
    pub ref_column: String,
    pub on_delete: Option<String>,
    pub on_update: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbTableDesignSpec {
    pub connection_id: String,
    pub schema: Option<String>,
    pub table_name: String,
    pub is_new_table: bool,
    pub original_table_name: Option<String>,
    pub columns: Vec<DbDesignerColumn>,
    pub indexes: Vec<DbDesignerIndex>,
    pub foreign_keys: Vec<DbDesignerForeignKey>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbDdlPreviewResult {
    pub statements: Vec<String>,
    pub sql: String,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbSchemaDiffRequest {
    pub source_connection_id: String,
    pub source_schema: Option<String>,
    pub target_connection_id: String,
    pub target_schema: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbSchemaDiffItem {
    pub table_name: String,
    pub kind: DbDiffChangeKind,
    pub summary: String,
    pub detail: String,
    pub migration_sql: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbSchemaDiffResult {
    pub source_label: String,
    pub target_label: String,
    pub items: Vec<DbSchemaDiffItem>,
    pub migration_sql: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbExportRequest {
    pub transfer_id: String,
    pub connection_id: String,
    pub schema: Option<String>,
    pub tables: Vec<String>,
    pub sql: Option<String>,
    pub format: DbExportFormat,
    pub output_path: String,
    #[serde(default)]
    pub include_ddl: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbExportResult {
    pub transfer_id: String,
    pub output_path: String,
    pub rows_exported: u64,
    pub bytes_written: u64,
    pub engine_mode: DbTransferEngineMode,
    pub cli_used: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbImportRequest {
    pub transfer_id: String,
    pub connection_id: String,
    pub schema: Option<String>,
    pub table: Option<String>,
    pub format: DbImportFormat,
    pub input_path: String,
    #[serde(default)]
    pub column_mapping: HashMap<String, String>,
    #[serde(default)]
    pub truncate_before: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbImportResult {
    pub transfer_id: String,
    pub rows_imported: u64,
    pub engine_mode: DbTransferEngineMode,
    pub cli_used: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbTransferProgressEvent {
    pub transfer_id: String,
    pub direction: String,
    pub processed_rows: u64,
    pub total_rows: Option<u64>,
    pub done: bool,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbMcpStatus {
    pub binary_path: String,
    pub binary_available: bool,
    pub authorized_connection_ids: Vec<String>,
    pub max_rows: u32,
    pub timeout_secs: u32,
    pub prod_hard_blocked: bool,
}
