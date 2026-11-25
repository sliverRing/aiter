import { useEffect } from 'react';

import { useI18n, useI18nStore } from '@/core/i18n';
import { windowOpenScratch } from '@/core/ipc';
import { isActionAllowedInScope, resolveActiveFocusScope } from '@/core/shortcuts/focusScope';
import { isMacPlatform } from '@/core/shortcuts/registry';
import { showToast } from '@/core/toast';
import { useDatabaseStore } from '@/features/database';
import { useHistoryStore } from '@/features/history';
import { usePeekStore, useWorkbenchPanesStore } from '@/features/peek';
import { usePresetStore } from '@/features/presets';
import { useRemoteStore } from '@/features/remote';
import { useSearchStore } from '@/features/search';
import { useTreeStore } from '@/features/sidebar';
import { canClosePaneInWorkspace, useDraftStore, useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';

export function useGlobalShortcuts() {
  const { t } = useI18n();

  useEffect(() => {
    const isMac = isMacPlatform();
    const onKeyDown = (e: KeyboardEvent) => {
      const ws = useWorkspaceStore.getState();
      const peek = usePeekStore.getState();
      const term = useTerminalStore.getState();
      const activeTab = term.tabs.find((tab) => tab.id === term.activeTabId);

      if (e.key === 'Escape') {
        const activePaneSearchOpen = Boolean(
          activeTab && term.panes[activeTab.focusedPaneId]?.searchOpen,
        );
        const hasModal =
          !ws.projectRoot ||
          ws.settingsOpen ||
          ws.skinSwitcherOpen ||
          ws.quickOpenVisible ||
          ws.commandPaletteVisible ||
          ws.confirmRequest !== null ||
          useDatabaseStore.getState().connectionModalOpen ||
          useDatabaseStore.getState().diffModalOpen ||
          useDatabaseStore.getState().transferModalOpen ||
          useDatabaseStore.getState().mcpModalOpen ||
          useDraftStore.getState().open ||
          useHistoryStore.getState().open ||
          usePresetStore.getState().isPresetModalOpen();
        if (
          !hasModal &&
          peek.isOpen &&
          (peek.presentation === 'overlay' || peek.presentation === 'expanded')
        ) {
          if (
            activePaneSearchOpen ||
            (document.activeElement as HTMLElement | null)?.closest('[data-pane-search="true"]') ||
            document.querySelector('.glass-peek-panel .cm-search')
          ) {
            return;
          }
          e.preventDefault();
          if (peek.presentation === 'expanded') {
            peek.collapseExpandedOrClose();
          } else {
            peek.close();
          }
          if (!usePeekStore.getState().isOpen) {
            window.dispatchEvent(new Event('aiter:focus-terminal'));
          }
        }
        return;
      }

      if (ws.confirmRequest !== null || usePresetStore.getState().isPresetModalOpen()) return;

      const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (!mod) return;

      const key = e.key.toLowerCase();
      const draft = useDraftStore.getState();
      const hist = useHistoryStore.getState();
      const inWorkspace = ws.projectRoot !== null || ws.workspaceKind === 'scratch-home';
      const hasProject = ws.projectRoot !== null;
      const anyModalOpen =
        ws.settingsOpen ||
        ws.skinSwitcherOpen ||
        ws.quickOpenVisible ||
        ws.commandPaletteVisible ||
        useRemoteStore.getState().managerOpen ||
        useDatabaseStore.getState().connectionModalOpen ||
        useDatabaseStore.getState().diffModalOpen ||
        useDatabaseStore.getState().transferModalOpen ||
        useDatabaseStore.getState().mcpModalOpen ||
        draft.open ||
        hist.open ||
        usePresetStore.getState().isPresetModalOpen();

      if (e.altKey === false && e.shiftKey && (key === 's' || e.code === 'KeyS')) {
        e.preventDefault();
        ws.closeSettings();
        ws.setSkinSwitcherOpen(false);
        ws.setQuickOpenVisible(false);
        ws.setCommandPaletteVisible(false);
        draft.closeDraft();
        hist.setOpen(false);
        const rem = useRemoteStore.getState();
        rem.setManagerOpen(!rem.managerOpen);
        return;
      }

      const isSkinSwitcherChord = (key === 't' || e.code === 'KeyT') && e.altKey && !e.shiftKey;
      if (isSkinSwitcherChord) {
        e.preventDefault();
        ws.closeSettings();
        ws.setQuickOpenVisible(false);
        ws.setCommandPaletteVisible(false);
        draft.closeDraft();
        hist.setOpen(false);
        ws.setSkinSwitcherOpen(!ws.skinSwitcherOpen);
        return;
      }

      if ((key === 'h' || e.code === 'KeyH') && e.shiftKey && !e.altKey) {
        e.preventDefault();
        ws.closeSettings();
        ws.setSkinSwitcherOpen(false);
        ws.setQuickOpenVisible(false);
        ws.setCommandPaletteVisible(false);
        draft.closeDraft();
        hist.setOpen(!hist.open);
        return;
      }

      if ((e.key === ',' || e.code === 'Comma') && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        ws.setSkinSwitcherOpen(false);
        if (ws.settingsOpen) ws.closeSettings();
        else ws.openSettings();
        return;
      }

      if (hasProject && e.altKey && !e.shiftKey && (key === 'b' || e.code === 'KeyB')) {
        e.preventDefault();
        if (ws.sidebarCollapsed) ws.toggleSidebar();
        useTreeStore.getState().setActiveView('database');
        return;
      }

      if (e.altKey && !e.shiftKey && (key === 'g' || e.code === 'KeyG')) {
        e.preventDefault();
        void useSkinStore.getState().toggleGlass();
        return;
      }

      if (e.altKey && !e.shiftKey && (key === 'l' || e.code === 'KeyL')) {
        e.preventDefault();
        useI18nStore.getState().toggleLocale();
        useSkinStore.getState().saveCurrentSettings();
        return;
      }

      if (inWorkspace && key === 'k' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        ws.closeSettings();
        ws.setSkinSwitcherOpen(false);
        ws.setQuickOpenVisible(false);
        draft.closeDraft();
        ws.setCommandPaletteVisible(!ws.commandPaletteVisible);
        return;
      }

      if (inWorkspace && key === 'e' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        ws.closeSettings();
        ws.setSkinSwitcherOpen(false);
        ws.setQuickOpenVisible(false);
        ws.setCommandPaletteVisible(false);
        draft.toggleDraft();
        return;
      }

      if (inWorkspace && key === 'p' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        ws.closeSettings();
        ws.setSkinSwitcherOpen(false);
        ws.setCommandPaletteVisible(false);
        draft.closeDraft();
        ws.setQuickOpenVisible(!ws.quickOpenVisible);
        return;
      }

      if (
        hasProject &&
        key === 'f' &&
        (isMac ? e.shiftKey && !e.altKey : !e.shiftKey && e.altKey)
      ) {
        e.preventDefault();
        ws.closeSettings();
        ws.setSkinSwitcherOpen(false);
        ws.setQuickOpenVisible(false);
        ws.setCommandPaletteVisible(false);
        draft.closeDraft();
        hist.setOpen(false);
        if (ws.sidebarCollapsed) ws.toggleSidebar();
        useTreeStore.getState().setActiveView('search');
        useSearchStore.getState().requestFocus();
        return;
      }

      if (anyModalOpen) return;

      const focusScope = resolveActiveFocusScope({
        activeElement: document.activeElement,
        hasBlockingModal: anyModalOpen,
        peekOpen: peek.isOpen,
        peekPresentation: peek.presentation,
      });

      if (key === 'o' && !e.altKey) {
        e.preventDefault();
        const mode =
          ws.workspaceKind === 'welcome' && ws.projectRoot === null && term.countBusyTotal() === 0
            ? 'replace'
            : 'new-window';
        void ws.browseAndOpenProject(mode);
        return;
      }

      if (key === 'n' && e.shiftKey && !e.altKey) {
        e.preventDefault();
        if (ws.projectRoot === null && ws.workspaceKind === 'welcome') {
          ws.enterScratchHome(ws.homeDir);
        } else {
          void windowOpenScratch();
        }
        return;
      }

      if (!inWorkspace) return;

      if (key === 'b' && !e.shiftKey && !e.altKey) {
        if (!hasProject) return;
        e.preventDefault();
        ws.toggleSidebar();
      } else if (key === 'p' && e.shiftKey && !e.altKey) {
        if (hasProject && peek.isOpen) {
          e.preventDefault();
          peek.togglePinned();
        }
      } else if (key === 'm' && e.shiftKey && !e.altKey) {
        if (hasProject && peek.isOpen) {
          e.preventDefault();
          peek.toggleExpanded();
        }
      } else if (key === 's' && !e.shiftKey && !e.altKey && hasProject) {
        const embeddedPaneEl = (document.activeElement as HTMLElement | null)?.closest(
          '[data-embedded-workbench-pane]',
        );
        const embeddedPaneId = embeddedPaneEl?.getAttribute('data-embedded-workbench-pane');
        if (embeddedPaneId) {
          const wbPane = useWorkbenchPanesStore.getState().panes[embeddedPaneId];
          const wbTab = wbPane?.tabs.find((item) => item.id === wbPane.activeTabId);
          if (wbTab && wbTab.viewMode === 'code') {
            e.preventDefault();
            void useWorkbenchPanesStore.getState().saveTabById(embeddedPaneId, wbTab.id);
            return;
          }
        }
        if (peek.isOpen && peek.viewMode === 'code') {
          e.preventDefault();
          void peek.saveFile();
        }
      } else if (
        key === 'l' &&
        !e.altKey &&
        ws.projectRoot !== null &&
        peek.isOpen &&
        peek.activeSelection &&
        peek.relPath
      ) {
        e.preventDefault();
        const sel = peek.activeSelection;
        const absPath = `${ws.projectRoot}/${peek.relPath}`;
        const count = e.shiftKey
          ? term.injectSnippetToTarget('active', peek.relPath, sel.startLine, sel.endLine, sel.text)
          : term.injectLineRefToTarget('active', peek.relPath, absPath, sel.startLine, sel.endLine);
        if (count > 0) {
          showToast(
            t(e.shiftKey ? 'peek.injectedSnippetToast' : 'peek.injectedLineToast', { count }),
            'info',
          );
          if (peek.presentation === 'overlay') peek.close();
          window.dispatchEvent(new Event('aiter:focus-terminal'));
        } else {
          showToast(t('draft.noRunningPane'), 'error');
        }
      } else if (
        key === 'k' &&
        e.shiftKey &&
        !e.altKey &&
        isActionAllowedInScope('terminal.clearScreen', focusScope)
      ) {
        e.preventDefault();
        term.clearActivePane();
      } else if (
        key === 'f' &&
        (isMac ? !e.shiftKey : e.shiftKey) &&
        !e.altKey &&
        activeTab &&
        isActionAllowedInScope('terminal.find', focusScope)
      ) {
        e.preventDefault();
        term.setPaneSearchOpen(activeTab.focusedPaneId, true);
      } else if ((key === 't' || e.code === 'KeyT') && e.shiftKey && !e.altKey) {
        e.preventDefault();
        const restored = term.reopenLastClosed();
        showToast(t(restored ? 'toast.reopenedClosed' : 'toast.reopenEmpty'), 'info');
      } else if ((key === 't' || e.code === 'KeyT') && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        term.createTab(null);
      } else if (
        key === 'd' &&
        activeTab &&
        (isMac ? !e.altKey : e.shiftKey !== e.altKey) &&
        isActionAllowedInScope(
          e.shiftKey && isMac ? 'terminal.splitDown' : 'terminal.splitRight',
          focusScope,
        )
      ) {
        e.preventDefault();
        const dir = isMac
          ? e.shiftKey
            ? 'vertical'
            : 'horizontal'
          : e.altKey
            ? 'vertical'
            : 'horizontal';
        term.splitPane(activeTab.focusedPaneId, dir);
      } else if (
        (e.key === 'Enter' || e.code === 'Enter') &&
        e.shiftKey &&
        !e.altKey &&
        activeTab &&
        isActionAllowedInScope('terminal.toggleZoom', focusScope)
      ) {
        e.preventDefault();
        term.toggleZoomPane(activeTab.focusedPaneId);
      } else if (
        !e.altKey &&
        (e.key === '=' || e.key === '+' || e.code === 'Equal' || e.code === 'NumpadAdd')
      ) {
        e.preventDefault();
        const size = useSkinStore.getState().stepTerminalFontSize(1);
        showToast(t('toast.fontZoomed', { size }), 'info');
      } else if (
        !e.altKey &&
        (e.key === '-' || e.key === '_' || e.code === 'Minus' || e.code === 'NumpadSubtract')
      ) {
        e.preventDefault();
        const size = useSkinStore.getState().stepTerminalFontSize(-1);
        showToast(t('toast.fontZoomed', { size }), 'info');
      } else if (
        !e.shiftKey &&
        !e.altKey &&
        (e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0')
      ) {
        e.preventDefault();
        const size = useSkinStore.getState().resetTerminalFontSize();
        showToast(t('toast.fontZoomed', { size }), 'info');
      } else if (
        (e.key === 'ArrowUp' || e.code === 'ArrowUp') &&
        !e.altKey &&
        (isMac ? !e.shiftKey : e.shiftKey) &&
        isActionAllowedInScope('terminal.prevCommand', focusScope)
      ) {
        e.preventDefault();
        window.dispatchEvent(new Event('aiter:terminal-prev-command'));
      } else if (
        (e.key === 'ArrowDown' || e.code === 'ArrowDown') &&
        !e.altKey &&
        (isMac ? !e.shiftKey : e.shiftKey) &&
        isActionAllowedInScope('terminal.nextCommand', focusScope)
      ) {
        e.preventDefault();
        window.dispatchEvent(new Event('aiter:terminal-next-command'));
      } else if (
        (key === 'c' || e.code === 'KeyC') &&
        (isMac ? e.shiftKey && !e.altKey : e.altKey && !e.shiftKey) &&
        isActionAllowedInScope('terminal.copyLastOutput', focusScope)
      ) {
        e.preventDefault();
        window.dispatchEvent(new Event('aiter:terminal-copy-last-output'));
      } else if (key === 'w' && !e.shiftKey && !e.altKey) {
        const embeddedPaneEl = (document.activeElement as HTMLElement | null)?.closest(
          '[data-embedded-workbench-pane]',
        );
        const embeddedPaneId = embeddedPaneEl?.getAttribute('data-embedded-workbench-pane');
        if (embeddedPaneId) {
          const wbPane = useWorkbenchPanesStore.getState().panes[embeddedPaneId];
          if (wbPane?.activeTabId) {
            e.preventDefault();
            useWorkbenchPanesStore.getState().closeTab(embeddedPaneId, wbPane.activeTabId);
            return;
          }
        }
        if (
          (focusScope === 'editor' || peek.presentation === 'expanded') &&
          peek.isOpen &&
          peek.activeTabId
        ) {
          e.preventDefault();
          peek.closeTab(peek.activeTabId);
          if (!usePeekStore.getState().isOpen) {
            window.dispatchEvent(new Event('aiter:focus-terminal'));
          }
          return;
        }
        if (!activeTab || !isActionAllowedInScope('terminal.closePane', focusScope)) return;
        e.preventDefault();
        if (!canClosePaneInWorkspace(term.tabs, term.panes, activeTab.focusedPaneId)) return;
        const busy = term.countBusyInPane(activeTab.focusedPaneId);
        if (busy === 0) {
          term.closePaneForce(activeTab.focusedPaneId);
        } else {
          ws.requestConfirm({
            title: t('confirm.closeTitle'),
            body: t('confirm.closePaneBody', { count: busy }),
            onConfirm: () => term.closePaneForce(activeTab.focusedPaneId),
          });
        }
      } else if (
        !e.shiftKey &&
        !e.altKey &&
        (isMac
          ? e.key === '[' || e.code === 'BracketLeft'
          : e.key === 'PageUp' || e.code === 'PageUp')
      ) {
        e.preventDefault();
        term.cycleTab(-1);
      } else if (
        !e.shiftKey &&
        !e.altKey &&
        (isMac
          ? e.key === ']' || e.code === 'BracketRight'
          : e.key === 'PageDown' || e.code === 'PageDown')
      ) {
        e.preventDefault();
        term.cycleTab(1);
      } else if (
        (key === 'r' || e.code === 'KeyR') &&
        !e.altKey &&
        (isMac ? !e.shiftKey : e.shiftKey) &&
        isActionAllowedInScope('terminal.restartSession', focusScope)
      ) {
        e.preventDefault();
        const pane = activeTab ? term.panes[activeTab.focusedPaneId] : undefined;
        if (!pane || pane.mode !== 'terminal') return;
        const busy = term.countBusyInPane(pane.id);
        if (pane.exitInfo !== null || pane.status === 'exited' || busy === 0) {
          term.restartPane(pane.id);
        } else {
          ws.requestConfirm({
            title: t('confirm.closeTitle'),
            body: t('confirm.closePaneBody', { count: busy }),
            confirmLabel: t('terminal.restartButton'),
            onConfirm: () => term.restartPane(pane.id),
          });
        }
      } else if (/^Digit[1-9]$/.test(e.code)) {
        const index = Number.parseInt(e.code.slice(5), 10);
        e.preventDefault();
        if (e.altKey) {
          term.focusPaneByIndex(index);
        } else if (
          peek.isOpen &&
          (peek.presentation === 'expanded' || focusScope === 'editor') &&
          peek.tabs.length > 0
        ) {
          peek.selectTabByIndex(index);
        } else {
          term.selectTabByIndex(index);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [t]);
}
