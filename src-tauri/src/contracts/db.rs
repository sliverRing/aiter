use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum DbEngine {
    Sqlite,
    Postgres,
    Mysql,
    Redis,
    Mongodb,
    Duckdb,
    Clickhouse,
    Mssql,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum DbDriverTier {
    Builtin,
    Sidecar,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum DbEnvTag {
    #[default]
    Dev,
    Staging,
    Prod,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum DbSslMode {
    #[default]
    Disable,
    Prefer,
    Require,
    VerifyCa,
    VerifyFull,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum DbFilterOp {
    Eq,
    Neq,
    Contains,
    Gt,
    Gte,
    Lt,
    Lte,
    IsNull,
    IsNotNull,
    In,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum DbMutationKind {
    Insert,
    Update,
    Delete,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum DbExportFormat {
    Sql,
    Csv,
    Jsonl,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum DbImportFormat {
    Sql,
    Csv,
    Jsonl,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum DbSourceOrigin {
    DotEnv,
    DockerCompose,
    LocalFile,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum DbCompetitorApp {
    TablePlus,
    Dbeaver,
    SequelAce,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum DbCellType {
    Null,
    Bool,
    Int,
    Float,
    Text,
    Json,
    Bytes,
    Timestamp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum DbRedisValueType {
    String,
    Hash,
    List,
    Set,
    Zset,
    None,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum DbQueryRiskKind {
    ProdWrite,
    UnsafeDeleteWithoutWhere,
    UnsafeUpdateWithoutWhere,
    DestructiveDdl,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum DbDiffChangeKind {
    Added,
    Removed,
    Modified,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum DbTransferEngineMode {
    NativeCli,
    RustStream,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[allow(clippy::struct_excessive_bools)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DriverCapabilities {
    pub supports_sql: bool,
    pub supports_schemas: bool,
    pub supports_explain: bool,
    pub supports_mutations: bool,
    pub supports_atomic_replace: bool,
    pub supports_ddl: bool,
    pub supports_redis: bool,
    pub supports_cancel: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbDriverStatusItem {
    pub engine: DbEngine,
    pub tier: DbDriverTier,
    pub installed: bool,
    pub version: Option<String>,
    pub binary_path: Option<String>,
    pub sha256: Option<String>,
    pub capabilities: DriverCapabilities,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbConnectionConfig {
    pub id: String,
    pub name: String,
    pub engine: DbEngine,
    #[serde(default)]
    pub env_tag: DbEnvTag,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub database: Option<String>,
    pub username: Option<String>,
    pub file_path: Option<String>,
    #[serde(default)]
    pub ssl_mode: DbSslMode,
    #[serde(default)]
    pub ca_cert_path: Option<String>,
    pub ssh_host_id: Option<String>,
    pub secret_ref_id: Option<String>,
    pub tls_secret_ref_id: Option<String>,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub mcp_readonly_allowed: bool,
    #[serde(default)]
    pub pinned_project_roots: Vec<String>,
    #[serde(default)]
    pub workbench_visible: bool,
    #[serde(default)]
    pub redis_db: Option<u32>,
    #[serde(default)]
    pub extra_params: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbConnectionSaveRequest {
    pub config: DbConnectionConfig,
    pub password: Option<String>,
    #[serde(default)]
    pub clear_password: bool,
    pub tls_passphrase: Option<String>,
    #[serde(default)]
    pub clear_tls_passphrase: bool,
    #[serde(default)]
    pub discovered_source_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbConnectionTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub server_version: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbParsedUri {
    pub engine: DbEngine,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub database: Option<String>,
    pub username: Option<String>,
    pub password: Option<String>,
    pub file_path: Option<String>,
    pub ssl_mode: DbSslMode,
    pub suggested_env_tag: DbEnvTag,
    pub suggested_name: String,
    pub redis_db: Option<u32>,
    pub extra_params: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbDiscoveredSource {
    pub id: String,
    pub origin: DbSourceOrigin,
    pub source_file: String,
    pub label: String,
    pub engine: DbEngine,
    pub raw_uri: Option<String>,
    pub file_path: Option<String>,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub database: Option<String>,
    pub username: Option<String>,
    pub password: Option<String>,
    #[serde(default)]
    pub has_password: bool,
    pub suggested_env_tag: DbEnvTag,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbImportedConnectionCandidate {
    pub app: DbCompetitorApp,
    pub name: String,
    pub engine: DbEngine,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub database: Option<String>,
    pub username: Option<String>,
    pub file_path: Option<String>,
    pub env_tag: DbEnvTag,
    pub ssl_mode: DbSslMode,
    pub needs_password_prompt: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbSessionStatus {
    pub connection_id: String,
    pub connected: bool,
    pub effective_read_only: bool,
    pub prod_unlocked_until_epoch: Option<i64>,
    pub tunnel_id: Option<String>,
    pub tunnel_local_port: Option<u16>,
    pub server_version: Option<String>,
}
