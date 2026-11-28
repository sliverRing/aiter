import { beforeEach, describe, expect, it, vi } from 'vitest';

const fsWriteFileMock = vi.fn(
  async (_root: string, _relPath: string, _content: string): Promise<void> => {},
);
const fsReadFileMock = vi.fn(async (root: string, relPath: string) => ({
  content: `from:${root}/${relPath}`,
  byteSize: 24,
  truncated: false,
  isBinary: false,
  encoding: 'utf-8',
}));

vi.mock('@/core/ipc', () => ({
  getCurrentWindowLabel: () => 'main',
  normalizeIpcError: (err: unknown) => ({
    code: 'INTERNAL_ERROR',
    message: err instanceof Error ? err.message : String(err),
    params: null,
  }),
  fsReadFile: (root: string, relPath: string) => fsReadFileMock(root, relPath),
  fsWriteFile: (root: string, relPath: string, content: string) =>
    fsWriteFileMock(root, relPath, content),
  fsFormatFile: vi.fn(),
  fsReadFileChunk: vi.fn(),
  gitApplyHunk: vi.fn(),
  gitDiscardFile: vi.fn(),
  gitCommitDiff: vi.fn(),
  gitDiffFile: vi.fn(),
  gitCheckpointCreate: vi.fn(async () => ({ checkpoint: null })),
  historyHotExitLoad: vi.fn(async () => null),
  ptyKill: vi.fn(async () => {}),
  ptyReadTail: vi.fn(async () => []),
  ptyWrite: vi.fn(async () => {}),
  ptyWriteBatch: vi.fn(async () => {}),
  windowDetachPeek: vi.fn(),
  windowNotify: vi.fn(async () => {}),
  windowCloseCleanup: vi.fn(async () => {}),
  windowMarkDbWorkbench: vi.fn(async () => {}),
  windowMarkScratch: vi.fn(async () => {}),
  windowMarkSshWorkbench: vi.fn(async () => {}),
  windowOpenProject: vi.fn(),
  windowRegisterProject: vi.fn(),
  windowSetTitle: vi.fn(async () => {}),
  pickProjectFolder: vi.fn(),
  projectGetConfig: vi.fn(),
  projectListRecent: vi.fn(async () => []),
  projectRemoveRecent: vi.fn(),
  projectSaveConfig: vi.fn(),
}));

import type { SshHostConfig } from '@/core/contracts/generated';
import {
  formatSftpVirtualRoot,
  isRemoteFsRoot,
  parseSftpVirtualRoot,
} from '@/core/sftpVirtualRoot';
import { usePeekStore } from '@/features/peek';
import { evaluateSshSplitRightGuard, useTerminalStore } from '@/features/terminal';

function makeHost(overrides: Partial<SshHostConfig>): SshHostConfig {
  return {
    id: 'prod-1',
    name: 'prod-web-01',
    group: null,
    host: '10.0.1.12',
    port: 22,
    username: 'ubuntu',
    authMethod: 'agent',
    privateKeyPath: null,
    secretRefId: null,
    jumpHostId: null,
    defaultRemoteDir: '/etc/nginx',
    envTag: 'prod',
    env: null,
    source: 'aiter',
    role: 'server',
    roleOverride: null,
    pinnedProjectRoots: [],
    workbenchVisible: true,
    lastConnectedAtMs: null,
    ...overrides,
  };
}

