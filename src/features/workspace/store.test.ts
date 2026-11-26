import { beforeEach, describe, expect, it, vi } from 'vitest';

const ipcMocks = vi.hoisted(() => ({
  pickProjectFolder: vi.fn(),
  projectGetConfig: vi.fn(),
  projectListRecent: vi.fn(),
  projectRemoveRecent: vi.fn(),
  projectSaveConfig: vi.fn(),
  windowOpenProject: vi.fn(),
  windowRegisterProject: vi.fn(),
  windowSetTitle: vi.fn(),
}));

vi.mock('@/core/ipc', () => ({
  getCurrentWindowLabel: () => 'main',
  pickProjectFolder: ipcMocks.pickProjectFolder,
  projectGetConfig: ipcMocks.projectGetConfig,
  projectListRecent: ipcMocks.projectListRecent,
  projectRemoveRecent: ipcMocks.projectRemoveRecent,
  projectSaveConfig: ipcMocks.projectSaveConfig,
  windowOpenProject: ipcMocks.windowOpenProject,
  windowRegisterProject: ipcMocks.windowRegisterProject,
  windowMarkScratch: vi.fn(() => Promise.resolve()),
  windowSetTitle: ipcMocks.windowSetTitle,
}));

import type { ProjectConfig } from '@/core/contracts/generated';
import { useWorkspaceStore } from './store';

const MOCK_PROJECT: ProjectConfig = {
  path: '/repo/aiter',
  name: 'aiter',
  lastOpenedAt: '2026-11-24T00:00:00Z',
  gitBranch: 'main',
  autoLaunchPresetId: null,
  sidebarWidth: 260,
  sidebarCollapsed: false,
  lastLayout: null,
  customPresets: [],
  trustLocalBinaries: false,
};

describe('useWorkspaceStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ipcMocks.windowSetTitle.mockResolvedValue(undefined);
    ipcMocks.projectSaveConfig.mockResolvedValue(MOCK_PROJECT);
    ipcMocks.projectListRecent.mockResolvedValue([]);
    useWorkspaceStore.setState({
      windowLabel: 'main',
      workspaceKind: 'welcome',
      homeDir: '',
      scratchInitialCwd: null,
      bootReady: false,
      projectRoot: null,
      projectConfig: null,
      recentProjects: [],
      sidebarWidth: 240,
      sidebarCollapsed: false,
      sidebarResizing: false,
      quickOpenVisible: false,
      commandPaletteVisible: false,
      settingsOpen: false,
      settingsTab: 'general',
      skinSwitcherOpen: false,
      confirmRequest: null,
    });
  });

  it('transitions cleanly between welcome, scratch-home, and local-project', async () => {
    useWorkspaceStore.getState().enterScratchHome('/Users/dev', ' /tmp/work ');
    expect(useWorkspaceStore.getState().workspaceKind).toBe('scratch-home');
    expect(useWorkspaceStore.getState().scratchInitialCwd).toBe('/tmp/work');
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(true);
    expect(ipcMocks.windowSetTitle).toHaveBeenCalledWith('main', 'Aiter — ~');

    ipcMocks.windowRegisterProject.mockResolvedValueOnce(MOCK_PROJECT);
    const loaded = await useWorkspaceStore.getState().initWindow('/repo/aiter');
    expect(loaded).toEqual(MOCK_PROJECT);
    expect(useWorkspaceStore.getState().workspaceKind).toBe('local-project');
    expect(useWorkspaceStore.getState().sidebarWidth).toBe(260);

    ipcMocks.windowRegisterProject.mockResolvedValueOnce(null);
    await useWorkspaceStore.getState().initWindow(null);
    expect(useWorkspaceStore.getState().workspaceKind).toBe('welcome');
    expect(ipcMocks.projectListRecent).toHaveBeenCalledTimes(1);
  });

  it('clamps sidebarWidth, toggles sidebar persistence, and manages modals/confirms', async () => {
    ipcMocks.windowRegisterProject.mockResolvedValueOnce(MOCK_PROJECT);
    await useWorkspaceStore.getState().initWindow('/repo/aiter');

    useWorkspaceStore.getState().toggleSidebar();
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(true);
    expect(ipcMocks.projectSaveConfig).toHaveBeenCalledWith(
      '/repo/aiter',
      expect.objectContaining({ sidebarCollapsed: true }),
    );

    useWorkspaceStore.getState().setSidebarWidth(999, true);
    expect(useWorkspaceStore.getState().sidebarWidth).toBe(420);
    useWorkspaceStore.getState().setSidebarWidth(50, false);
    expect(useWorkspaceStore.getState().sidebarWidth).toBe(180);

    const onConfirm = vi.fn();
    useWorkspaceStore.getState().requestConfirm({ title: 'T', body: 'B', onConfirm });
    expect(useWorkspaceStore.getState().confirmRequest?.title).toBe('T');
    useWorkspaceStore.getState().clearConfirm();
    expect(useWorkspaceStore.getState().confirmRequest).toBeNull();

    useWorkspaceStore.getState().setSkinSwitcherOpen(true);
    useWorkspaceStore.getState().openSettings('cli');
    expect(useWorkspaceStore.getState().settingsOpen).toBe(true);
    expect(useWorkspaceStore.getState().settingsTab).toBe('cli');
    expect(useWorkspaceStore.getState().skinSwitcherOpen).toBe(false);
    useWorkspaceStore.getState().closeSettings();
    expect(useWorkspaceStore.getState().settingsOpen).toBe(false);
  });
});
