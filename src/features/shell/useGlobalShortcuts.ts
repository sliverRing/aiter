import { useEffect } from 'react';

import { useI18n, useI18nStore } from '@/core/i18n';
import { isMacPlatform } from '@/core/shortcuts/registry';
import { usePeekStore } from '@/features/peek';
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

      if (e.key === 'Escape') {
        const hasModal =
          !ws.projectRoot ||
          ws.settingsOpen ||
          ws.skinSwitcherOpen ||
          ws.quickOpenVisible ||
          ws.commandPaletteVisible ||
          ws.confirmRequest !== null ||
          useDraftStore.getState().open;
        if (!hasModal && peek.isOpen && peek.presentation === 'overlay') {
          if (document.querySelector('.glass-peek-panel .cm-search')) return;
          e.preventDefault();
          peek.close();
          window.dispatchEvent(new Event('aiter:focus-terminal'));
        }
        return;
      }

      const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (!mod) return;

      const key = e.key.toLowerCase();
      const term = useTerminalStore.getState();
      const activeTab = term.tabs.find((tab) => tab.id === term.activeTabId);

      if (key === 'o') {
        e.preventDefault();
        const mode = ws.projectRoot === null && !e.shiftKey ? 'replace' : 'new-window';
        void ws.browseAndOpenProject(mode);
        return;
      }

      if (key === 't' && e.shiftKey && (!isMac ? e.altKey : true)) {
        e.preventDefault();
        ws.closeSettings();
        ws.setQuickOpenVisible(false);
        ws.setCommandPaletteVisible(false);
        useDraftStore.getState().closeDraft();
        ws.setSkinSwitcherOpen(!ws.skinSwitcherOpen);
        return;
      }

      if ((e.key === ',' || e.code === 'Comma') && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        ws.setSkinSwitcherOpen(false);
        if (ws.settingsOpen) ws.closeSettings();
        else ws.openSettings();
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

      if (!ws.projectRoot) return;
      const draft = useDraftStore.getState();

      if (key === 'b' && !e.shiftKey) {
        e.preventDefault();
        ws.toggleSidebar();
      } else if (key === 'p' && e.shiftKey) {
        if (peek.isOpen) {
          e.preventDefault();
          peek.togglePinned();
        }
      } else if (key === 'p' && !e.shiftKey) {
        e.preventDefault();
        ws.closeSettings();
        ws.setSkinSwitcherOpen(false);
        ws.setCommandPaletteVisible(false);
        draft.closeDraft();
        ws.setQuickOpenVisible(!ws.quickOpenVisible);
      } else if (key === 's' && !e.shiftKey && peek.isOpen && peek.viewMode === 'code') {
        e.preventDefault();
        void peek.saveFile();
      } else if (key === 'l' && peek.isOpen && peek.activeSelection && peek.relPath) {
        e.preventDefault();
        const sel = peek.activeSelection;
        const absPath = `${ws.projectRoot}/${peek.relPath}`;
        const count = e.shiftKey
          ? term.injectSnippetToTarget('active', peek.relPath, sel.startLine, sel.endLine, sel.text)
          : term.injectLineRefToTarget('active', peek.relPath, absPath, sel.startLine, sel.endLine);
        if (count > 0) {
          term.showToast(
            t(e.shiftKey ? 'peek.injectedSnippetToast' : 'peek.injectedLineToast', { count }),
            'info',
          );
          if (peek.presentation === 'overlay') peek.close();
          window.dispatchEvent(new Event('aiter:focus-terminal'));
        } else {
          term.showToast(t('draft.noRunningPane'), 'error');
        }
      } else if (key === 'k' && e.shiftKey) {
        e.preventDefault();
        term.clearActivePane();
      } else if (key === 'k' && !e.shiftKey) {
        e.preventDefault();
        ws.closeSettings();
        ws.setSkinSwitcherOpen(false);
        ws.setQuickOpenVisible(false);
        draft.closeDraft();
        ws.setCommandPaletteVisible(!ws.commandPaletteVisible);
      } else if (key === 'e' && !e.shiftKey) {
        e.preventDefault();
        ws.closeSettings();
        ws.setSkinSwitcherOpen(false);
        ws.setQuickOpenVisible(false);
        ws.setCommandPaletteVisible(false);
        draft.toggleDraft();
      } else if (key === 'f' && !e.shiftKey && activeTab) {
        if (
          peek.isOpen &&
          (document.activeElement as HTMLElement | null)?.closest('.glass-peek-panel')
        ) {
          return;
        }
        e.preventDefault();
        term.setPaneSearchOpen(activeTab.focusedPaneId, true);
      } else if (key === 't' && !e.shiftKey) {
        e.preventDefault();
        term.createTab(null);
      } else if (key === 'd' && activeTab) {
        e.preventDefault();
        term.splitPane(activeTab.focusedPaneId, e.shiftKey ? 'vertical' : 'horizontal');
      } else if (key === 'w' && activeTab && !e.shiftKey) {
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
      } else if (e.key === '[' || (!e.altKey && e.code === 'BracketLeft')) {
        e.preventDefault();
        term.cycleTab(-1);
      } else if (e.key === ']' || (!e.altKey && e.code === 'BracketRight')) {
        e.preventDefault();
        term.cycleTab(1);
      } else if (isMac && !e.shiftKey && !e.altKey && (key === 'r' || e.code === 'KeyR')) {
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
        } else {
          term.selectTabByIndex(index);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [t]);
}
