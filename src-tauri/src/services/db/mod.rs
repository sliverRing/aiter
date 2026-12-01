pub mod connections;
pub mod dba;
pub mod driver_mysql;
pub mod driver_postgres;
pub mod driver_redis;
pub mod driver_sqlite;
pub mod guard;
pub mod mcp;
pub mod sidecar;
pub mod sql_utils;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use chrono::Utc;

use crate::contracts::{
    CellMutation, DbCompetitorApp, DbConnectionConfig, DbConnectionSaveRequest,
    DbConnectionTestResult, DbDdlPreviewResult, DbDiscoveredSource, DbDriverStatusItem, DbEngine,
    DbEnvTag, DbExportRequest, DbExportResult, DbImportRequest, DbImportResult,
    DbImportedConnectionCandidate, DbMcpStatus, DbMutationPreview, DbParsedUri, DbQueryExecResult,
    DbRedisCommandResult, DbRedisKeyDetail, DbRedisScanRequest, DbRedisScanResult,
    DbRedisUpdateRequest, DbSchemaDiffRequest, DbSchemaDiffResult, DbSchemaTree, DbSessionStatus,
    DbTableDesignSpec, DbTransferProgressEvent, DriverCapabilities, ExecOptions, MutationReceipt,
    QueryResultSet, SshTunnelAcquireRequest, TablePageRequest,
};
use crate::error::{AppError, ErrorCode};
use crate::services::db::connections::DbConnectionStore;
use crate::services::db::driver_mysql::MysqlDriver;
use crate::services::db::driver_postgres::PostgresDriver;
use crate::services::db::driver_redis::RedisDriver;
use crate::services::db::driver_sqlite::SqliteDriver;
use crate::services::db::guard::detect_unsafe_query;
use crate::services::db::sidecar::{SidecarDbDriver, SidecarRegistry};
use crate::services::db::sql_utils::{build_mutation_sql_preview, SqlDialect};
use crate::services::env_probe::{EnvService, ResolvedEnv};
use crate::services::platform::secret_store::SecretStore;
use crate::services::ssh_tunnel::SshTunnelManager;

type TunnelEndpoint = (Option<String>, Option<String>, Option<u16>);
type InstantiatedDriver = (Arc<dyn DbDriver>, Option<Arc<RedisDriver>>, String);

/// Streams validated INSERT statements in bounded batches on one native transaction.
pub type ImportBatch<'a> = dyn FnMut(&[String]) -> Result<(), AppError> + 'a;
pub type ImportRows<'a> = dyn FnMut(&mut ImportBatch<'_>) -> Result<u64, AppError> + 'a;

pub trait DbDriver: Send + Sync {
    fn replace_table_rows(
        &self,
        _schema: Option<&str>,
        _table: &str,
        _write_rows: &mut ImportRows<'_>,
    ) -> Result<u64, AppError> {
        Err(AppError::new(
            ErrorCode::DbReplaceUnsupported,
            "Atomic table replacement is unavailable",
        ))
    }

    fn capabilities(&self) -> DriverCapabilities;
    fn inspect_schema(&self, target: Option<&str>) -> Result<DbSchemaTree, AppError>;
    fn inspect_table(
        &self,
        schema: Option<&str>,
        table: &str,
    ) -> Result<Option<crate::contracts::DbTableMeta>, AppError> {
        let tree = self.inspect_schema(schema)?;
        let target_sc = schema.filter(|s| !s.is_empty());
        Ok(tree
            .schemas
            .into_iter()
            .filter(|sc| target_sc.is_none_or(|t| sc.schema_name == t))
            .flat_map(|sc| sc.tables)
            .find(|t| t.name == table))
    }
    fn query_table_page(&self, req: &TablePageRequest) -> Result<QueryResultSet, AppError>;
    fn execute_query(
        &self,
        query_id: &str,
        sql: &str,
        opts: &ExecOptions,
        read_only: bool,
    ) -> Result<DbQueryExecResult, AppError>;
    fn apply_mutations(
        &self,
        mutations: &[CellMutation],
        read_only: bool,
    ) -> Result<MutationReceipt, AppError>;
    fn cancel_running(&self, query_id: &str) -> Result<(), AppError>;
}

