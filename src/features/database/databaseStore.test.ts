import { beforeEach, describe, expect, it, vi } from 'vitest';

const ipcMocks = vi.hoisted(() => ({
  dbConnectionsList: vi.fn(),
  dbConnect: vi.fn(),
  dbDisconnect: vi.fn(),
  dbSchemaTree: vi.fn(),
  dbSessionStatus: vi.fn(),
  dbProdUnlock: vi.fn(),
  dbProdRelock: vi.fn(),
}));

vi.mock('@/core/ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core/ipc')>();
  return {
    ...actual,
    dbConnectionsList: ipcMocks.dbConnectionsList,
    dbConnect: ipcMocks.dbConnect,
    dbDisconnect: ipcMocks.dbDisconnect,
    dbSchemaTree: ipcMocks.dbSchemaTree,
    dbSessionStatus: ipcMocks.dbSessionStatus,
    dbProdUnlock: ipcMocks.dbProdUnlock,
    dbProdRelock: ipcMocks.dbProdRelock,
    dbDiscoverProjectSources: vi.fn(async () => []),
    dbDriverStatus: vi.fn(async () => []),
  };
});

import type { DbConnectionConfig, DbSessionStatus } from '@/core/contracts/generated';
import { useDatabaseStore } from './store';

const PROD_CONN: DbConnectionConfig = {
  id: 'db-prod-1',
  name: 'Prod DB',
  engine: 'postgres',
  envTag: 'prod',
  host: 'db.internal',
  port: 5432,
  database: 'app',
  username: 'readonly',
  filePath: null,
  sslMode: 'verify-full',
  caCertPath: null,
  sshHostId: null,
  secretRefId: null,
  tlsSecretRefId: null,
  readOnly: true,
  mcpReadonlyAllowed: false,
  pinnedProjectRoots: ['/proj'],
  workbenchVisible: false,
  redisDb: null,
  extraParams: {},
};

const LOCKED_SESSION: DbSessionStatus = {
  connectionId: 'db-prod-1',
  connected: true,
  effectiveReadOnly: true,
  prodUnlockedUntilEpoch: null,
  tunnelId: null,
  tunnelLocalPort: null,
  serverVersion: 'PostgreSQL 16',
};

describe('useDatabaseStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useDatabaseStore.setState({
      projectRoot: null,
      connections: [],
      sessions: {},
      schemas: {},
      loadingSchemas: {},
      discoveredSources: [],
      drivers: [],
      loading: false,
    });
  });

  it('hydrates project connections, connects, inspects schema, and unlocks/relocks prod', async () => {
    ipcMocks.dbConnectionsList.mockResolvedValue([PROD_CONN]);
    ipcMocks.dbConnect.mockResolvedValue(LOCKED_SESSION);
    ipcMocks.dbSchemaTree.mockResolvedValue({
      connectionId: 'db-prod-1',
      engine: 'postgres',
      databaseName: 'app',
      schemas: [{ schemaName: 'public', tables: [], views: [], routines: [] }],
      fetchedAtEpoch: BigInt(1000),
    });
    ipcMocks.dbProdUnlock.mockResolvedValue({
      ...LOCKED_SESSION,
      effectiveReadOnly: false,
      prodUnlockedUntilEpoch: BigInt(9_999_999_999),
    });
    ipcMocks.dbProdRelock.mockResolvedValue(LOCKED_SESSION);

    const store = useDatabaseStore.getState();
    await store.initForProject('/proj');
    expect(useDatabaseStore.getState().connections).toHaveLength(1);

    const tree = await store.connectAndInspect('db-prod-1');
    expect(tree?.schemas[0]?.schemaName).toBe('public');
    expect(useDatabaseStore.getState().sessions['db-prod-1']?.effectiveReadOnly).toBe(true);

    await store.unlockProd('db-prod-1', 'Prod DB');
    expect(useDatabaseStore.getState().sessions['db-prod-1']?.effectiveReadOnly).toBe(false);

    await store.relockProd('db-prod-1');
    expect(useDatabaseStore.getState().sessions['db-prod-1']?.effectiveReadOnly).toBe(true);

    ipcMocks.dbDisconnect.mockResolvedValue(undefined);
    await store.disconnectConnection('db-prod-1');
    expect(useDatabaseStore.getState().sessions['db-prod-1']).toBeUndefined();
  });
});
