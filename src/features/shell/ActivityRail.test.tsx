import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/core/ipc', () => ({
  getCurrentWindowLabel: () => 'main',
  pickProjectFolder: vi.fn(),
  projectGetConfig: vi.fn(),
  projectListRecent: vi.fn(() => Promise.resolve([])),
  projectRemoveRecent: vi.fn(),
  projectSaveConfig: vi.fn(() => Promise.resolve({})),
  windowCloseCleanup: vi.fn(() => Promise.resolve()),
  windowMarkDbWorkbench: vi.fn(() => Promise.resolve()),
  windowMarkScratch: vi.fn(() => Promise.resolve()),
  windowMarkSshWorkbench: vi.fn(() => Promise.resolve()),
  windowOpenProject: vi.fn(),
  windowRegisterProject: vi.fn(),
  windowSetTitle: vi.fn(() => Promise.resolve()),
  fsReadDir: vi.fn((root: string) =>
    Promise.resolve([
      {
        name: root.startsWith('sftp://') ? 'etc' : 'src',
        relPath: root.startsWith('sftp://') ? 'etc' : 'src',
        isDir: true,
        isSymlink: false,
        size: 0,
        modifiedMs: 0,
      },
    ]),
  ),
  fsCreateEntry: vi.fn(),
  fsRenameEntry: vi.fn(),
  fsTrashEntry: vi.fn(),
  fsRevealInOs: vi.fn(),
  gitStatus: vi.fn(() =>
    Promise.resolve({
      isRepo: true,
      branch: 'main',
      entries: {},
      stagedEntries: {},
      unstagedEntries: {},
      ahead: 0,
      behind: 0,
      upstream: null,
    }),
  ),
  openExternalUrl: vi.fn(),
  closeCurrentWindow: vi.fn(),
  minimizeCurrentWindow: vi.fn(),
  toggleMaximizeCurrentWindow: vi.fn(),
  isCurrentWindowMaximized: vi.fn(() => Promise.resolve(false)),
  onWindowResized: vi.fn(() => Promise.resolve(() => {})),
}));

import { useSftpTreeStore, useTreeStore } from '@/features/sidebar';
import { useWorkspaceStore, WelcomeView } from '@/features/workspace';
import { ActivityRail } from './ActivityRail';
import { Titlebar } from './Titlebar';

describe('ActivityRail, SFTP tree isolation, and Titlebar/WelcomeView cleanup', () => {
  beforeEach(() => {
    useWorkspaceStore.setState({
      workspaceKind: 'local-project',
      projectRoot: '/tmp/demo-project',
      activeRailDomain: 'project',
      sidebarCollapsed: false,
      settingsOpen: false,
    });
    useTreeStore.getState().reset();
    useSftpTreeStore.getState().reset();
  });

  it('renders top 3 domains (project, remote, database) and bottom settings button only', () => {
    const html = renderToStaticMarkup(<ActivityRail hasActiveRemote hasActiveDatabase={false} />);
    expect(html).toContain('data-rail-domain="project"');
    expect(html).toContain('data-rail-domain="remote"');
    expect(html).toContain('data-rail-domain="database"');
    expect(html).toContain('data-rail-action="settings"');
  });

  it('switches rail domain and collapses secondary sidebar when clicking active domain again', () => {
    const ws = useWorkspaceStore.getState();
    ws.selectRailDomain('remote');
    expect(useWorkspaceStore.getState().activeRailDomain).toBe('remote');
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(false);

    // Clicking 'remote' again collapses secondary sidebar
    useWorkspaceStore.getState().selectRailDomain('remote');
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(true);

    // Clicking 'database' while collapsed switches domain and auto-expands
    useWorkspaceStore.getState().selectRailDomain('database');
    expect(useWorkspaceStore.getState().activeRailDomain).toBe('database');
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(false);
  });

  it('isolates embedded SFTP tree store from local project tree store', async () => {
    await useTreeStore.getState().initProject('/Users/dev/my-app');
    await useSftpTreeStore.getState().initProject('sftp://host-1//var/www', { remote: true });

    expect(useTreeStore.getState().projectRoot).toBe('/Users/dev/my-app');
    expect(useTreeStore.getState().isRemoteMode).toBe(false);
    expect(useSftpTreeStore.getState().projectRoot).toBe('sftp://host-1//var/www');
    expect(useSftpTreeStore.getState().isRemoteMode).toBe(true);
  });

  it('removes settings and remote icon buttons from Titlebar and WelcomeView top-right', () => {
    const titlebarHtml = renderToStaticMarkup(<Titlebar />);
    expect(titlebarHtml).not.toContain('data-rail-action="settings"');

    useWorkspaceStore.setState({ workspaceKind: 'welcome', projectRoot: null });
    const welcomeHtml = renderToStaticMarkup(<WelcomeView />);
    expect(welcomeHtml).not.toContain('data-activity-rail="true"');
  });
});
