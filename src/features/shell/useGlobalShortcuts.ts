import { useEffect } from 'react';

import { isInteractiveWorkspace } from '@/core/sftpVirtualRoot';
import { isActionAllowedInScope, resolveActiveFocusScope } from '@/core/shortcuts/focusScope';
import {
  isAltGraphEvent,
  isBlockedBrowserShortcut,
  isMacPlatform,
  shouldYieldCtrlKeyToTerminal,
} from '@/core/shortcuts/registry';
import { hasEscapeLayer } from '@/design-system/primitives';
import { usePeekStore } from '@/features/peek';
import { usePresetStore } from '@/features/presets';
import { useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { executeAction, hasAnyOpenModal } from './actionDispatcher';

export function shouldHandleGlobalZoomOut(
  event: Pick<KeyboardEvent, 'altKey' | 'shiftKey' | 'key' | 'code'>,
  isMac: boolean,
): boolean {
  if (event.altKey) return false;
  if (!isMac && event.shiftKey) return false;
  return (
    event.key === '-' ||
    (isMac && event.key === '_') ||
    event.code === 'Minus' ||
    event.code === 'NumpadSubtract'
  );
}

export function shouldHandleGlobalDigitIndex(
  event: Pick<KeyboardEvent, 'shiftKey' | 'code'>,
  isMac: boolean,
): boolean {
  if (!isMac && event.shiftKey) return false;
  return /^Digit[1-9]$/.test(event.code);
}

export { shouldYieldCtrlKeyToTerminal };

export function useGlobalShortcuts() {
  useEffect(() => {
    const isMac = isMacPlatform();
    const onKeyDown = (e: KeyboardEvent) => {
      const ws = useWorkspaceStore.getState();
      const peek = usePeekStore.getState();
      const term = useTerminalStore.getState();
      const activeTab = term.tabs.find((tab) => tab.id === term.activeTabId);

      if (e.key === 'Escape') {
        if (e.isComposing || e.keyCode === 229 || hasEscapeLayer()) return;
        const activePaneSearchOpen = Boolean(
          activeTab && term.panes[activeTab.focusedPaneId]?.searchOpen,
        );
        const inWorkspace = isInteractiveWorkspace(ws.workspaceKind, ws.projectRoot);
        const hasModal = !inWorkspace || hasAnyOpenModal();
        if (
          !hasModal &&
          peek.isOpen &&
          (peek.presentation === 'overlay' || peek.presentation === 'expanded')
        ) {
          const activeEl = document.activeElement as HTMLElement | null;
          if (
            activePaneSearchOpen ||
            activeEl?.closest(
              '[data-pane-search="true"], [data-omni-review], [data-omni-dialogue]',
            ) ||
            document.querySelector('.glass-peek-panel .cm-search, .cm-search')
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

      const key = e.key.toLowerCase();
      const inWorkspace = isInteractiveWorkspace(ws.workspaceKind, ws.projectRoot);

      if (
        inWorkspace &&
        peek.isOpen &&
        !hasAnyOpenModal() &&
        e.altKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.shiftKey &&
        (key === 'z' || e.code === 'KeyZ')
      ) {
        e.preventDefault();
        void executeAction('peek.toggleWordWrap');
        return;
      }

      const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (!mod) return;
      if (isAltGraphEvent(e, isMac)) return;
      if (shouldYieldCtrlKeyToTerminal(e, document.activeElement, isMac)) return;

      const hasProject = ws.projectRoot !== null;

      if (!e.altKey && e.shiftKey && (key === 's' || e.code === 'KeyS')) {
        e.preventDefault();
        void executeAction('workspace.sshManager');
        return;
      }
      if (e.altKey && !e.shiftKey && (key === 'm' || e.code === 'KeyM')) {
        e.preventDefault();
        void executeAction('workspace.peerLink');
        return;
      }
      if (
        (isMac && e.shiftKey && !e.altKey && (key === 'b' || e.code === 'KeyB')) ||
        (!isMac && e.shiftKey && !e.altKey && (key === 'y' || e.code === 'KeyY'))
      ) {
        e.preventDefault();
        void executeAction('workspace.peerBeam');
        return;
      }
      if (e.altKey && !e.shiftKey && (key === 'k' || e.code === 'KeyK')) {
        e.preventDefault();
        void executeAction('workspace.kvmLockCursor');
        return;
      }
      if ((key === 't' || e.code === 'KeyT') && e.altKey && !e.shiftKey) {
        e.preventDefault();
        void executeAction('shell.skinSwitcher');
        return;
      }
      if ((key === 'h' || e.code === 'KeyH') && e.shiftKey && !e.altKey) {
        e.preventDefault();
        void executeAction('workspace.historyCenter');
        return;
      }
      if ((e.key === ',' || e.code === 'Comma') && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        void executeAction('workspace.settings');
        return;
      }
      if (
        (e.key === '/' || e.key === '?' || e.code === 'Slash') &&
        !e.altKey &&
        (isMac ? !e.shiftKey : e.shiftKey)
      ) {
        e.preventDefault();
        void executeAction('workspace.shortcutsModal');
        return;
      }
      if (
        inWorkspace &&
        ws.workspaceKind !== 'remote-sftp' &&
        e.altKey &&
        !e.shiftKey &&
        (key === 'b' || e.code === 'KeyB')
      ) {
        e.preventDefault();
        void executeAction('workspace.databasePanel');
        return;
      }
      if (e.altKey && !e.shiftKey && (key === 'g' || e.code === 'KeyG')) {
        e.preventDefault();
        void executeAction('shell.toggleGlass');
        return;
      }
      if (e.altKey && !e.shiftKey && (key === 'l' || e.code === 'KeyL')) {
        e.preventDefault();
        void executeAction('shell.toggleLocale');
        return;
      }
      if (
        inWorkspace &&
        ((isMac && !e.shiftKey && !e.altKey && (key === 'k' || e.code === 'KeyK')) ||
          (!isMac && e.shiftKey && !e.altKey && (key === 'p' || e.code === 'KeyP')))
      ) {
        e.preventDefault();
        void executeAction('workspace.commandPalette');
        return;
      }
      if (
        inWorkspace &&
        (key === 'e' || e.code === 'KeyE') &&
        !e.altKey &&
        (isMac ? !e.shiftKey : e.shiftKey)
      ) {
        e.preventDefault();
        void executeAction('terminal.draftBox');
        return;
      }
      if (
        inWorkspace &&
        ((isMac && !e.shiftKey && !e.altKey && (key === 'p' || e.code === 'KeyP')) ||
          (!isMac && e.shiftKey && !e.altKey && (key === 'q' || e.code === 'KeyQ')))
      ) {
        e.preventDefault();
        void executeAction('workspace.quickOpen');
        return;
      }
      if (
        hasProject &&
        key === 'f' &&
        (isMac ? e.shiftKey && !e.altKey : !e.shiftKey && e.altKey)
      ) {
        e.preventDefault();
        void executeAction('workspace.projectSearch');
        return;
      }

      const anyModalOpen = hasAnyOpenModal();
      if (anyModalOpen) return;

      const focusScope = resolveActiveFocusScope({
        activeElement: document.activeElement,
        hasBlockingModal: anyModalOpen,
        peekOpen: peek.isOpen,
        peekPresentation: peek.presentation,
        terminalHidden: ws.workspaceKind === 'database-workbench' && !ws.dbTerminalOpen,
      });

      if ((key === 'o' || e.code === 'KeyO') && !e.altKey && (isMac ? !e.shiftKey : e.shiftKey)) {
        e.preventDefault();
        void executeAction('workspace.openProject');
        return;
      }
      if (key === 'n' && e.shiftKey && !e.altKey) {
        e.preventDefault();
        void executeAction('workspace.newScratch');
        return;
      }
      if (!inWorkspace) return;

      if ((key === 'b' || e.code === 'KeyB') && !e.altKey && (isMac ? !e.shiftKey : e.shiftKey)) {
        e.preventDefault();
        void executeAction('workspace.toggleSidebar');
      } else if (
        (isMac && e.shiftKey && !e.altKey && (key === 'p' || e.code === 'KeyP')) ||
        (!isMac && e.shiftKey && !e.altKey && (key === 'g' || e.code === 'KeyG'))
      ) {
        if (peek.isOpen) {
          e.preventDefault();
          void executeAction('peek.togglePin');
        }
      } else if (
        (key === 'u' || e.code === 'KeyU') &&
        e.shiftKey &&
        !e.altKey &&
        isActionAllowedInScope('terminal.jumpNextAttention', focusScope)
      ) {
        e.preventDefault();
        void executeAction('terminal.jumpNextAttention');
      } else if (key === 'm' && e.shiftKey && !e.altKey) {
        if (peek.isOpen) {
          e.preventDefault();
          void executeAction('peek.toggleExpand');
        }
      } else if (key === 's' && !e.shiftKey && !e.altKey) {
        if ((hasProject || Boolean(peek.projectRoot)) && peek.isOpen) {
          e.preventDefault();
          void executeAction('peek.save');
        } else if (
          (document.activeElement as HTMLElement | null)?.closest('[data-embedded-workbench-pane]')
        ) {
          e.preventDefault();
          void executeAction('peek.save');
        }
      } else if (
        key === 'l' &&
        !e.altKey &&
        (hasProject || Boolean(peek.projectRoot)) &&
        peek.isOpen &&
        peek.activeSelection &&
        peek.relPath
      ) {
        e.preventDefault();
        void executeAction(e.shiftKey ? 'peek.sendSnippet' : 'peek.sendLineRef');
      } else if (
        key === 'k' &&
        e.shiftKey &&
        !e.altKey &&
        isActionAllowedInScope('terminal.clearScreen', focusScope)
      ) {
        e.preventDefault();
        void executeAction('terminal.clearScreen');
      } else if (
        key === 'f' &&
        (isMac ? !e.shiftKey : e.shiftKey) &&
        !e.altKey &&
        activeTab &&
        isActionAllowedInScope('terminal.find', focusScope)
      ) {
        e.preventDefault();
        void executeAction('terminal.find');
      } else if (
        (key === 't' || e.code === 'KeyT') &&
        e.shiftKey &&
        (isMac ? !e.altKey : e.altKey)
      ) {
        e.preventDefault();
        e.stopPropagation();
        void executeAction('terminal.reopenClosed');
      } else if (
        (key === 't' || e.code === 'KeyT') &&
        !e.altKey &&
        (isMac ? !e.shiftKey : e.shiftKey)
      ) {
        e.preventDefault();
        void executeAction('terminal.newTab');
      } else if (key === 'd' && activeTab && (isMac ? !e.altKey : e.shiftKey !== e.altKey)) {
        const splitAction =
          (isMac && e.shiftKey) || (!isMac && e.altKey)
            ? 'terminal.splitDown'
            : 'terminal.splitRight';
        if (isActionAllowedInScope(splitAction, focusScope)) {
          e.preventDefault();
          void executeAction(splitAction);
        }
      } else if (
        (e.key === 'Enter' || e.code === 'Enter') &&
        e.shiftKey &&
        !e.altKey &&
        activeTab &&
        isActionAllowedInScope('terminal.toggleZoom', focusScope)
      ) {
        e.preventDefault();
        void executeAction('terminal.toggleZoom');
      } else if (
        !e.altKey &&
        (e.key === '=' || e.key === '+' || e.code === 'Equal' || e.code === 'NumpadAdd')
      ) {
        e.preventDefault();
        void executeAction('terminal.zoomIn');
      } else if (shouldHandleGlobalZoomOut(e, isMac)) {
        e.preventDefault();
        void executeAction('terminal.zoomOut');
      } else if (
        !e.shiftKey &&
        !e.altKey &&
        (e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0')
      ) {
        e.preventDefault();
        void executeAction('terminal.zoomReset');
      } else if (
        (e.key === 'ArrowUp' || e.code === 'ArrowUp') &&
        !e.altKey &&
        (isMac ? !e.shiftKey : e.shiftKey) &&
        isActionAllowedInScope('terminal.prevCommand', focusScope)
      ) {
        e.preventDefault();
        void executeAction('terminal.prevCommand');
      } else if (
        (e.key === 'ArrowDown' || e.code === 'ArrowDown') &&
        !e.altKey &&
        (isMac ? !e.shiftKey : e.shiftKey) &&
        isActionAllowedInScope('terminal.nextCommand', focusScope)
      ) {
        e.preventDefault();
        void executeAction('terminal.nextCommand');
      } else if (
        (key === 'c' || e.code === 'KeyC') &&
        (isMac ? e.shiftKey && !e.altKey : e.altKey && !e.shiftKey) &&
        isActionAllowedInScope('terminal.copyLastOutput', focusScope)
      ) {
        e.preventDefault();
        void executeAction('terminal.copyLastOutput');
      } else if (
        (key === 'w' || e.code === 'KeyW') &&
        !e.altKey &&
        (isMac ? !e.shiftKey : e.shiftKey)
      ) {
        e.preventDefault();
        void executeAction('terminal.closePane');
      } else if (
        !e.shiftKey &&
        !e.altKey &&
        (isMac
          ? e.key === '[' || e.code === 'BracketLeft'
          : e.key === 'PageUp' || e.code === 'PageUp')
      ) {
        e.preventDefault();
        e.stopPropagation();
        void executeAction('terminal.prevTab');
      } else if (
        !e.shiftKey &&
        !e.altKey &&
        (isMac
          ? e.key === ']' || e.code === 'BracketRight'
          : e.key === 'PageDown' || e.code === 'PageDown')
      ) {
        e.preventDefault();
        e.stopPropagation();
        void executeAction('terminal.nextTab');
      } else if (
        (key === 'r' || e.code === 'KeyR') &&
        !e.altKey &&
        (isMac ? !e.shiftKey : e.shiftKey) &&
        isActionAllowedInScope('terminal.restartSession', focusScope)
      ) {
        e.preventDefault();
        void executeAction('terminal.restartSession');
      } else if (shouldHandleGlobalDigitIndex(e, isMac)) {
        const index = Number.parseInt(e.code.slice(5), 10);
        e.preventDefault();
        e.stopPropagation();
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

    const onBubbleKeyDown = (e: KeyboardEvent) => {
      if (isBlockedBrowserShortcut(e, isMac)) {
        e.preventDefault();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keydown', onBubbleKeyDown, false);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keydown', onBubbleKeyDown, false);
    };
  }, []);
}
