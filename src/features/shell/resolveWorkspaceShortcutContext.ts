import {
  type ActiveDomZone,
  type ShortcutSurfaceContext,
  detectActiveShortcutContext,
} from '@/core/shortcuts/contextualShortcuts';
import { useDatabaseStore } from '@/features/database';
import { usePeekStore, useWorkbenchPanesStore } from '@/features/peek';
import { useRemoteStore } from '@/features/remote';
import { useTreeStore } from '@/features/sidebar';
import { useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';

function isDbTabKind(kind: string | undefined): boolean {
  return Boolean(kind?.startsWith('db-'));
}

function resolveDomZone(activeEl: Element | null): ActiveDomZone {
  if (!activeEl || typeof activeEl.closest !== 'function') return null;
  if (activeEl.closest('[data-focus-scope="grid"]') || activeEl.closest('[data-sql-code-block]')) {
    return 'database';
  }
  const embeddedEl = activeEl.closest('[data-embedded-workbench-pane]');
  if (embeddedEl) {
    const paneId = embeddedEl.getAttribute('data-embedded-workbench-pane');
    const wbPane = paneId ? useWorkbenchPanesStore.getState().panes[paneId] : undefined;
    const wbTab = wbPane?.tabs.find((t) => t.id === wbPane.activeTabId);
    if (isDbTabKind(wbTab?.kind)) return 'database';
    if (wbTab?.viewMode === 'diff' && useTreeStore.getState().activeView === 'changes') {
      return 'git';
    }
    return 'code';
  }
  if (activeEl.closest('.glass-peek-panel') || activeEl.closest('.cm-editor')) {
    const peek = usePeekStore.getState();
    const peekTab = peek.tabs.find((t) => t.id === peek.activeTabId);
    if (isDbTabKind(peekTab?.kind)) return 'database';
    if (peekTab?.viewMode === 'diff' && useTreeStore.getState().activeView === 'changes') {
      return 'git';
    }
    return 'code';
  }
  if (activeEl.closest('[data-focus-scope="sidebar"]')) {
    const view = useTreeStore.getState().activeView;
    if (view === 'database') return 'sidebar-db';
    if (view === 'changes') return 'git';
    if (view === 'search') return 'code';
    return null;
  }
  if (activeEl.closest('.xterm') || activeEl.closest('[data-pane-id]')) {
    return 'terminal';
  }
  return null;
}

export function captureCurrentShortcutContext(): ShortcutSurfaceContext {
  const ws = useWorkspaceStore.getState();
  const db = useDatabaseStore.getState();
  if (db.connectionModalOpen || db.diffModalOpen || db.transferModalOpen || db.mcpModalOpen) {
    return 'database';
  }
  if (useRemoteStore.getState().managerOpen) {
    return 'remote';
  }

  const peek = usePeekStore.getState();
  const tree = useTreeStore.getState();
  const term = useTerminalStore.getState();
  const activeTermTab = term.tabs.find((t) => t.id === term.activeTabId);
  const focusedPane = activeTermTab ? term.panes[activeTermTab.focusedPaneId] : undefined;

  const peekActiveTab = peek.tabs.find((t) => t.id === peek.activeTabId);
  let activeWorkbenchKind: 'code' | 'diff' | 'database' | null = null;
  if (peekActiveTab) {
    activeWorkbenchKind = isDbTabKind(peekActiveTab.kind)
      ? 'database'
      : peekActiveTab.viewMode === 'diff'
        ? 'diff'
        : 'code';
  } else if (focusedPane?.mode === 'workbench') {
    const wbPane = useWorkbenchPanesStore.getState().panes[focusedPane.id];
    const wbTab = wbPane?.tabs.find((t) => t.id === wbPane.activeTabId);
    if (wbTab) {
      activeWorkbenchKind = isDbTabKind(wbTab.kind)
        ? 'database'
        : wbTab.viewMode === 'diff'
          ? 'diff'
          : 'code';
    }
  }

  const activeEl = typeof document !== 'undefined' ? document.activeElement : null;

  return detectActiveShortcutContext({
    workspaceKind: ws.workspaceKind,
    hasProject: ws.projectRoot !== null,
    sidebarCollapsed: ws.sidebarCollapsed,
    sidebarView: tree.activeView,
    peekOpen: peek.isOpen || focusedPane?.mode === 'workbench',
    peekPresentation: focusedPane?.mode === 'workbench' ? 'expanded' : peek.presentation,
    activeWorkbenchKind,
    focusedTerminalIsSsh: Boolean(
      focusedPane?.launchSpec?.sshHostId || focusedPane?.launchSpec?.remoteKind === 'ssh',
    ),
    activeDomZone: resolveDomZone(activeEl),
  });
}
