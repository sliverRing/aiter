import type {
  CellMutation,
  DbConnectionConfig,
  DbConnectionSaveRequest,
  DbConnectionTestResult,
  DbDdlPreviewResult,
  DbDiscoveredSource,
  DbDriverStatusItem,
  DbEngine,
  DbExportRequest,
  DbExportResult,
  DbImportRequest,
  DbImportResult,
  DbImportedConnectionCandidate,
  DbMcpStatus,
  DbMutationPreview,
  DbParsedUri,
  DbQueryExecResult,
  DbQueryHistoryEntry,
  DbRedisCommandResult,
  DbRedisKeyDetail,
  DbRedisScanRequest,
  DbRedisScanResult,
  DbRedisUpdateRequest,
  DbSchemaDiffRequest,
  DbSchemaDiffResult,
  DbSchemaTree,
  DbSessionStatus,
  DbTableDesignSpec,
  ExecOptions,
  MutationReceipt,
  QueryResultSet,
  TablePageRequest,
} from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function dbConnectionsList(
  projectRoot?: string | null,
): Promise<DbConnectionConfig[]> {
  return invokeCommand<DbConnectionConfig[]>('db_connections_list', {
    projectRoot: projectRoot ?? null,
  });
}

export async function dbConnectionSave(req: DbConnectionSaveRequest): Promise<DbConnectionConfig> {
  return invokeCommand<DbConnectionConfig>('db_connection_save', { req });
}

export async function dbConnectionDelete(id: string): Promise<void> {
  return invokeCommand<void>('db_connection_delete', { id });
}

export async function dbConnectionTest(
  req: DbConnectionSaveRequest,
): Promise<DbConnectionTestResult> {
  return invokeCommand<DbConnectionTestResult>('db_connection_test', { req });
}

export async function dbParseUri(raw: string): Promise<DbParsedUri> {
  return invokeCommand<DbParsedUri>('db_parse_uri', { raw });
}

export async function dbDiscoverProjectSources(projectRoot: string): Promise<DbDiscoveredSource[]> {
  return invokeCommand<DbDiscoveredSource[]>('db_discover_project_sources', { projectRoot });
}

export async function dbImportCompetitorScan(): Promise<DbImportedConnectionCandidate[]> {
  return invokeCommand<DbImportedConnectionCandidate[]>('db_import_competitor_scan');
}

export async function dbDriverStatus(): Promise<DbDriverStatusItem[]> {
  return invokeCommand<DbDriverStatusItem[]>('db_driver_status');
}

export async function dbDriverInstall(
  engine: DbEngine,
  sourceUrlOrPath: string,
  expectedSha256?: string | null,
  version?: string | null,
): Promise<DbDriverStatusItem> {
  return invokeCommand<DbDriverStatusItem>('db_driver_install', {
    engine,
    sourceUrlOrPath,
    expectedSha256: expectedSha256 ?? null,
    version: version ?? null,
  });
}

export async function dbConnect(connectionId: string): Promise<DbSessionStatus> {
  return invokeCommand<DbSessionStatus>('db_connect', { connectionId });
}

export async function dbDisconnect(connectionId: string): Promise<void> {
  return invokeCommand<void>('db_disconnect', { connectionId });
}

export async function dbSessionStatus(connectionId: string): Promise<DbSessionStatus> {
  return invokeCommand<DbSessionStatus>('db_session_status', { connectionId });
}

export async function dbProdUnlock(
  connectionId: string,
  confirmName: string,
  durationSecs?: number | null,
): Promise<DbSessionStatus> {
  return invokeCommand<DbSessionStatus>('db_prod_unlock', {
    connectionId,
    confirmName,
    durationSecs: durationSecs ?? null,
  });
}

export async function dbProdRelock(connectionId: string): Promise<DbSessionStatus> {
  return invokeCommand<DbSessionStatus>('db_prod_relock', { connectionId });
}

