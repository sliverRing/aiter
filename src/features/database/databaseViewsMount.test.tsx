// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  DbConnectionConfig,
  DbImportRequest,
  DbSchemaTree,
  QueryResultSet,
} from '@/core/contracts/generated';

const ipcMocks = vi.hoisted(() => ({
  dbImportData: vi.fn(async (_req: DbImportRequest) => ({
    rowsImported: 1n,
    engineMode: 'rust-stream',
  })),

  clipboardWriteText: vi.fn(async (_text: string) => {}),
  dbTablePage: vi.fn<() => Promise<QueryResultSet>>(),
  dbDdlPreview: vi.fn(async () => ({ sql: 'CREATE TABLE "users" ("id" INTEGER PRIMARY KEY);' })),
  dbRedisScan: vi.fn(async () => ({ nextCursor: '0', keys: [{ key: 'session:1', ttlSecs: 60n }] })),
  dbSchemaDiff: vi.fn(async () => ({ items: [], migrationSql: '-- in sync' })),
  dbQueryHistorySearch: vi.fn(async () => []),
  dbMcpStatus: vi.fn(async () => ({
    binaryPath: '/tmp/aiter-mcp',
    authorizedCount: 1,
    SnippetJson: '{}',
  })),
}));

vi.mock('@/core/ipc', () => ({
  getCurrentWindowLabel: () => 'main',
  windowSetVibrancy: vi.fn(async () => {}),
  settingsSave: vi.fn(async () => {}),
  clipboardWriteText: ipcMocks.clipboardWriteText,
  normalizeIpcError: (err: unknown) => ({
    code: 'INTERNAL_ERROR',
    message: err instanceof Error ? err.message : String(err),
    params: null,
  }),
  dbConnectionsList: vi.fn(async () => [TEST_CONN]),
  dbDiscoverProjectSources: vi.fn(async () => []),
  dbDriverStatus: vi.fn(async () => [
    {
      engine: 'postgres',
      tier: 'builtin',
      installed: true,
      capabilities: { supportsAtomicReplace: true },
    },
  ]),
  pickExecutableFile: vi.fn(async () => '/tmp/import.sql'),
  dbImportData: ipcMocks.dbImportData,
  dbMcpStatus: ipcMocks.dbMcpStatus,
  dbTablePage: ipcMocks.dbTablePage,
  dbPreviewMutations: vi.fn(async () => ({ statements: [] })),
  dbApplyMutations: vi.fn(async () => ({ appliedRows: 1n })),
  dbQueryExec: vi.fn(async () => ({
    resultSets: [],
    affectedRows: 0n,
    elapsedMs: 2n,
    requiresUnsafeConfirm: false,
    riskKind: null,
    riskPreviewSql: null,
  })),
  dbQueryCancel: vi.fn(async () => {}),
  dbQueryHistorySearch: ipcMocks.dbQueryHistorySearch,
  dbQueryHistoryDelete: vi.fn(async () => {}),
  dbQueryHistoryToggleFavorite: vi.fn(async () => false),
  dbDdlPreview: ipcMocks.dbDdlPreview,
  dbSchemaDiff: ipcMocks.dbSchemaDiff,
  dbRedisScan: ipcMocks.dbRedisScan,
  dbRedisGet: vi.fn(async () => ({
    key: 'session:1',
    valueType: 'string',
    ttlSecs: 60n,
    stringValue: 'ok',
    entries: [],
    truncated: false,
  })),
  dbRedisUpdate: vi.fn(async () => {}),
  dbRedisDelete: vi.fn(async () => {}),
  dbRedisExec: vi.fn(async () => ({ output: 'PONG' })),
  onDbTransferProgress: vi.fn(async () => () => {}),
  subscribeTauriEvent: vi.fn(() => () => {}),
  fsReadFile: vi.fn(),
  fsReadFileChunk: vi.fn(),
  fsWriteFile: vi.fn(),
  fsFormatFile: vi.fn(),
  gitDiffFile: vi.fn(),
  gitCommitDiff: vi.fn(),
  gitDiscardFile: vi.fn(),
  gitApplyHunk: vi.fn(),
  lspDetect: vi.fn(async () => []),
  lspStart: vi.fn(),
  lspStop: vi.fn(),
  lspRpcSend: vi.fn(),
  ideBridgeSyncContext: vi.fn(async () => {}),
  windowDetachPeek: vi.fn(),
}));

