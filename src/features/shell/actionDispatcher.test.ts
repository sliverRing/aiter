import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@xterm/xterm', () => ({ Terminal: class {} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {} }));
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class {} }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class {} }));

vi.mock('@/core/ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core/ipc')>();
  return {
    ...actual,
    destroyCurrentWindow: vi.fn(async () => undefined),
    historyHotExitSave: vi.fn(async () => undefined),
    windowCloseCheckReturnWelcome: vi.fn(async () => false),
    windowCloseCleanup: vi.fn(async () => undefined),
    windowOpenScratch: vi.fn(async () => undefined),
  };
});

import { useDatabaseStore } from '@/features/database';
import { useHistoryStore } from '@/features/history';
import { usePeekStore } from '@/features/peek';
import { useWorkspaceStore } from '@/features/workspace';
import { executeAction, hasAnyOpenModal } from './actionDispatcher';

describe('actionDispatcher', () => {
  beforeEach(() => {
    useWorkspaceStore.setState({
      workspaceKind: 'scratch-home',
      projectRoot: null,
      settingsOpen: false,
      skinSwitcherOpen: false,
      quickOpenVisible: false,
      commandPaletteVisible: false,
      confirmRequest: null,
      sidebarCollapsed: true,
    });
    useDatabaseStore.setState({
      connectionModalOpen: false,
      diffModalOpen: false,
      transferModalOpen: false,
      mcpModalOpen: false,
    });
    useHistoryStore.setState({ open: false });
    usePeekStore.setState({ isOpen: false });
  });

  it('reports blocking modals accurately across stores', () => {
    expect(hasAnyOpenModal()).toBe(false);
    useDatabaseStore.setState({ diffModalOpen: true });
    expect(hasAnyOpenModal()).toBe(true);
    useDatabaseStore.setState({ diffModalOpen: false });
    useHistoryStore.setState({ open: true });
    expect(hasAnyOpenModal()).toBe(true);
  });

  it('allows databasePanel and toggleSidebar in scratch-home workspace', async () => {
    expect(await executeAction('workspace.databasePanel')).toBe(true);
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(false);

    expect(await executeAction('workspace.toggleSidebar')).toBe(true);
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(true);
  });
});
