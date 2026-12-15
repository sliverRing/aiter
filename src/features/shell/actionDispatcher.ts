import { translate, useI18nStore } from '@/core/i18n';
import {
  destroyCurrentWindow,
  historyHotExitSave,
  windowCloseCheckReturnWelcome,
  windowCloseCleanup,
  windowOpenScratch,
} from '@/core/ipc';
import { isInteractiveWorkspace, resolveEffectivePathForRoot } from '@/core/sftpVirtualRoot';
import {
  clearClosedHistory,
  popAndRestoreClosedHistory,
} from '@/core/shortcuts/closedItemsHistory';
import { isActionAllowedInScope, resolveActiveFocusScope } from '@/core/shortcuts/focusScope';
import type { ActionId } from '@/core/shortcuts/registry';
import { showToast } from '@/core/toast';
import { hasOpenModalInStack } from '@/design-system/primitives';
import { useDatabaseStore } from '@/features/database';
import { useHistoryStore } from '@/features/history';
import { usePeekStore, useWorkbenchPanesStore } from '@/features/peek';
import { usePeerLinkStore } from '@/features/peer-link';
import { usePresetStore } from '@/features/presets';
import { useRemoteStore } from '@/features/remote';
import { useSearchStore } from '@/features/search';
import { useTreeStore } from '@/features/sidebar';
import {
  canClosePaneInWorkspace,
  captureLayoutWithGhostTails,
  useDraftStore,
  useTerminalStore,
} from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { captureCurrentShortcutContext } from './resolveWorkspaceShortcutContext';

export function hasAnyOpenModal(): boolean {
  const ws = useWorkspaceStore.getState();
  const db = useDatabaseStore.getState();
  const canMountDraft = isInteractiveWorkspace(ws.workspaceKind, ws.projectRoot);
  return (
    hasOpenModalInStack() ||
    ws.settingsOpen ||
    ws.skinSwitcherOpen ||
    ws.shortcutsModalOpen ||
    ws.quickOpenVisible ||
    ws.commandPaletteVisible ||
    ws.confirmRequest !== null ||
    useRemoteStore.getState().managerOpen ||
    usePeerLinkStore.getState().modalOpen ||
    db.connectionModalOpen ||
    db.diffModalOpen ||
    db.transferModalOpen ||
    db.mcpModalOpen ||
    (canMountDraft && useDraftStore.getState().open) ||
    useHistoryStore.getState().open ||
    usePresetStore.getState().isPresetModalOpen()
  );
}

export async function closeCurrentWorkspace(opts?: { fromConfirm?: boolean }): Promise<boolean> {
  const ws = useWorkspaceStore.getState();
  const term = useTerminalStore.getState();
  if (ws.projectRoot && ws.workspaceKind !== 'remote-sftp') {
    const enriched = await captureLayoutWithGhostTails(term.tabs, term.activeTabId, term.panes);
    await ws.persistLastLayout(enriched);
    await historyHotExitSave(ws.projectRoot, usePeekStore.getState().buildHotExitState()).catch(
      () => {},
    );
  } else if (ws.workspaceKind === 'database-workbench') {
    await historyHotExitSave(
      '__aiter_db_workbench__',
      usePeekStore.getState().buildHotExitState(),
    ).catch(() => {});
  } else if (ws.workspaceKind === 'ssh-workbench') {
    await historyHotExitSave(
      '__aiter_ssh_workbench__',
      usePeekStore.getState().buildHotExitState(),
    ).catch(() => {});
  }
  const returnToWelcome = await windowCloseCheckReturnWelcome(ws.windowLabel).catch(() => false);
  if (returnToWelcome) {
    useTerminalStore.getState().resetWorkspace();
    usePeekStore.getState().reset();
    useWorkbenchPanesStore.getState().reset();
    useTreeStore.getState().reset();
    useSearchStore.getState().reset();
    useHistoryStore.getState().setOpen(false);
    useDraftStore.getState().closeDraft();
    clearClosedHistory();
    await ws.returnToWelcome();
    return false;
  }
  clearClosedHistory();
  await windowCloseCleanup(ws.windowLabel);
  if (opts?.fromConfirm) {
    await destroyCurrentWindow();
  }
  return true;
}