describe('SSH workbench split guard, virtual SFTP roots & PROD lock', () => {
  beforeEach(() => {
    fsWriteFileMock.mockClear();
    fsReadFileMock.mockClear();
    useTerminalStore.getState().resetWorkspace();
    usePeekStore.getState().reset();
  });

  it('round-trips sftp://<host_id>/<remote_root> virtual roots without losing ssh-config colons', () => {
    const vroot = formatSftpVirtualRoot('ssh-config:prod-bastion', '/var/www/app/');
    expect(vroot).toBe('sftp://ssh-config:prod-bastion/var/www/app');
    expect(parseSftpVirtualRoot(vroot)).toEqual({
      hostId: 'ssh-config:prod-bastion',
      remoteRoot: '/var/www/app',
    });
    expect(isRemoteFsRoot('ssh-workbench', vroot)).toBe(true);
    expect(isRemoteFsRoot('local-project', '/Users/dev/repo')).toBe(false);
  });

  it('aborts split-right without silently creating a top-level tab when space or max-panes limit is hit, and blocks non-shell roles', () => {
    const term = useTerminalStore.getState();
    term.setViewportSize({ width: 1600, height: 900 });
    const server = makeHost({ id: 'srv-1' });

    // Start from empty SSH workbench -> first 'tab' creates Tab 1, then 2 splits -> rightmost pane is ~394px (< 488px)
    expect(term.openSshSession(server, 'tab')).toBe(true);
    expect(term.openSshSession(server, 'split-right')).toBe(true);
    expect(term.openSshSession(server, 'split-right')).toBe(true);

    const stateNarrow = useTerminalStore.getState();
    expect(stateNarrow.tabs.length).toBe(1);
    expect(
      evaluateSshSplitRightGuard('ssh-workbench', false, {
        tabs: stateNarrow.tabs,
        activeTabId: stateNarrow.activeTabId,
        panes: stateNarrow.panes,
        viewportSize: { width: 1600, height: 900 },
      }),
    ).toEqual({ status: 'disabled', reason: 'no-space' });

    // 3rd split-right at 1600px MUST return false and MUST NOT open a fallback Tab!
    expect(useTerminalStore.getState().openSshSession(server, 'split-right')).toBe(false);
    expect(useTerminalStore.getState().tabs.length).toBe(1);

    // Without viewport width constraint, splitting up to 9 panes hits 'max-panes' and also refuses fallback Tab
    useTerminalStore.setState({ viewportSize: null });
    while (Object.keys(useTerminalStore.getState().panes).length < 9) {
      expect(useTerminalStore.getState().openSshSession(server, 'split-right')).toBe(true);
    }
    const stateAtMax = useTerminalStore.getState();
    expect(
      evaluateSshSplitRightGuard('ssh-workbench', false, {
        tabs: stateAtMax.tabs,
        activeTabId: stateAtMax.activeTabId,
        panes: stateAtMax.panes,
        viewportSize: null,
      }),
    ).toEqual({ status: 'disabled', reason: 'max-panes' });
    expect(useTerminalStore.getState().openSshSession(server, 'split-right')).toBe(false);
    expect(useTerminalStore.getState().tabs.length).toBe(1);

    // git-identity and sftp-only never spawn interactive terminal tabs
    expect(
      useTerminalStore.getState().openSshSession(makeHost({ role: 'git-identity' }), 'tab'),
    ).toBe(false);
    expect(useTerminalStore.getState().openSshSession(makeHost({ role: 'sftp-only' }), 'tab')).toBe(
      false,
    );
  });

  it('preserves multi-host SFTP tabs side-by-side, routes saves to each tab own host, and enforces PROD read-only lock', async () => {
    const peek = usePeekStore.getState();
    await peek.openFile('nginx.conf', {
      mode: 'code',
      projectRoot: 'sftp://prod-1/etc/nginx',
      sftpEnvTag: 'prod',
      sftpHostLabel: 'prod-web-01',
    });
    await peek.openFile('nginx.conf', {
      mode: 'code',
      projectRoot: 'sftp://staging-1/etc/nginx',
      sftpEnvTag: 'staging',
      sftpHostLabel: 'staging-web-01',
    });

    const tabs = usePeekStore.getState().tabs;
    expect(tabs).toHaveLength(2);
    const prodTab = tabs[0];
    const stagingTab = tabs[1];
    expect(prodTab).toBeDefined();
    expect(stagingTab).toBeDefined();
    if (!prodTab || !stagingTab) return;

    usePeekStore.getState().updateTabDraft(prodTab.id, 'prod-edited');
    usePeekStore.getState().updateTabDraft(stagingTab.id, 'staging-edited');

    // PROD tab is locked by default -> saveTabById must refuse without calling fsWriteFile
    expect(await usePeekStore.getState().saveTabById(prodTab.id)).toBe(false);
    expect(fsWriteFileMock).not.toHaveBeenCalled();

    // Staging tab saves directly to sftp://staging-1/etc/nginx
    expect(await usePeekStore.getState().saveTabById(stagingTab.id)).toBe(true);
    expect(fsWriteFileMock).toHaveBeenLastCalledWith(
      'sftp://staging-1/etc/nginx',
      'nginx.conf',
      'staging-edited',
    );

    // Unlocking PROD tab allows saving to sftp://prod-1/etc/nginx (never staging-1!)
    usePeekStore.getState().setTabProdUnlocked(prodTab.id, true);
    expect(await usePeekStore.getState().saveTabById(prodTab.id)).toBe(true);
    expect(fsWriteFileMock).toHaveBeenLastCalledWith(
      'sftp://prod-1/etc/nginx',
      'nginx.conf',
      'prod-edited',
    );
  });
});
