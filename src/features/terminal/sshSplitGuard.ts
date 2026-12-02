import type { WorkspaceKind } from '@/core/contracts/generated';
import type { SshSplitRightGuard } from '@/core/sftpVirtualRoot';
import { canSplitPaneInTree, type SplitViewportSize } from './splitTree';
import type { PaneModel, TerminalTab } from './storeHelpers';

export interface SshSplitGuardTerminalSlice {
  tabs: readonly TerminalTab[];
  activeTabId: string | null;
  panes: Readonly<Record<string, PaneModel>>;
  viewportSize: SplitViewportSize | null;
}

export function evaluateSshSplitRightGuard(
  workspaceKind: WorkspaceKind,
  dbTerminalOpen: boolean,
  terminalState: SshSplitGuardTerminalSlice,
): SshSplitRightGuard {
  if (
    workspaceKind === 'welcome' ||
    (workspaceKind === 'database-workbench' && !dbTerminalOpen) ||
    (workspaceKind === 'ssh-workbench' && terminalState.tabs.length === 0)
  ) {
    return { status: 'hidden' };
  }
  const activeTab =
    terminalState.tabs.find((t) => t.id === terminalState.activeTabId) ??
    terminalState.tabs[0] ??
    null;
  if (!activeTab) {
    return { status: 'hidden' };
  }
  const focusedPane = terminalState.panes[activeTab.focusedPaneId];
  if (!focusedPane || focusedPane.mode === 'launcher') {
    return { status: 'redundant-launcher' };
  }
  const check = canSplitPaneInTree(
    activeTab.root,
    activeTab.focusedPaneId,
    'horizontal',
    terminalState.viewportSize,
  );
  if (!check.allowed) {
    return {
      status: 'disabled',
      reason: check.reason === 'max-panes' ? 'max-panes' : 'no-space',
    };
  }
  return { status: 'enabled' };
}