const TEST_CONN: DbConnectionConfig = {
  id: 'conn-pg',
  name: 'Local PG',
  engine: 'postgres',
  envTag: 'dev',
  host: '127.0.0.1',
  port: 5432,
  database: 'app_dev',
  username: 'postgres',
  filePath: null,
  sslMode: 'disable',
  caCertPath: null,
  sshHostId: null,
  secretRefId: null,
  tlsSecretRefId: null,
  readOnly: false,
  mcpReadonlyAllowed: true,
  pinnedProjectRoots: ['/repo/aiter'],
  workbenchVisible: false,
  redisDb: null,
  extraParams: {},
};

const TEST_SCHEMA: DbSchemaTree = {
  connectionId: 'conn-pg',
  engine: 'postgres',
  databaseName: 'app_dev',
  fetchedAtEpoch: 1700000000n,
  schemas: [
    {
      schemaName: 'public',
      views: [],
      routines: [],
      tables: [
        {
          schema: 'public',
          name: 'users',
          kind: 'table',
          ddl: null,
          estimatedRows: 2n,
          indexes: [],
          foreignKeys: [],
          triggers: [],
          columns: [
            {
              name: 'id',
              dataType: 'int4',
              nullable: false,
              defaultValue: null,
              isPrimaryKey: true,
              isAutoIncrement: true,
              comment: null,
            },
            {
              name: 'email',
              dataType: 'character varying(128)',
              nullable: false,
              defaultValue: null,
              isPrimaryKey: false,
              isAutoIncrement: false,
              comment: '用户登录邮箱',
            },
          ],
        },
        {
          schema: 'public',
          name: 'dj_role',
          kind: 'table',
          ddl: null,
          estimatedRows: 2n,
          indexes: [],
          foreignKeys: [],
          triggers: [],
          columns: [
            {
              name: 'id',
              dataType: 'int4',
              nullable: false,
              defaultValue: null,
              isPrimaryKey: true,
              isAutoIncrement: true,
              comment: null,
            },
          ],
        },
      ],
    },
  ],
};

import { translate } from '@/core/i18n';
import {
  EmbeddedWorkbenchPane,
  GlassPeekPanel,
  usePeekStore,
  useWorkbenchPanesStore,
} from '@/features/peek';
import { useWorkspaceStore } from '@/features/workspace';
import { DatabaseSidebarPane } from './DatabaseSidebarPane';
import { DbMcpModal } from './DbMcpModal';
import { DbSchemaDiffModal } from './DbSchemaDiffModal';
import { DbTransferModal } from './DbTransferModal';
import { useDatabaseStore } from './store';

