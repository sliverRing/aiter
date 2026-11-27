import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@xterm/xterm', () => ({ Terminal: class {} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {} }));
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class {} }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class {} }));

vi.mock('@/core/ipc', () => ({
  getCurrentWindowLabel: vi.fn(() => 'main'),
  dbConnectionsList: vi.fn(async () => []),
  dbDiscoverProjectSources: vi.fn(async () => []),
  dbDriverStatus: vi.fn(async () => []),
  dbMcpStatus: vi.fn(async () => null),
  dbConnectionSave: vi.fn(),
  dbConnectionDelete: vi.fn(),
  dbConnect: vi.fn(),
  dbDisconnect: vi.fn(),
  dbSchemaTree: vi.fn(),
  dbSessionStatus: vi.fn(),
  dbProdUnlock: vi.fn(),
  dbProdRelock: vi.fn(),
  fsFormatFile: vi.fn(),
  fsReadFile: vi.fn(),
  fsReadFileChunk: vi.fn(),
  fsWriteFile: vi.fn(),
  gitApplyHunk: vi.fn(),
  gitCommitDiff: vi.fn(),
  gitDiffFile: vi.fn(),
  gitDiscardFile: vi.fn(),
  historyHotExitLoad: vi.fn(async () => null),
  lspDetect: vi.fn(async () => []),
  lspRpcSend: vi.fn(),
  lspStart: vi.fn(),
  lspStop: vi.fn(),
  normalizeIpcError: vi.fn((e: unknown) => ({
    code: 'INTERNAL_ERROR',
    message: String(e),
    params: null,
  })),
  windowDetachPeek: vi.fn(),
  windowTakePeekPayload: vi.fn(async () => null),
}));

import { usePeekStore, useWorkbenchPanesStore } from '@/features/peek';
import { useDatabaseStore } from './store';

describe('database Glass tab integration and HotExit persistence', () => {
  beforeEach(() => {
    usePeekStore.getState().reset();
    useDatabaseStore.getState().resetProjectDiscovery();
  });

  it('opens DB tabs in expanded Glass panel and preserves draft SQL in HotExit', () => {
    const peek = usePeekStore.getState();
    const tabId = peek.openDbTab({
      kind: 'db-console',
      title: 'SQL · dev-pg',
      connectionId: 'conn-1',
      draftSql: 'SELECT * FROM users;',
      envTag: 'prod',
      forceNew: true,
    });

    const afterOpen = usePeekStore.getState();
    expect(afterOpen.isOpen).toBe(true);
    expect(afterOpen.presentation).toBe('expanded');
    expect(afterOpen.activeTabId).toBe(tabId);

    afterOpen.updateDbTabMeta(tabId, { draftSql: 'SELECT count(*) FROM orders;' });
    const snap = usePeekStore.getState().buildHotExitState();
    expect(snap.tabs).toHaveLength(0);
    expect(snap.dbTabs).toHaveLength(1);
    expect(snap.dbTabs[0]?.kind).toBe('db-console');
    expect(snap.dbTabs[0]?.draftSql).toBe('SELECT count(*) FROM orders;');
  });

  it('reuses existing db-table tab for same connection and table', () => {
    const peek = usePeekStore.getState();
    const id1 = peek.openDbTab({
      kind: 'db-table',
      title: 'users',
      connectionId: 'conn-1',
      schemaName: 'public',
      tableName: 'users',
    });
    const id2 = peek.openDbTab({
      kind: 'db-table',
      title: 'users',
      connectionId: 'conn-1',
      schemaName: 'public',
      tableName: 'users',
      initialViewMode: 'ddl',
    });
    expect(id1).toBe(id2);
    expect(usePeekStore.getState().tabs).toHaveLength(1);
    expect(usePeekStore.getState().tabs[0]?.dbMeta?.initialViewMode).toBe('ddl');
    expect(usePeekStore.getState().tabs[0]?.dbMeta?.viewModeNonce).toBe(1);
  });

  it('skips redundant state updates when updateDbTabMeta receives unchanged values', () => {
    const peek = usePeekStore.getState();
    const tabId = peek.openDbTab({
      kind: 'db-table',
      title: 'orders',
      connectionId: 'conn-1',
      schemaName: 'public',
      tableName: 'orders',
      initialSort: null,
    });
    const tabsBefore = usePeekStore.getState().tabs;
    const currentFilters = tabsBefore[0]?.dbMeta?.initialFilters;
    usePeekStore.getState().updateDbTabMeta(tabId, {
      initialFilters: currentFilters,
      initialSort: null,
    });
    expect(usePeekStore.getState().tabs).toBe(tabsBefore);

    const taken = usePeekStore.getState().takeAllTabsForSplit();
    expect(taken).not.toBeNull();
    if (!taken) return;
    useWorkbenchPanesStore
      .getState()
      .mountPane('wb-1', taken.projectRoot, taken.tabs, taken.activeTabId);
    const panesBefore = useWorkbenchPanesStore.getState().panes;
    useWorkbenchPanesStore.getState().updateDbTabMetaByTabId(tabId, {
      initialFilters: currentFilters,
      initialSort: null,
    });
    expect(useWorkbenchPanesStore.getState().panes).toBe(panesBefore);
  });
});