export function requestCloseCurrentWorkspace(): Promise<boolean> {
  const ws = useWorkspaceStore.getState();
  if (ws.workspaceKind === 'welcome') return Promise.resolve(true);

  const term = useTerminalStore.getState();
  const peek = usePeekStore.getState();
  const busy = term.countBusyTotal() + peek.tabs.filter((t) => t.isDirty).length;

  if (busy === 0) {
    return closeCurrentWorkspace({ fromConfirm: false });
  }
  ws.requestConfirm({
    title: translate()('confirm.closeTitle'),
    body: translate()('confirm.closeWindowBody', { count: busy }),
    onConfirm: () => {
      void closeCurrentWorkspace({ fromConfirm: true });
    },
  });
  return Promise.resolve(false);
}

function closeOtherOverlays(): void {
  const ws = useWorkspaceStore.getState();
  ws.closeSettings();
  ws.setSkinSwitcherOpen(false);
  ws.closeShortcutsModal();
  ws.setQuickOpenVisible(false);
  ws.setCommandPaletteVisible(false);
  useDraftStore.getState().closeDraft();
  useHistoryStore.getState().setOpen(false);
  usePeerLinkStore.getState().setModalOpen(false);
}

export async function executeAction(actionId: ActionId): Promise<boolean> {
  const ws = useWorkspaceStore.getState();
  const peek = usePeekStore.getState();
  const term = useTerminalStore.getState();
  const activeTab = term.tabs.find((tab) => tab.id === term.activeTabId);
  const inWorkspace =
    ws.projectRoot !== null ||
    ws.workspaceKind === 'scratch-home' ||
    ws.workspaceKind === 'database-workbench' ||
    ws.workspaceKind === 'ssh-workbench';
  const hasProject = ws.projectRoot !== null;
  const anyModal = hasAnyOpenModal();
  const focusScope = resolveActiveFocusScope({
    activeElement: typeof document !== 'undefined' ? document.activeElement : null,
    hasBlockingModal: anyModal,
    peekOpen: peek.isOpen,
    peekPresentation: peek.presentation,
    terminalHidden: ws.workspaceKind === 'database-workbench' && !ws.dbTerminalOpen,
  });

  if (
    ![
      'workspace.sshManager',
      'workspace.peerLink',
      'workspace.peerBeam',
      'workspace.kvmLockCursor',
      'shell.skinSwitcher',
      'workspace.shortcutsModal',
      'workspace.historyCenter',
      'workspace.settings',
      'workspace.commandPalette',
      'workspace.quickOpen',
      'terminal.draftBox',
      'workspace.projectSearch',
      'workspace.databasePanel',
      'shell.toggleGlass',
      'shell.toggleLocale',
    ].includes(actionId) &&
    !isActionAllowedInScope(actionId, focusScope)
  ) {
    return false;
  }

  switch (actionId) {
    case 'workspace.openProject': {
      const mode =
        ws.workspaceKind === 'welcome' && ws.projectRoot === null && term.countBusyTotal() === 0
          ? 'replace'
          : 'new-window';
      await ws.browseAndOpenProject(mode);
      return true;
    }
    case 'workspace.newScratch':
      if (ws.projectRoot === null && ws.workspaceKind === 'welcome') {
        ws.enterScratchHome(ws.homeDir);
      } else {
        await windowOpenScratch();
      }
      return true;
    case 'workspace.sshManager': {
      closeOtherOverlays();
      if (ws.projectRoot === null && ws.workspaceKind === 'welcome') {
        ws.enterSshWorkbench();
        return true;
      }
      if (ws.workspaceKind === 'ssh-workbench') {
        if (ws.sidebarCollapsed) ws.toggleSidebar();
        useRemoteStore.getState().focusWorkbenchSearch();
        return true;
      }
      if (ws.workspaceKind === 'local-project') {
        ws.setActiveRailDomain('remote');
        useRemoteStore.getState().focusWorkbenchSearch();
        return true;
      }
      const rem = useRemoteStore.getState();
      rem.setManagerOpen(!rem.managerOpen);
      return true;
    }
    case 'workspace.peerLink': {
      const peer = usePeerLinkStore.getState();
      const wasOpen = peer.modalOpen;
      closeOtherOverlays();
      peer.setModalOpen(!wasOpen);
      return true;
    }
    case 'workspace.peerBeam': {
      await usePeerLinkStore.getState().quickBeamClipboard();
      return true;
    }
    case 'workspace.kvmLockCursor': {
      const peer = usePeerLinkStore.getState();
      if (peer.snapshot?.kvm.enabled) {
        await peer.toggleKvmLock();
      } else {
        closeOtherOverlays();
        peer.setModalOpen(true, 'kvm');
      }
      return true;
    }
    case 'shell.skinSwitcher': {
      const wasOpen = ws.skinSwitcherOpen;
      closeOtherOverlays();
      ws.setSkinSwitcherOpen(!wasOpen);
      return true;
    }
    case 'workspace.historyCenter': {
      const hist = useHistoryStore.getState();
      const wasOpen = hist.open;
      closeOtherOverlays();
      hist.setOpen(!wasOpen);
      return true;
    }
    case 'workspace.settings':
      ws.setSkinSwitcherOpen(false);
      ws.closeShortcutsModal();
      if (ws.settingsOpen) ws.closeSettings();
      else ws.openSettings();
      return true;
    case 'workspace.shortcutsModal': {
      if (ws.shortcutsModalOpen) {
        ws.closeShortcutsModal();
      } else {
        const detected = captureCurrentShortcutContext();
        closeOtherOverlays();
        ws.openShortcutsModal(detected);
      }
      return true;
    }
    case 'workspace.databasePanel':
      if (ws.projectRoot === null && ws.workspaceKind === 'welcome') {
        ws.enterDatabaseWorkbench();
        return true;
      }
      if (ws.workspaceKind === 'database-workbench') {
        ws.toggleSidebar();
        return true;
      }
      if (ws.workspaceKind === 'local-project') {
        closeOtherOverlays();
        ws.setActiveRailDomain('database');
        return true;
      }
      if (
        !inWorkspace ||
        ws.workspaceKind === 'remote-sftp' ||
        ws.workspaceKind === 'ssh-workbench'
      ) {
        return false;
      }
      if (ws.sidebarCollapsed) ws.toggleSidebar();
      useTreeStore.getState().setActiveView('database');
      return true;
    case 'shell.toggleGlass':
      await useSkinStore.getState().toggleGlass();
      return true;
    case 'shell.toggleLocale':
      useI18nStore.getState().toggleLocale();
      useSkinStore.getState().saveCurrentSettings();
      return true;
    case 'workspace.commandPalette':
      if (!inWorkspace) return false;
      {
        const wasOpen = ws.commandPaletteVisible;
        closeOtherOverlays();
        ws.setCommandPaletteVisible(!wasOpen);
      }
      return true;
    case 'terminal.draftBox':
      if (!inWorkspace) return false;
      {
        const draft = useDraftStore.getState();
        const wasOpen = draft.open;
        closeOtherOverlays();
        if (!wasOpen) draft.toggleDraft();
      }
      return true;
    case 'workspace.quickOpen':
      if (!inWorkspace) return false;
      {
        const wasOpen = ws.quickOpenVisible;
        closeOtherOverlays();
        ws.setQuickOpenVisible(!wasOpen);
      }
      return true;
    case 'workspace.projectSearch':
      if (!hasProject) return false;
      closeOtherOverlays();
      if (ws.workspaceKind === 'local-project') {
        ws.setActiveRailDomain('project');
      } else if (ws.sidebarCollapsed) {
        ws.toggleSidebar();
      }
      useTreeStore.getState().setActiveView('search');
      useSearchStore.getState().requestFocus();
      return true;
    case 'workspace.toggleSidebar':
      if (!inWorkspace) return false;
      ws.toggleSidebar();
      return true;
    case 'peek.togglePin':
      if (!inWorkspace || !peek.isOpen) return false;
      peek.togglePinned();
      return true;
    case 'peek.toggleExpand':
      if (!inWorkspace || !peek.isOpen) return false;
      peek.toggleExpanded();
      return true;
    case 'peek.toggleWordWrap':
      if (!inWorkspace || !peek.isOpen) return false;
      peek.toggleWordWrap();
      return true;
    case 'peek.save': {
      if (!hasProject && !peek.projectRoot) return false;
      const embeddedPaneEl = (document.activeElement as HTMLElement | null)?.closest(
        '[data-embedded-workbench-pane]',
      );
      const embeddedPaneId = embeddedPaneEl?.getAttribute('data-embedded-workbench-pane');
      if (embeddedPaneId) {
        const wbPane = useWorkbenchPanesStore.getState().panes[embeddedPaneId];
        const wbTab = wbPane?.tabs.find((item) => item.id === wbPane.activeTabId);
        if (wbTab && wbTab.viewMode === 'code') {
          return useWorkbenchPanesStore.getState().saveTabById(embeddedPaneId, wbTab.id);
        }
      }
      if (peek.isOpen && peek.viewMode === 'code') {
        return peek.saveFile();
      }
      return false;
    }
    case 'peek.sendLineRef':
    case 'peek.sendSnippet': {
      const activePeekTab = peek.tabs.find((t) => t.id === peek.activeTabId);
      const effectiveRoot = activePeekTab?.projectRoot ?? peek.projectRoot ?? ws.projectRoot;
      if (!effectiveRoot || !peek.isOpen || !peek.activeSelection || !peek.relPath) return false;
      const sel = peek.activeSelection;
      const absPath = resolveEffectivePathForRoot(effectiveRoot, peek.relPath);
      const isSnippet = actionId === 'peek.sendSnippet';
      const count = isSnippet
        ? await term.injectSnippetToTarget(
            'active',
            peek.relPath,
            sel.startLine,
            sel.endLine,
            sel.text,
          )
        : await term.injectLineRefToTarget(
            'active',
            peek.relPath,
            absPath,
            sel.startLine,
            sel.endLine,
          );
      if (count > 0) {
        showToast(
          translate()(isSnippet ? 'peek.injectedSnippetToast' : 'peek.injectedLineToast', {
            count,
          }),
          'info',
        );
        if (peek.presentation === 'overlay') peek.close();
        window.dispatchEvent(new Event('aiter:focus-terminal'));
      } else {
        showToast(translate()('draft.noRunningPane'), 'error');
      }
      return true;
    }
    case 'terminal.clearScreen':
      if (!inWorkspace) return false;
      term.clearActivePane();
      return true;
    case 'terminal.find':
      if (!inWorkspace || !activeTab) return false;
      term.setPaneSearchOpen(activeTab.focusedPaneId, true);
      return true;
    case 'terminal.reopenClosed': {
      if (!inWorkspace) return false;
      const restored = await popAndRestoreClosedHistory();
      showToast(translate()(restored ? 'toast.reopenedClosed' : 'toast.reopenEmpty'), 'info');
      return restored;
    }
    case 'terminal.newTab':
      if (!inWorkspace) return false;
      term.createTab(null);
      return true;
    case 'terminal.splitRight':
    case 'terminal.splitDown':
      if (!inWorkspace || !activeTab) return false;
      term.splitPane(
        activeTab.focusedPaneId,
        actionId === 'terminal.splitDown' ? 'vertical' : 'horizontal',
      );
      return true;
    case 'terminal.toggleZoom':
      if (!inWorkspace || !activeTab) return false;
      term.toggleZoomPane(activeTab.focusedPaneId);
      return true;
    case 'terminal.zoomIn': {
      const size = useSkinStore.getState().stepTerminalFontSize(1);
      showToast(translate()('toast.fontZoomed', { size }), 'info');
      return true;
    }
    case 'terminal.zoomOut': {
      const size = useSkinStore.getState().stepTerminalFontSize(-1);
      showToast(translate()('toast.fontZoomed', { size }), 'info');
      return true;
    }
    case 'terminal.zoomReset': {
      const size = useSkinStore.getState().resetTerminalFontSize();
      showToast(translate()('toast.fontZoomed', { size }), 'info');
      return true;
    }
    case 'terminal.prevCommand':
      window.dispatchEvent(new Event('aiter:terminal-prev-command'));
      return true;
    case 'terminal.nextCommand':
      window.dispatchEvent(new Event('aiter:terminal-next-command'));
      return true;
    case 'terminal.copyLastOutput':
      window.dispatchEvent(new Event('aiter:terminal-copy-last-output'));
      return true;
    case 'terminal.jumpNextAttention':
      if (!inWorkspace) return false;
      return term.jumpNextAttention();
    case 'terminal.closePane': {
      if (!inWorkspace) {
        await destroyCurrentWindow();
        return true;
      }
      const embeddedPaneEl = (document.activeElement as HTMLElement | null)?.closest(
        '[data-embedded-workbench-pane]',
      );
      const embeddedPaneId = embeddedPaneEl?.getAttribute('data-embedded-workbench-pane');
      if (embeddedPaneId) {
        const wbPane = useWorkbenchPanesStore.getState().panes[embeddedPaneId];
        if (wbPane?.activeTabId) {
          useWorkbenchPanesStore.getState().closeTab(embeddedPaneId, wbPane.activeTabId);
          return true;
        }
      }
      if (
        (focusScope === 'editor' ||
          focusScope === 'grid' ||
          peek.presentation === 'expanded' ||
          (ws.workspaceKind === 'database-workbench' && !ws.dbTerminalOpen)) &&
        peek.isOpen &&
        peek.activeTabId
      ) {
        peek.closeTab(peek.activeTabId);
        if (!usePeekStore.getState().isOpen) {
          window.dispatchEvent(new Event('aiter:focus-terminal'));
        }
        return true;
      }
      if (
        activeTab &&
        !(ws.workspaceKind === 'database-workbench' && !ws.dbTerminalOpen) &&
        canClosePaneInWorkspace(term.tabs, term.panes, activeTab.focusedPaneId)
      ) {
        const busy = term.countBusyInPane(activeTab.focusedPaneId);
        if (busy === 0) {
          term.closePaneForce(activeTab.focusedPaneId);
        } else {
          ws.requestConfirm({
            title: translate()('confirm.closeTitle'),
            body: translate()('confirm.closePaneBody', { count: busy }),
            onConfirm: () => term.closePaneForce(activeTab.focusedPaneId),
          });
        }
        return true;
      }
      const shouldDestroy = await requestCloseCurrentWorkspace();
      if (shouldDestroy) {
        await destroyCurrentWindow();
      }
      return true;
    }
    case 'terminal.prevTab':
      term.cycleTab(-1);
      return true;
    case 'terminal.nextTab':
      term.cycleTab(1);
      return true;
    case 'terminal.restartSession': {
      if (!activeTab) return false;
      const pane = term.panes[activeTab.focusedPaneId];
      if (!pane || pane.mode !== 'terminal') return false;
      const busy = term.countBusyInPane(pane.id);
      if (pane.exitInfo !== null || pane.status === 'exited' || busy === 0) {
        term.restartPane(pane.id);
      } else {
        ws.requestConfirm({
          title: translate()('confirm.closeTitle'),
          body: translate()('confirm.closePaneBody', { count: busy }),
          confirmLabel: translate()('terminal.restartButton'),
          onConfirm: () => term.restartPane(pane.id),
        });
      }
      return true;
    }
    default:
      return false;
  }
}