describe('Real DOM client mount lifecycle for Database & Glass views (useEffect loop guard)', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    ipcMocks.dbTablePage.mockResolvedValue({
      columns: [
        {
          name: 'id',
          dataType: 'int4',
          isPrimaryKey: true,
          fkTargetSchema: null,
          fkTargetTable: null,
          fkTargetColumn: null,
          nullable: false,
          comment: null,
        },
        {
          name: 'email',
          dataType: 'character varying(128)',
          isPrimaryKey: false,
          fkTargetSchema: null,
          fkTargetTable: null,
          fkTargetColumn: null,
          nullable: false,
          comment: '用户登录邮箱',
        },
      ],
      rows: [
        [
          { cellType: 'int', text: '1', isNull: false },
          { cellType: 'text', text: 'dev@aiter.local', isNull: false },
        ],
      ],
      affectedRows: 0n,
      totalRows: 1n,
      truncated: false,
      elapsedMs: 3n,
      sourceTable: 'users',
      sourceSchema: 'public',
    });
    useWorkspaceStore.setState({
      projectRoot: '/repo/aiter',
      workspaceKind: 'local-project',
      confirmRequest: null,
    });
    usePeekStore.getState().reset();
    useWorkbenchPanesStore.getState().reset();
    useDatabaseStore.setState({
      transferModalOpen: false,
      transferInitialTable: null,
      drivers: [],
      connections: [TEST_CONN],
      schemas: { 'conn-pg': TEST_SCHEMA },
      sessions: {
        'conn-pg': {
          connectionId: 'conn-pg',
          connected: true,
          effectiveReadOnly: false,
          prodUnlockedUntilEpoch: null,
          tunnelId: null,
          tunnelLocalPort: null,
          serverVersion: '16.2',
        },
      },
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  const transferButton = (label: string) =>
    Array.from(document.querySelectorAll('button')).find(
      (el) => el.getAttribute('aria-label') === label || el.textContent?.trim() === label,
    );

  const click = async (label: string) => {
    const button = transferButton(label);
    expect(button, label).toBeDefined();
    await act(async () => {
      button?.click();
    });
  };

  const openImportForm = async () => {
    useDatabaseStore
      .getState()
      .openTransferModal({ connectionId: TEST_CONN.id, table: 'users', schema: 'public' });
    await act(async () => {
      root.render(<DbTransferModal />);
    });
    await click(translate()('db.transferDirectionImport'));
  };

  it('submits SQL import without the clear-table intent from the previous format', async () => {
    const t = translate();
    await openImportForm();
    await click(t('db.transferTruncateBefore'));
    await click(t('db.transferFormatLabel'));
    await click('SQL Dump / INSERT');
    expect(document.querySelector('[role="switch"]')).toBeNull();
    await click(t('db.transferPickFile'));
    await click(t('db.transferStartBtn'));
    expect(ipcMocks.dbImportData).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: TEST_CONN.id,
        format: 'sql',
        truncateBefore: false,
      }),
    );
    expect(useWorkspaceStore.getState().confirmRequest).toBeNull();
  });

  it('requires a new confirmation after changing the table or reopening the form', async () => {
    const t = translate();
    await openImportForm();
    await click(t('db.transferPickFile'));
    await click(t('db.transferTruncateBefore'));
    await click(t('db.transferStartBtn'));
    const old = useWorkspaceStore.getState().confirmRequest;
    expect(old?.body).toContain('public / users');
    expect(ipcMocks.dbImportData).not.toHaveBeenCalled();

    await click(t('db.openTable'));
    await click('dj_role');
    await act(async () => {
      await old?.onConfirm();
    });
    expect(ipcMocks.dbImportData).not.toHaveBeenCalled();
    expect(transferButton(t('db.transferTruncateBefore'))?.getAttribute('aria-checked')).toBe(
      'false',
    );
    await click(t('db.transferTruncateBefore'));
    await click(t('db.transferStartBtn'));
    const other = useWorkspaceStore.getState().confirmRequest;
    expect(other?.body).toContain('public / dj_role');
    await act(async () => {
      await other?.onConfirm();
    });
    expect(ipcMocks.dbImportData).toHaveBeenCalledTimes(1);
    expect(ipcMocks.dbImportData).toHaveBeenCalledWith(
      expect.objectContaining({ table: 'dj_role', schema: 'public', truncateBefore: true }),
    );
    await act(async () => {
      useDatabaseStore
        .getState()
        .openTransferModal({ connectionId: TEST_CONN.id, table: 'dj_role', schema: 'public' });
    });
    expect(transferButton(t('db.transferTruncateBefore'))?.getAttribute('aria-checked')).toBe(
      'false',
    );
    await act(async () => {
      await other?.onConfirm();
    });
    expect(ipcMocks.dbImportData).toHaveBeenCalledTimes(1);
  });

  it('invalidates a pending replacement when its table disappears or its driver loses the capability', async () => {
    const t = translate();
    await openImportForm();
    await click(t('db.transferPickFile'));
    await click(t('db.transferTruncateBefore'));
    await click(t('db.transferStartBtn'));
    const old = useWorkspaceStore.getState().confirmRequest;
    expect(old).not.toBeNull();
    await act(async () => {
      useDatabaseStore.setState({ drivers: [] });
    });
    expect(transferButton(t('db.transferTruncateBefore'))).toBeUndefined();
    await act(async () => {
      await old?.onConfirm();
    });
    const withoutUsers = {
      ...TEST_SCHEMA,
      schemas: TEST_SCHEMA.schemas.map((s) => ({
        ...s,
        tables: s.tables.filter((tbl) => tbl.name !== 'users'),
      })),
    };
    await act(async () => {
      useDatabaseStore.setState({ schemas: { [TEST_CONN.id]: withoutUsers } });
    });
    expect(transferButton(t('db.transferStartBtn'))?.disabled).toBe(true);
    expect(ipcMocks.dbImportData).not.toHaveBeenCalled();
    await click(t('db.openTable'));
    await click('dj_role');
    await click(t('db.transferStartBtn'));
    expect(ipcMocks.dbImportData).toHaveBeenCalledWith(
      expect.objectContaining({ table: 'dj_role', schema: 'public', truncateBefore: false }),
    );
  });

  it('mounts GlassPeekPanel with db-table, db-console, db-designer, db-er, and db-redis without infinite render loops', async () => {
    usePeekStore.getState().openDbTab({
      kind: 'db-table',
      title: 'users',
      connectionId: 'conn-pg',
      schemaName: 'public',
      tableName: 'users',
    });

    await act(async () => {
      root.render(<GlassPeekPanel />);
    });
    expect(ipcMocks.dbTablePage).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('dev@aiter.local');
    expect(host.textContent).not.toContain('复制行');
    expect(host.textContent).not.toContain('Copy Row');

    // Column header shows compact type badge + clean column name without inline dataType crowding, while hover tooltip carries type + comment
    const emailHeader = host.querySelector<HTMLButtonElement>('button[data-db-col-header="email"]');
    expect(emailHeader).not.toBeNull();
    expect(emailHeader?.textContent).toContain('email');
    expect(emailHeader?.textContent).not.toContain('character varying');
    expect(emailHeader?.querySelector('.db-type-pill')?.textContent).toBe('Aa');
    expect(emailHeader?.getAttribute('data-tooltip')).toContain('character varying(128)');
    expect(emailHeader?.getAttribute('data-tooltip')).toContain('用户登录邮箱');

    // Single-clicking a cell focuses it with data-active="true" without involuntarily popping open the side inspector drawer
    const targetCell = host.querySelector<HTMLElement>('[data-db-cell="0:1"]');
    expect(targetCell).not.toBeNull();
    await act(async () => {
      targetCell?.click();
    });
    expect(targetCell?.getAttribute('data-active')).toBe('true');
    expect(host.querySelector('.drawer-slide-right')).toBeNull();

    // Switching in-tab SegmentedControl to Structure & DDL views works inline
    const segBtns = Array.from(host.querySelectorAll<HTMLButtonElement>('button'));
    const structureBtn = segBtns.find(
      (b) => b.textContent?.trim() === 'Structure' || b.textContent?.trim() === '结构',
    );
    const dataBtn = segBtns.find(
      (b) => b.textContent?.trim() === 'Data' || b.textContent?.trim() === '数据',
    );
    expect(structureBtn).toBeDefined();
    await act(async () => {
      structureBtn?.click();
    });
    expect(host.textContent).toContain('用户登录邮箱');
    await act(async () => {
      dataBtn?.click();
    });

    // Right-clicking any table cell opens context menu with Copy Value / Copy Row / Copy Column
    const refreshedTargetCell = host.querySelector<HTMLElement>('[data-db-cell="0:1"]');
    expect(refreshedTargetCell).not.toBeNull();
    await act(async () => {
      refreshedTargetCell?.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 160,
          clientY: 120,
        }),
      );
    });
    const copyValueBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-ctx-action="copy-value"]',
    );
    const copyRowBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-ctx-action="copy-row"]',
    );
    const copyColBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-ctx-action="copy-column"]',
    );
    expect(copyValueBtn).not.toBeNull();
    expect(copyRowBtn).not.toBeNull();
    expect(copyColBtn).not.toBeNull();

    await act(async () => {
      copyValueBtn?.click();
    });
    expect(ipcMocks.clipboardWriteText).toHaveBeenLastCalledWith('dev@aiter.local');

    await act(async () => {
      refreshedTargetCell?.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 160,
          clientY: 120,
        }),
      );
    });
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-ctx-action="copy-column"]')?.click();
    });
    expect(ipcMocks.clipboardWriteText).toHaveBeenLastCalledWith('dev@aiter.local');

    // Bottom SQL drawer starts collapsed by default; clicking expands CodeMirror SQL editor and collapses cleanly
    const expandBtn = host.querySelector<HTMLButtonElement>(
      'button[data-sql-drawer-toggle="true"]',
    );
    expect(expandBtn).not.toBeNull();
    expect(expandBtn?.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('.cm-editor')).toBeNull();

    await act(async () => {
      expandBtn?.click();
    });
    expect(host.querySelector('.cm-editor')).not.toBeNull();

    const collapseBtn = host.querySelector<HTMLButtonElement>(
      'button[data-sql-drawer-toggle="true"]',
    );
    expect(collapseBtn?.getAttribute('aria-expanded')).toBe('true');
    await act(async () => {
      collapseBtn?.click();
    });
    expect(host.querySelector('.cm-editor')).toBeNull();

    // Switching to DDL view renders CodeMirror with line numbers and SQL syntax highlighting
    const ddlTabBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === 'DDL',
    );
    expect(ddlTabBtn).toBeDefined();
    await act(async () => {
      ddlTabBtn?.click();
    });
    const ddlBlock = host.querySelector('[data-sql-code-block="true"]');
    expect(ddlBlock).not.toBeNull();
    expect(ddlBlock?.querySelector('.cm-lineNumbers')).not.toBeNull();
    expect(ddlBlock?.querySelector('.cm-lineWrapping')).not.toBeNull();
    expect(ddlBlock?.querySelector('.cm-line')?.innerHTML).toContain('<span');
    expect(
      Array.from(host.querySelectorAll('button')).some(
        (b) => b.textContent?.trim() === '复制 DDL' || b.textContent?.trim() === 'Copy DDL',
      ),
    ).toBe(true);

    for (const kind of ['db-console', 'db-designer', 'db-er', 'db-redis'] as const) {
      await act(async () => {
        usePeekStore.getState().openDbTab({
          kind,
          title: kind,
          connectionId: 'conn-pg',
          schemaName: 'public',
          tableName: 'users',
          forceNew: true,
        });
      });
      expect(host.innerHTML.length).toBeGreaterThan(50);
    }
  });

  it('mounts EmbeddedWorkbenchPane hosting a db-table split view and DB modals cleanly', async () => {
    const tabId = usePeekStore.getState().openDbTab({
      kind: 'db-table',
      title: 'users',
      connectionId: 'conn-pg',
      schemaName: 'public',
      tableName: 'users',
    });
    const taken = usePeekStore.getState().takeAllTabsForSplit();
    expect(taken).not.toBeNull();
    if (!taken) return;
    useWorkbenchPanesStore.getState().mountPane('wb-db', '/repo/aiter', taken.tabs, tabId);
    useDatabaseStore.setState({ diffModalOpen: true, transferModalOpen: true, mcpModalOpen: true });

    await act(async () => {
      root.render(
        <div>
          <EmbeddedWorkbenchPane paneId="wb-db" paneCount={1} isFocused isZoomed={false} />
          <DbSchemaDiffModal />
          <DbTransferModal />
          <DbMcpModal />
        </div>,
      );
    });
    expect(ipcMocks.dbTablePage).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain('dev@aiter.local');
  });

  it('synchronizes active database table tab with DatabaseSidebarPane selection and auto-expand', async () => {
    const usersTabId = usePeekStore.getState().openDbTab({
      kind: 'db-table',
      title: 'users',
      connectionId: 'conn-pg',
      schemaName: 'public',
      tableName: 'users',
    });
    const roleTabId = usePeekStore.getState().openDbTab({
      kind: 'db-table',
      title: 'dj_role',
      connectionId: 'conn-pg',
      schemaName: 'public',
      tableName: 'dj_role',
    });

    await act(async () => {
      root.render(
        <div className="flex">
          <DatabaseSidebarPane />
          <GlassPeekPanel />
        </div>,
      );
    });

    const roleTreeBtn = host.querySelector<HTMLButtonElement>(
      'button[data-db-tree-table="conn-pg:public:dj_role"]',
    );
    const usersTreeBtn = host.querySelector<HTMLButtonElement>(
      'button[data-db-tree-table="conn-pg:public:users"]',
    );
    expect(roleTreeBtn?.getAttribute('data-selected')).toBe('true');
    expect(usersTreeBtn?.getAttribute('data-selected')).toBe('false');

    await act(async () => {
      usePeekStore.getState().selectTab(usersTabId);
    });
    expect(usersTreeBtn?.getAttribute('data-selected')).toBe('true');
    expect(roleTreeBtn?.getAttribute('data-selected')).toBe('false');

    await act(async () => {
      usePeekStore.getState().selectTab(roleTabId);
    });
    expect(roleTreeBtn?.getAttribute('data-selected')).toBe('true');
    expect(usersTreeBtn?.getAttribute('data-selected')).toBe('false');
  });
});