struct ActiveSession {
    config: DbConnectionConfig,
    driver: Arc<dyn DbDriver>,
    redis_driver: Option<Arc<RedisDriver>>,
    tunnel_id: Option<String>,
    tunnel_local_port: Option<u16>,
    effective_host: Option<String>,
    effective_port: Option<u16>,
    server_version: Option<String>,
    prod_unlocked_until_epoch: Option<i64>,
}

impl ActiveSession {
    fn is_read_only_effective(&self) -> bool {
        if self.config.env_tag == DbEnvTag::Prod {
            if let Some(until) = self.prod_unlocked_until_epoch {
                if Utc::now().timestamp() < until {
                    return false;
                }
            }
            return true;
        }
        self.config.read_only
    }

    fn status(&self) -> DbSessionStatus {
        let ro = self.is_read_only_effective();
        let unlocked_until = if ro {
            None
        } else {
            self.prod_unlocked_until_epoch
        };
        DbSessionStatus {
            connection_id: self.config.id.clone(),
            connected: true,
            effective_read_only: ro,
            prod_unlocked_until_epoch: unlocked_until,
            tunnel_id: self.tunnel_id.clone(),
            tunnel_local_port: self.tunnel_local_port,
            server_version: self.server_version.clone(),
        }
    }
}

pub struct DbManager {
    data_dir: PathBuf,
    store: DbConnectionStore,
    sidecars: SidecarRegistry,
    ssh_tunnel_manager: Arc<SshTunnelManager>,
    env_service: Option<Arc<EnvService>>,
    connect_lock: Mutex<()>,
    sessions: Mutex<HashMap<String, ActiveSession>>,
    transfers: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl DbManager {
    #[must_use]
    pub fn new(
        data_dir: PathBuf,
        secret_store: Arc<dyn SecretStore>,
        ssh_tunnel_manager: Arc<SshTunnelManager>,
    ) -> Self {
        Self {
            store: DbConnectionStore::new(&data_dir, secret_store),
            sidecars: SidecarRegistry::new(&data_dir),
            data_dir,
            ssh_tunnel_manager,
            env_service: None,
            connect_lock: Mutex::new(()),
            sessions: Mutex::new(HashMap::new()),
            transfers: Mutex::new(HashMap::new()),
        }
    }

    #[must_use]
    pub fn with_env_service(mut self, env_service: Arc<EnvService>) -> Self {
        self.env_service = Some(env_service);
        self
    }

    fn resolve_env_snapshot(&self) -> Option<ResolvedEnv> {
        self.env_service.as_ref().map(|svc| svc.get_or_probe())
    }

    #[must_use]
    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn list_connections(&self) -> Result<Vec<DbConnectionConfig>, AppError> {
        self.store.list()
    }

    pub fn list_connections_scoped(
        &self,
        project_root: Option<&str>,
    ) -> Result<Vec<DbConnectionConfig>, AppError> {
        self.store.list_scoped(project_root)
    }

    pub fn get_connection(&self, id: &str) -> Result<DbConnectionConfig, AppError> {
        self.store.get(id)
    }

    fn resolve_discovered_password(req: &DbConnectionSaveRequest) -> Option<String> {
        let src_id = req.discovered_source_id.as_deref()?;
        let root = req.config.pinned_project_roots.first()?;
        connections::resolve_discovered_env_password(Path::new(root), src_id)
    }

    pub fn save_connection(
        &self,
        mut req: DbConnectionSaveRequest,
    ) -> Result<DbConnectionConfig, AppError> {
        if req.password.as_deref().is_none_or(str::is_empty) && !req.clear_password {
            req.password = Self::resolve_discovered_password(&req);
        }
        self.store.save(req)
    }

    pub fn delete_connection(&self, id: &str) -> Result<(), AppError> {
        let _ = self.disconnect(id);
        self.store.delete(id)
    }

    pub fn parse_uri(&self, raw: &str) -> Result<DbParsedUri, AppError> {
        connections::parse_connection_uri(raw)
    }

    #[must_use]
    pub fn discover_project_sources(&self, project_root: &str) -> Vec<DbDiscoveredSource> {
        connections::discover_project_sources(Path::new(project_root))
    }

    #[must_use]
    pub fn scan_competitors(&self, home_dir: &Path) -> Vec<DbImportedConnectionCandidate> {
        let mut items = connections::scan_competitor_connections(home_dir);
        items.sort_by(|a, b| {
            let order = |app: DbCompetitorApp| match app {
                DbCompetitorApp::TablePlus => 0,
                DbCompetitorApp::SequelAce => 1,
                DbCompetitorApp::Dbeaver => 2,
            };
            order(a.app).cmp(&order(b.app)).then(a.name.cmp(&b.name))
        });
        items
    }

    pub fn driver_status(&self) -> Result<Vec<DbDriverStatusItem>, AppError> {
        self.sidecars.list_status()
    }

    pub fn install_driver(
        &self,
        engine: DbEngine,
        source_url_or_path: &str,
        expected_sha256: Option<&str>,
        version: Option<&str>,
    ) -> Result<DbDriverStatusItem, AppError> {
        self.sidecars
            .install_from_source(engine, source_url_or_path, expected_sha256, version)
    }

    pub fn test_connection(
        &self,
        req: &DbConnectionSaveRequest,
        path_env: Option<String>,
    ) -> Result<DbConnectionTestResult, AppError> {
        let cfg = &req.config;
        let pw = match req.password.as_deref().filter(|s| !s.is_empty()) {
            Some(p) => Some(p.to_string()),
            None => match Self::resolve_discovered_password(req) {
                Some(p) => Some(p),
                None => self.store.resolve_password(cfg)?,
            },
        };
        let (tunnel_id, eff_host, eff_port) = self.acquire_optional_tunnel(cfg, path_env)?;
        let res = match cfg.engine {
            DbEngine::Sqlite => SqliteDriver::test_connection(cfg),
            DbEngine::Postgres => {
                PostgresDriver::test_connection(cfg, pw, eff_host.as_deref(), eff_port)
            }
            DbEngine::Mysql => MysqlDriver::test_connection(cfg, pw, eff_host.as_deref(), eff_port),
            DbEngine::Redis => RedisDriver::test_connection(cfg, pw, eff_host.as_deref(), eff_port),
            eng => match self.sidecars.resolve_verified_binary(eng) {
                Ok(bin) => {
                    let mut cloned = cfg.clone();
                    if let Some(h) = eff_host {
                        cloned.host = Some(h);
                    }
                    if let Some(p) = eff_port {
                        cloned.port = Some(p);
                    }
                    SidecarDbDriver::new(bin, cloned, pw)
                        .with_env_map(self.resolve_env_snapshot().map(|e| e.env_map))
                        .test_connection()
                }
                Err(err) => DbConnectionTestResult {
                    ok: false,
                    latency_ms: 0,
                    server_version: None,
                    message: err.message,
                },
            },
        };
        if let Some(tid) = tunnel_id {
            let _ = self.ssh_tunnel_manager.release(&tid);
        }
        Ok(res)
    }

    pub fn connect(
        &self,
        connection_id: &str,
        path_env: Option<String>,
    ) -> Result<DbSessionStatus, AppError> {
        let _connect_guard = self
            .connect_lock
            .lock()
            .map_err(|_| AppError::new(ErrorCode::DbError, "DB connect lock poisoned"))?;
        if let Ok(guard) = self.sessions.lock() {
            if let Some(existing) = guard.get(connection_id) {
                return Ok(existing.status());
            }
        }
        let cfg = self.store.get(connection_id)?;
        let pw = self.store.resolve_password(&cfg)?;
        let (tunnel_id, eff_host, eff_port) = self.acquire_optional_tunnel(&cfg, path_env)?;
        let initial_ro = cfg.env_tag == DbEnvTag::Prod || cfg.read_only;

        let built = self.instantiate_driver(&cfg, pw, eff_host.as_deref(), eff_port, initial_ro);
        let (driver, redis_driver, server_version) = match built {
            Ok(ok) => ok,
            Err(err) => {
                if let Some(tid) = tunnel_id {
                    let _ = self.ssh_tunnel_manager.release(&tid);
                }
                return Err(err);
            }
        };

        let session = ActiveSession {
            config: cfg.clone(),
            driver,
            redis_driver,
            tunnel_id,
            tunnel_local_port: eff_port,
            effective_host: eff_host,
            effective_port: eff_port,
            server_version: Some(server_version),
            prod_unlocked_until_epoch: None,
        };
        let status = session.status();
        let mut guard = self
            .sessions
            .lock()
            .map_err(|_| AppError::new(ErrorCode::DbError, "DB sessions lock poisoned"))?;
        guard.insert(connection_id.to_string(), session);
        Ok(status)
    }

    pub fn disconnect(&self, connection_id: &str) -> Result<(), AppError> {
        let removed = self
            .sessions
            .lock()
            .map_err(|_| AppError::new(ErrorCode::DbError, "DB sessions lock poisoned"))?
            .remove(connection_id);
        if let Some(sess) = removed {
            if let Some(tid) = sess.tunnel_id {
                let _ = self.ssh_tunnel_manager.release(&tid);
            }
        }
        Ok(())
    }

    pub fn disconnect_all(&self) {
        if let Ok(mut guard) = self.sessions.lock() {
            for (_, sess) in guard.drain() {
                if let Some(tid) = sess.tunnel_id {
                    let _ = self.ssh_tunnel_manager.release(&tid);
                }
            }
        }
    }

    #[must_use]
    pub fn session_status(&self, connection_id: &str) -> DbSessionStatus {
        self.sessions
            .lock()
            .ok()
            .and_then(|g| g.get(connection_id).map(ActiveSession::status))
            .unwrap_or_else(|| DbSessionStatus {
                connection_id: connection_id.to_string(),
                connected: false,
                effective_read_only: true,
                prod_unlocked_until_epoch: None,
                tunnel_id: None,
                tunnel_local_port: None,
                server_version: None,
            })
    }

    pub fn unlock_prod_session(
        &self,
        connection_id: &str,
        confirm_name: &str,
        duration_secs: Option<u64>,
    ) -> Result<DbSessionStatus, AppError> {
        let mut guard = self
            .sessions
            .lock()
            .map_err(|_| AppError::new(ErrorCode::DbError, "DB sessions lock poisoned"))?;
        let sess = guard.get_mut(connection_id).ok_or_else(|| {
            AppError::with_param(
                ErrorCode::DbError,
                "Database session is not connected",
                "connectionId",
                connection_id,
            )
        })?;
        if confirm_name.trim() != sess.config.name.trim() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Typed confirmation does not match connection name",
            ));
        }
        let ttl = i64::try_from(duration_secs.unwrap_or(300).clamp(30, 1800)).unwrap_or(300);
        sess.prod_unlocked_until_epoch = Some(Utc::now().timestamp() + ttl);
        Ok(sess.status())
    }

    pub fn relock_prod_session(&self, connection_id: &str) -> Result<DbSessionStatus, AppError> {
        let mut guard = self
            .sessions
            .lock()
            .map_err(|_| AppError::new(ErrorCode::DbError, "DB sessions lock poisoned"))?;
        let sess = guard.get_mut(connection_id).ok_or_else(|| {
            AppError::with_param(
                ErrorCode::DbError,
                "Database session is not connected",
                "connectionId",
                connection_id,
            )
        })?;
        sess.prod_unlocked_until_epoch = None;
        Ok(sess.status())
    }

    fn resolve_session_driver(
        &self,
        connection_id: &str,
        path_env: Option<String>,
    ) -> Result<(Arc<dyn DbDriver>, DbConnectionConfig, bool), AppError> {
        let has_sess = self
            .sessions
            .lock()
            .is_ok_and(|g| g.contains_key(connection_id));
        if !has_sess {
            self.connect(connection_id, path_env)?;
        }
        let guard = self
            .sessions
            .lock()
            .map_err(|_| AppError::new(ErrorCode::DbError, "DB sessions lock poisoned"))?;
        let sess = guard
            .get(connection_id)
            .ok_or_else(|| AppError::new(ErrorCode::DbError, "Database session unavailable"))?;
        Ok((
            Arc::clone(&sess.driver),
            sess.config.clone(),
            sess.is_read_only_effective(),
        ))
    }

    fn resolve_redis_driver(
        &self,
        connection_id: &str,
        path_env: Option<String>,
    ) -> Result<(Arc<RedisDriver>, bool), AppError> {
        let has_sess = self
            .sessions
            .lock()
            .is_ok_and(|g| g.contains_key(connection_id));
        if !has_sess {
            self.connect(connection_id, path_env)?;
        }
        let guard = self
            .sessions
            .lock()
            .map_err(|_| AppError::new(ErrorCode::DbError, "DB sessions lock poisoned"))?;
        let sess = guard
            .get(connection_id)
            .ok_or_else(|| AppError::new(ErrorCode::DbError, "Database session unavailable"))?;
        let redis = sess.redis_driver.clone().ok_or_else(|| {
            AppError::new(
                ErrorCode::InvalidInput,
                "Connection is not a Redis instance",
            )
        })?;
        Ok((redis, sess.is_read_only_effective()))
    }

    pub fn inspect_schema(
        &self,
        connection_id: &str,
        target: Option<&str>,
        path_env: Option<String>,
    ) -> Result<DbSchemaTree, AppError> {
        let (drv, _, _) = self.resolve_session_driver(connection_id, path_env)?;
        drv.inspect_schema(target)
    }

    pub fn query_table_page(
        &self,
        req: &TablePageRequest,
        path_env: Option<String>,
    ) -> Result<QueryResultSet, AppError> {
        let (drv, _, _) = self.resolve_session_driver(&req.connection_id, path_env)?;
        drv.query_table_page(req)
    }

    pub fn execute_query(
        &self,
        connection_id: &str,
        query_id: &str,
        sql: &str,
        opts: &ExecOptions,
        path_env: Option<String>,
    ) -> Result<(DbQueryExecResult, DbConnectionConfig), AppError> {
        self.execute_query_with_mode(connection_id, query_id, sql, opts, path_env, false)
    }

    pub fn execute_query_with_mode(
        &self,
        connection_id: &str,
        query_id: &str,
        sql: &str,
        opts: &ExecOptions,
        path_env: Option<String>,
        force_read_only: bool,
    ) -> Result<(DbQueryExecResult, DbConnectionConfig), AppError> {
        let (drv, cfg, ro) = self.resolve_session_driver(connection_id, path_env)?;
        let res = drv.execute_query(query_id, sql, opts, ro || force_read_only)?;
        Ok((res, cfg))
    }

    pub fn cancel_running(&self, connection_id: &str, query_id: &str) -> Result<(), AppError> {
        let drv = self
            .sessions
            .lock()
            .ok()
            .and_then(|g| g.get(connection_id).map(|s| Arc::clone(&s.driver)));
        if let Some(d) = drv {
            d.cancel_running(query_id)?;
        }
        Ok(())
    }

    pub fn preview_mutations(
        &self,
        connection_id: &str,
        mutations: &[CellMutation],
    ) -> Result<DbMutationPreview, AppError> {
        let cfg = self.store.get(connection_id)?;
        let dialect = SqlDialect::from_engine(cfg.engine);
        let mut statements = Vec::with_capacity(mutations.len());
        let mut risk_kind = None;
        for m in mutations {
            let s = build_mutation_sql_preview(m, dialect)?;
            if risk_kind.is_none() {
                risk_kind = detect_unsafe_query(&s).map(|f| f.kind);
            }
            statements.push(s);
        }
        Ok(DbMutationPreview {
            statements,
            requires_unsafe_confirm: risk_kind.is_some(),
            risk_kind,
        })
    }

    pub fn apply_mutations(
        &self,
        connection_id: &str,
        mutations: &[CellMutation],
        path_env: Option<String>,
    ) -> Result<MutationReceipt, AppError> {
        let (drv, _, ro) = self.resolve_session_driver(connection_id, path_env)?;
        drv.apply_mutations(mutations, ro)
    }

    pub fn redis_scan(
        &self,
        req: &DbRedisScanRequest,
        path_env: Option<String>,
    ) -> Result<DbRedisScanResult, AppError> {
        let (drv, _) = self.resolve_redis_driver(&req.connection_id, path_env)?;
        drv.scan_keys(req)
    }

    pub fn redis_get(
        &self,
        connection_id: &str,
        key: &str,
        path_env: Option<String>,
    ) -> Result<DbRedisKeyDetail, AppError> {
        let (drv, _) = self.resolve_redis_driver(connection_id, path_env)?;
        drv.get_key_detail(key)
    }

    pub fn redis_update(
        &self,
        req: &DbRedisUpdateRequest,
        path_env: Option<String>,
    ) -> Result<(), AppError> {
        let (drv, ro) = self.resolve_redis_driver(&req.connection_id, path_env)?;
        drv.update_key(req, ro)
    }

    pub fn redis_delete(
        &self,
        connection_id: &str,
        key: &str,
        path_env: Option<String>,
    ) -> Result<(), AppError> {
        let (drv, ro) = self.resolve_redis_driver(connection_id, path_env)?;
        drv.delete_key(key, ro)
    }

    pub fn redis_exec(
        &self,
        connection_id: &str,
        command_line: &str,
        path_env: Option<String>,
    ) -> Result<DbRedisCommandResult, AppError> {
        let (drv, ro) = self.resolve_redis_driver(connection_id, path_env)?;
        drv.exec_command(command_line, ro)
    }

    pub fn preview_ddl(&self, spec: &DbTableDesignSpec) -> Result<DbDdlPreviewResult, AppError> {
        let cfg = self.store.get(&spec.connection_id)?;
        let existing = if spec.is_new_table {
            None
        } else {
            let target_name = spec
                .original_table_name
                .as_deref()
                .filter(|s| !s.is_empty())
                .unwrap_or(&spec.table_name);
            let drv = self
                .sessions
                .lock()
                .ok()
                .and_then(|g| g.get(&spec.connection_id).map(|s| Arc::clone(&s.driver)));
            drv.and_then(|d| {
                d.inspect_table(spec.schema.as_deref(), target_name)
                    .ok()
                    .flatten()
            })
        };
        dba::preview_table_ddl_with_existing(spec, cfg.engine, existing.as_ref())
    }

    pub fn schema_diff(
        &self,
        req: &DbSchemaDiffRequest,
        path_env: Option<String>,
    ) -> Result<DbSchemaDiffResult, AppError> {
        let (src_drv, src_cfg, _) =
            self.resolve_session_driver(&req.source_connection_id, path_env.clone())?;
        let (tgt_drv, tgt_cfg, _) =
            self.resolve_session_driver(&req.target_connection_id, path_env)?;
        let src_tree = src_drv.inspect_schema(req.source_schema.as_deref())?;
        let tgt_tree = tgt_drv.inspect_schema(req.target_schema.as_deref())?;
        Ok(dba::compute_schema_diff(
            src_cfg.name,
            &src_tree,
            req.source_schema.as_deref(),
            tgt_cfg.name,
            &tgt_tree,
            req.target_schema.as_deref(),
            tgt_cfg.engine,
        ))
    }

    pub fn export_data<F>(
        &self,
        req: &DbExportRequest,
        path_env: Option<&str>,
        on_progress: F,
    ) -> Result<DbExportResult, AppError>
    where
        F: FnMut(DbTransferProgressEvent),
    {
        let resolved_env = self.resolve_env_snapshot();
        let effective_path = resolved_env
            .as_ref()
            .and_then(|e| e.env_map.get("PATH").map(String::as_str))
            .filter(|s| !s.is_empty())
            .or(path_env)
            .map(ToString::to_string);
        let (drv, cfg, _) =
            self.resolve_session_driver(&req.connection_id, effective_path.clone())?;
        let pw = self.store.resolve_password(&cfg)?;
        let (eff_host, eff_port) = self
            .sessions
            .lock()
            .ok()
            .and_then(|g| {
                g.get(&req.connection_id)
                    .map(|s| (s.effective_host.clone(), s.effective_port))
            })
            .unwrap_or((None, None));
        let transfer_id = if req.transfer_id.trim().is_empty() {
            format!("tx-{}", uuid::Uuid::new_v4().simple())
        } else {
            req.transfer_id.clone()
        };
        let cancel_flag = self.register_transfer(&transfer_id)?;
        let res = dba::export_data(
            drv.as_ref(),
            &cfg,
            pw.as_deref(),
            eff_host.as_deref(),
            eff_port,
            resolved_env.as_ref(),
            effective_path.as_deref(),
            req,
            &cancel_flag,
            on_progress,
        );
        self.unregister_transfer(&transfer_id);
        res
    }

    pub fn import_data<F>(
        &self,
        req: &DbImportRequest,
        path_env: Option<&str>,
        on_progress: F,
    ) -> Result<DbImportResult, AppError>
    where
        F: FnMut(DbTransferProgressEvent),
    {
        let (drv, cfg, ro) =
            self.resolve_session_driver(&req.connection_id, path_env.map(ToString::to_string))?;
        let transfer_id = if req.transfer_id.trim().is_empty() {
            format!("tx-{}", uuid::Uuid::new_v4().simple())
        } else {
            req.transfer_id.clone()
        };
        let cancel_flag = self.register_transfer(&transfer_id)?;
        let res = dba::import_data(drv.as_ref(), &cfg, ro, req, &cancel_flag, on_progress);
        self.unregister_transfer(&transfer_id);
        res
    }

    pub fn cancel_transfer(&self, transfer_id: &str) {
        if let Ok(guard) = self.transfers.lock() {
            if let Some(flag) = guard.get(transfer_id) {
                flag.store(true, Ordering::Release);
            }
        }
    }

    pub fn mcp_status(&self) -> Result<DbMcpStatus, AppError> {
        self.mcp_status_scoped(None)
    }

    pub fn mcp_status_scoped(&self, project_root: Option<&str>) -> Result<DbMcpStatus, AppError> {
        let source = if project_root.is_some() {
            self.store.list_scoped(project_root)?
        } else {
            self.store.list()?
        };
        let authorized_connection_ids: Vec<String> = source
            .into_iter()
            .filter(|c| c.mcp_readonly_allowed && c.env_tag != DbEnvTag::Prod)
            .map(|c| c.id)
            .collect();
        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(PathBuf::from))
            .unwrap_or_else(|| PathBuf::from("/usr/local/bin"));
        let mcp_bin_name = if cfg!(windows) {
            "aiter-mcp.exe"
        } else {
            "aiter-mcp"
        };
        let candidate = exe_dir.join(mcp_bin_name);
        let binary_available = candidate.is_file();
        Ok(DbMcpStatus {
            binary_path: candidate.to_string_lossy().to_string(),
            binary_available,
            authorized_connection_ids,
            max_rows: mcp::MCP_MAX_ROWS,
            timeout_secs: mcp::MCP_TIMEOUT_SECS,
            prod_hard_blocked: true,
        })
    }

    fn register_transfer(&self, transfer_id: &str) -> Result<Arc<AtomicBool>, AppError> {
        let mut active = self.transfers.lock().map_err(|_| {
            AppError::new(ErrorCode::InternalError, "Transfer registry unavailable")
        })?;
        if active.contains_key(transfer_id) {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Transfer is already in progress",
            ));
        }
        let flag = Arc::new(AtomicBool::new(false));
        active.insert(transfer_id.to_string(), Arc::clone(&flag));
        Ok(flag)
    }

    fn unregister_transfer(&self, transfer_id: &str) {
        if let Ok(mut g) = self.transfers.lock() {
            g.remove(transfer_id);
        }
    }

    fn acquire_optional_tunnel(
        &self,
        cfg: &DbConnectionConfig,
        path_env: Option<String>,
    ) -> Result<TunnelEndpoint, AppError> {
        let Some(ssh_host_id) = cfg.ssh_host_id.as_deref().filter(|s| !s.trim().is_empty()) else {
            return Ok((None, cfg.host.clone(), cfg.port));
        };
        let remote_host = cfg
            .host
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("127.0.0.1")
            .to_string();
        let remote_port = cfg.port.unwrap_or(match cfg.engine {
            DbEngine::Mysql => 3306,
            DbEngine::Redis => 6379,
            DbEngine::Mongodb => 27017,
            DbEngine::Clickhouse => 8123,
            DbEngine::Mssql => 1433,
            _ => 5432,
        });
        let resolved = self.resolve_env_snapshot();
        let mut env_map = resolved.map(|e| e.env_map);
        if let Some(pe) = path_env {
            let map = env_map.get_or_insert_with(HashMap::new);
            map.entry("PATH".to_string()).or_insert(pe);
        }
        let info = self.ssh_tunnel_manager.acquire_with_env(
            &SshTunnelAcquireRequest {
                host_id: ssh_host_id.to_string(),
                remote_host,
                remote_port,
                local_port: None,
            },
            env_map,
        )?;
        Ok((
            Some(info.tunnel_id),
            Some(info.local_host),
            Some(info.local_port),
        ))
    }

    fn instantiate_driver(
        &self,
        cfg: &DbConnectionConfig,
        pw: Option<String>,
        eff_host: Option<&str>,
        eff_port: Option<u16>,
        read_only: bool,
    ) -> Result<InstantiatedDriver, AppError> {
        match cfg.engine {
            DbEngine::Sqlite => {
                let (d, ver) = SqliteDriver::connect(cfg, read_only)?;
                Ok((Arc::new(d), None, ver))
            }
            DbEngine::Postgres => {
                let (d, ver) = PostgresDriver::connect_and_probe(cfg, pw, eff_host, eff_port)?;
                Ok((Arc::new(d), None, ver))
            }
            DbEngine::Mysql => {
                let (d, ver) = MysqlDriver::connect_and_probe(cfg, pw, eff_host, eff_port)?;
                Ok((Arc::new(d), None, ver))
            }
            DbEngine::Redis => {
                let (d, ver) = RedisDriver::connect_and_probe(cfg, pw, eff_host, eff_port)?;
                let arc = Arc::new(d);
                let trait_arc: Arc<dyn DbDriver> = arc.clone();
                Ok((trait_arc, Some(arc), ver))
            }
            eng => {
                let bin = self.sidecars.resolve_verified_binary(eng)?;
                let mut cloned = cfg.clone();
                if let Some(h) = eff_host {
                    cloned.host = Some(h.to_string());
                }
                if let Some(p) = eff_port {
                    cloned.port = Some(p);
                }
                let d = SidecarDbDriver::new(bin, cloned, pw)
                    .with_env_map(self.resolve_env_snapshot().map(|e| e.env_map));
                let probe = d.test_connection();
                if !probe.ok {
                    return Err(AppError::new(ErrorCode::DbDriverError, probe.message));
                }
                Ok((
                    Arc::new(d),
                    None,
                    probe
                        .server_version
                        .unwrap_or_else(|| "Sidecar".to_string()),
                ))
            }
        }
    }
}
