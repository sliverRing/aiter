// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/core/ipc', () => ({
  getCurrentWindowLabel: () => 'main',
  normalizeIpcError: (err: unknown) => ({
    code: 'INTERNAL_ERROR',
    message: err instanceof Error ? err.message : String(err),
    params: null,
  }),
  sshHostsList: vi.fn(async () => useRemoteStore.getState().hosts),
  sshHostSave: vi.fn(),
  sshHostPatchPrefs: vi.fn(),
  sshDiscoverProjectHosts: vi.fn(async () => []),
  sshHostDelete: vi.fn(),
  sshHostTest: vi.fn(),
  sshTunnelAcquire: vi.fn(),
  sshTunnelRelease: vi.fn(),
  sshTunnelStatus: vi.fn(async () => []),
  dockerListContainers: vi.fn(async () => []),
  sftpBindWindowHost: vi.fn(),
  sftpHostStats: vi.fn(),
  windowOpenRemoteSftp: vi.fn(),
  windowOpenSshWorkbench: vi.fn(),
  clipboardWriteText: vi.fn(async () => {}),
  pickExecutableFile: vi.fn(),
}));

import { SshManagerModal } from './SshManagerModal';
import { useRemoteStore } from './store';

describe('SshManagerModal host row layout resilience & 4-role isolation', () => {
  it('folds git-identity hosts out of server badge count, guards split-right, and keeps error diagnostics in tooltip', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const longDiag =
      'ssh: connect to host 10.168.80.106 port 22: Connection timed out after retrying proxy command across multiple interfaces';

    useRemoteStore.setState({
      managerOpen: true,
      editingModalHost: null,
      activeTab: 'hosts',
      hosts: [
        {
          id: 'ssh-config:gitee.com',
          name: 'gitee.com',
          group: '~/.ssh/config',
          host: 'gitee.com',
          port: 22,
          username: 'git',
          authMethod: 'agent',
          privateKeyPath: null,
          secretRefId: null,
          jumpHostId: null,
          defaultRemoteDir: null,
          envTag: null,
          env: null,
          source: 'ssh-config',
          role: 'git-identity',
          roleOverride: null,
          pinnedProjectRoots: [],
          workbenchVisible: false,
          lastConnectedAtMs: null,
        },
        {
          id: 'ssh-config:10.168.80.106',
          name: '10.168.80.106',
          group: '~/.ssh/config',
          host: '10.168.80.106',
          port: 22,
          username: 'root',
          authMethod: 'agent',
          privateKeyPath: null,
          secretRefId: null,
          jumpHostId: null,
          defaultRemoteDir: '/srv/app',
          envTag: 'prod',
          env: null,
          source: 'ssh-config',
          role: 'server',
          roleOverride: null,
          pinnedProjectRoots: [],
          workbenchVisible: true,
          lastConnectedAtMs: null,
        },
      ],
      testResults: {
        'ssh-config:gitee.com': {
          ok: true,
          latencyMs: 38n,
          message: 'Git SSH',
          serverBanner: 'Git SSH',
        },
        'ssh-config:10.168.80.106': {
          ok: false,
          latencyMs: 12000n,
          message: longDiag,
          serverBanner: null,
        },
      },
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          <SshManagerModal
            splitRightGuard={{ status: 'disabled', reason: 'max-panes' }}
            onConnectSsh={vi.fn()}
            onExecDocker={vi.fn()}
          />,
        );
      });

      // git-identity is folded by default; only the server card is directly visible
      expect(document.body.querySelector('[data-ssh-host-card="ssh-config:gitee.com"]')).toBeNull();
      const failCard = document.body.querySelector<HTMLElement>(
        '[data-ssh-host-card="ssh-config:10.168.80.106"]',
      );
      expect(failCard).not.toBeNull();
      expect(failCard?.className).not.toContain('flex-wrap');

      const splitBtn = failCard?.querySelector<HTMLButtonElement>(
        '[data-ssh-split-btn="ssh-config:10.168.80.106"]',
      );
      expect(splitBtn?.disabled).toBe(true);

      const errBadge = failCard?.querySelector<HTMLElement>('[data-ssh-test-badge="error"]');
      expect(errBadge).not.toBeNull();
      expect(failCard?.textContent).not.toContain(longDiag);
      expect(errBadge?.getAttribute('data-tooltip')).toBe(longDiag);

      const foldBtn = document.body.querySelector<HTMLButtonElement>(
        '[data-ssh-git-fold-btn="true"]',
      );
      expect(foldBtn).not.toBeNull();
      await act(async () => {
        foldBtn?.click();
      });

      const giteeCard = document.body.querySelector<HTMLElement>(
        '[data-ssh-host-card="ssh-config:gitee.com"]',
      );
      expect(giteeCard).not.toBeNull();
      expect(giteeCard?.className).not.toContain('flex-wrap');
      expect(giteeCard?.querySelector('[data-ssh-sftp-btn]')).toBeNull();

      const okBadge = giteeCard?.querySelector<HTMLElement>('[data-ssh-test-badge="ok"]');
      expect(okBadge?.textContent).toContain('38ms · Git SSH');

      const newHostBtn = document.body.querySelector<HTMLButtonElement>(
        '[data-ssh-new-host-btn="true"]',
      );
      expect(newHostBtn).not.toBeNull();
      // New Host CTA lives inside the SSH Hosts tab content area, NEVER inside the modal header bar
      const modalHeader = document.body.querySelector<HTMLElement>('.overlay-sheet > div');
      expect(modalHeader?.contains(newHostBtn)).toBe(false);

      await act(async () => {
        newHostBtn?.click();
      });

      const dialogSheet = document.body.querySelector<HTMLElement>('.overlay-sheet');
      expect(dialogSheet?.className).toContain('max-w-[740px]');

      const sectionCards = document.body.querySelectorAll('.skin-card-section');
      expect(sectionCards.length).toBeGreaterThanOrEqual(3);

      const numberInputs = document.body.querySelectorAll('input[type="number"]');
      expect(numberInputs.length).toBe(0);

      const cancelButtons = Array.from(document.body.querySelectorAll('button')).filter(
        (btn) => btn.textContent?.trim() === 'Cancel' || btn.textContent?.trim() === '取消',
      );
      expect(cancelButtons.length).toBe(1);
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });
});