export async function dbSchemaTree(
  connectionId: string,
  target?: string | null,
): Promise<DbSchemaTree> {
  return invokeCommand<DbSchemaTree>('db_schema_tree', {
    connectionId,
    target: target ?? null,
  });
}

export async function dbTablePage(req: TablePageRequest): Promise<QueryResultSet> {
  return invokeCommand<QueryResultSet>('db_table_page', { req });
}

export async function dbQueryExec(
  connectionId: string,
  queryId: string,
  sql: string,
  opts?: ExecOptions | null,
): Promise<DbQueryExecResult> {
  return invokeCommand<DbQueryExecResult>('db_query_exec', {
    connectionId,
    queryId,
    sql,
    opts: opts ?? null,
  });
}

export async function dbQueryCancel(connectionId: string, queryId: string): Promise<void> {
  return invokeCommand<void>('db_query_cancel', { connectionId, queryId });
}

export async function dbPreviewMutations(
  connectionId: string,
  mutations: CellMutation[],
): Promise<DbMutationPreview> {
  return invokeCommand<DbMutationPreview>('db_preview_mutations', { connectionId, mutations });
}

export async function dbApplyMutations(
  connectionId: string,
  mutations: CellMutation[],
): Promise<MutationReceipt> {
  return invokeCommand<MutationReceipt>('db_apply_mutations', { connectionId, mutations });
}

export async function dbRedisScan(req: DbRedisScanRequest): Promise<DbRedisScanResult> {
  return invokeCommand<DbRedisScanResult>('db_redis_scan', { req });
}

export async function dbRedisGet(connectionId: string, key: string): Promise<DbRedisKeyDetail> {
  return invokeCommand<DbRedisKeyDetail>('db_redis_get', { connectionId, key });
}

export async function dbRedisUpdate(req: DbRedisUpdateRequest): Promise<void> {
  return invokeCommand<void>('db_redis_update', { req });
}

export async function dbRedisDelete(connectionId: string, key: string): Promise<void> {
  return invokeCommand<void>('db_redis_delete', { connectionId, key });
}

export async function dbRedisExec(
  connectionId: string,
  commandLine: string,
): Promise<DbRedisCommandResult> {
  return invokeCommand<DbRedisCommandResult>('db_redis_exec', { connectionId, commandLine });
}

export async function dbQueryHistorySearch(
  query: string,
  connectionId?: string | null,
  favoritesOnly = false,
  limit = 50,
): Promise<DbQueryHistoryEntry[]> {
  return invokeCommand<DbQueryHistoryEntry[]>('db_query_history_search', {
    query,
    connectionId: connectionId ?? null,
    favoritesOnly,
    limit,
  });
}

export async function dbQueryHistoryToggleFavorite(id: string): Promise<boolean> {
  return invokeCommand<boolean>('db_query_history_toggle_favorite', { id });
}

export async function dbQueryHistoryDelete(id: string): Promise<void> {
  return invokeCommand<void>('db_query_history_delete', { id });
}

export async function dbDdlPreview(spec: DbTableDesignSpec): Promise<DbDdlPreviewResult> {
  return invokeCommand<DbDdlPreviewResult>('db_ddl_preview', { spec });
}

export async function dbSchemaDiff(req: DbSchemaDiffRequest): Promise<DbSchemaDiffResult> {
  return invokeCommand<DbSchemaDiffResult>('db_schema_diff', { req });
}

export async function dbExportData(req: DbExportRequest): Promise<DbExportResult> {
  return invokeCommand<DbExportResult>('db_export_data', { req });
}

export async function dbImportData(req: DbImportRequest): Promise<DbImportResult> {
  return invokeCommand<DbImportResult>('db_import_data', { req });
}

export async function dbTransferCancel(transferId: string): Promise<void> {
  return invokeCommand<void>('db_transfer_cancel', { transferId });
}

export async function dbMcpStatus(projectRoot?: string | null): Promise<DbMcpStatus> {
  return invokeCommand<DbMcpStatus>('db_mcp_status', {
    projectRoot: projectRoot ?? null,
  });
}
