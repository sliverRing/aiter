import type { Terminal } from '@xterm/xterm';

import { clipboardWriteText } from '@/core/ipc';
import { trimSelectionTrailingSpaces } from '@/core/utils';
import type { PromptInputAnchor } from './commandBlocks';
import type { PaneLaunchSpec } from './storeHelpers';
import {
  buildClearInputSequence,
  type DetectedInputSelection,
  detectTerminalInputSelection,
  isSelectionMatchingDetected,
} from './terminalInputSelection';
import type { TerminalKeyAction } from './terminalKeymap';
import {
  handleTerminalImagePaste,
  normalizeTerminalPastePayload,
  pasteClipboardIntoTerminal,
} from './xtermHelpers';

export interface PaneEditHandler {
  copySelection: () => boolean;
  cutSelection: () => boolean;
  pasteClipboard: () => void;
  selectAll: () => void;
  hasActiveInputSelection: () => boolean;
  consumeClearSequenceIfSelected: () => string | null;
  syncSelectionState: () => void;
  clearInputSelectionState: () => void;
}

const paneEditHandlers = new Map<string, PaneEditHandler>();

export function registerPaneEditHandler(paneId: string, handler: PaneEditHandler): () => void {
  paneEditHandlers.set(paneId, handler);
  return () => {
    if (paneEditHandlers.get(paneId) === handler) {
      paneEditHandlers.delete(paneId);
    }
  };
}

export function runPaneEditAction(
  paneId: string,
  action: 'copy' | 'paste' | 'select-all',
): boolean {
  const handler = paneEditHandlers.get(paneId);
  if (!handler) return false;
  if (action === 'copy') return handler.copySelection();
  if (action === 'paste') {
    handler.pasteClipboard();
    return true;
  }
  handler.selectAll();
  return true;
}

export function createXtermEditHandler(opts: {
  term: Terminal;
  getProjectRoot: () => string;
  getPtyId: () => string | null;
  getPromptAnchor?: (() => PromptInputAnchor | null) | undefined;
  launchSpec: PaneLaunchSpec;
  writeText: (payload: string) => void;
  onCopied: (chars: number) => void;
  onImagePasted: (fileName: string) => void;
  onError: (err: unknown) => void;
  onCopyFailed: () => void;
}): PaneEditHandler {
  let activeInputSelection: DetectedInputSelection | null = null;
  let applyingInputSelection = false;

  const getMatchingInputSelection = (): DetectedInputSelection | null => {
    if (!activeInputSelection) return null;
    if (!opts.term.hasSelection()) {
      activeInputSelection = null;
      return null;
    }
    if (!isSelectionMatchingDetected(opts.term.getSelectionPosition(), activeInputSelection)) {
      activeInputSelection = null;
      return null;
    }
    return activeInputSelection;
  };

  const consumeClearSequenceIfSelected = (): string | null => {
    const matched = getMatchingInputSelection();
    if (!matched) {
      activeInputSelection = null;
      return null;
    }
    const seq = buildClearInputSequence(matched, opts.term.modes.applicationCursorKeysMode);
    activeInputSelection = null;
    opts.term.clearSelection();
    return seq;
  };

  return {
    copySelection: () => {
      if (!opts.term.hasSelection()) return false;
      const matched = getMatchingInputSelection();
      const selected = matched
        ? matched.text
        : trimSelectionTrailingSpaces(opts.term.getSelection());
      activeInputSelection = null;
      opts.term.clearSelection();
      void clipboardWriteText(selected).then(
        () => opts.onCopied(selected.length),
        opts.onCopyFailed,
      );
      return true;
    },
    cutSelection: () => {
      const matched = getMatchingInputSelection();
      if (!matched) return false;
      const clearSeq = buildClearInputSequence(matched, opts.term.modes.applicationCursorKeysMode);
      const selected = matched.text;
      activeInputSelection = null;
      opts.term.clearSelection();
      void clipboardWriteText(selected).then(
        () => opts.onCopied(selected.length),
        opts.onCopyFailed,
      );
      opts.writeText(clearSeq);
      return true;
    },
    pasteClipboard: () => {
      void pasteClipboardIntoTerminal({
        projectRoot: opts.getProjectRoot(),
        term: opts.term,
        getPtyId: opts.getPtyId,
        launchSpec: opts.launchSpec,
        writeText: (payload) => {
          const prefix = consumeClearSequenceIfSelected() ?? '';
          opts.writeText(prefix + payload);
        },
        consumeClearPrefix: consumeClearSequenceIfSelected,
        onImagePasted: opts.onImagePasted,
        onError: opts.onError,
      });
    },
    selectAll: () => {
      if (getMatchingInputSelection()) {
        activeInputSelection = null;
        opts.term.selectAll();
        opts.term.focus();
        return;
      }
      const detected = detectTerminalInputSelection(opts.term, {
        promptAnchor: opts.getPromptAnchor?.() ?? null,
      });
      if (detected) {
        activeInputSelection = detected;
        applyingInputSelection = true;
        try {
          opts.term.select(detected.startCol, detected.startRow, detected.length);
        } finally {
          applyingInputSelection = false;
        }
        opts.term.focus();
        return;
      }
      activeInputSelection = null;
      opts.term.selectAll();
      opts.term.focus();
    },
    hasActiveInputSelection: () => getMatchingInputSelection() !== null,
    consumeClearSequenceIfSelected,
    syncSelectionState: () => {
      if (applyingInputSelection || !activeInputSelection) return;
      if (
        !opts.term.hasSelection() ||
        !isSelectionMatchingDetected(opts.term.getSelectionPosition(), activeInputSelection)
      ) {
        activeInputSelection = null;
      }
    },
    clearInputSelectionState: () => {
      activeInputSelection = null;
    },
  };
}

export interface SmartEditBridge {
  consumePendingPrefix: () => string | null;
  clearPendingPrefix: () => void;
  prepareClipboardPaste: (evt: ClipboardEvent) => void;
  handleKeyEvent: (
    event: KeyboardEvent,
    action: TerminalKeyAction,
    isMac: boolean,
  ) => boolean | null;
  attachDomListeners: () => () => void;
}

/**
 * Coordinates smart input selection editing behaviors (delete, cut, paste,
 * typing replacement, IME composition replacement, and Escape cancellation)
 * cleanly outside `XtermPane`.
 */
export function createSmartEditBridge(opts: {
  term: Terminal;
  host: HTMLElement;
  editHandler: PaneEditHandler;
  getProjectRoot: () => string;
  getPtyId: () => string | null;
  launchSpec: PaneLaunchSpec;
  isActive: () => boolean;
  isDisposed: () => boolean;
  writeUserInput: (input: string) => void;
  onImagePasted: (fileName: string) => void;
  onError: (err: unknown) => void;
}): SmartEditBridge {
  let pendingClearPrefix: string | null = null;

  const prepareClipboardPaste = (evt: ClipboardEvent) => {
    const hasImage = evt.clipboardData
      ? Array.from(evt.clipboardData.items ?? []).some((item) => item.type.startsWith('image/'))
      : false;
    const plainText = evt.clipboardData?.getData('text/plain') ?? '';
    if (!hasImage && plainText.length > 0) {
      const clearSeq = opts.editHandler.consumeClearSequenceIfSelected();
      if (clearSeq) pendingClearPrefix = clearSeq;
    }
  };

  return {
    consumePendingPrefix: () => {
      const prefix = pendingClearPrefix;
      pendingClearPrefix = null;
      return prefix;
    },
    clearPendingPrefix: () => {
      pendingClearPrefix = null;
    },
    prepareClipboardPaste,
    handleKeyEvent: (event: KeyboardEvent, action: TerminalKeyAction, isMac: boolean) => {
      if (action.type === 'select-all') {
        event.preventDefault();
        opts.editHandler.selectAll();
        return false;
      }
      if (action.type === 'cut-selection') {
        if (opts.editHandler.cutSelection()) event.preventDefault();
        return false;
      }
      if (
        event.type !== 'keydown' ||
        event.isComposing ||
        event.keyCode === 229 ||
        !opts.editHandler.hasActiveInputSelection()
      ) {
        return null;
      }
      if (
        event.key === 'Escape' &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        opts.editHandler.clearInputSelectionState();
        opts.term.clearSelection();
        return false;
      }
      const isDeleteKey =
        (event.key === 'Backspace' ||
          event.code === 'Backspace' ||
          event.key === 'Delete' ||
          event.code === 'Delete') &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        (!event.metaKey || isMac);
      if (isDeleteKey) {
        const clearSeq = opts.editHandler.consumeClearSequenceIfSelected();
        if (clearSeq) {
          event.preventDefault();
          pendingClearPrefix = null;
          opts.writeUserInput(clearSeq);
          return false;
        }
      }
      const isNavKey =
        (event.key === 'ArrowLeft' ||
          event.key === 'ArrowRight' ||
          event.key === 'ArrowUp' ||
          event.key === 'ArrowDown' ||
          event.key === 'Home' ||
          event.key === 'End') &&
        !event.metaKey &&
        !event.ctrlKey;
      if (isNavKey) {
        opts.editHandler.clearInputSelectionState();
        opts.term.clearSelection();
        return null;
      }
      if (
        action.type === 'xterm' &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        event.key.length === 1
      ) {
        const clearSeq = opts.editHandler.consumeClearSequenceIfSelected();
        if (clearSeq) pendingClearPrefix = clearSeq;
      }
      return null;
    },
    attachDomListeners: () => {
      const selectionDisp = opts.term.onSelectionChange(() => {
        opts.editHandler.syncSelectionState();
      });
      const onCompositionStart = () => {
        if (opts.isDisposed() || !opts.isActive()) return;
        const clearSeq = opts.editHandler.consumeClearSequenceIfSelected();
        if (clearSeq) {
          pendingClearPrefix = null;
          opts.writeUserInput(clearSeq);
        }
      };
      const onTextareaBlur = () => {
        pendingClearPrefix = null;
      };
      const onCutCapture = (evt: ClipboardEvent) => {
        if (opts.editHandler.cutSelection()) evt.preventDefault();
      };
      const onPasteCapture = (evt: ClipboardEvent) => {
        prepareClipboardPaste(evt);
        handleTerminalImagePaste(
          evt,
          opts.getProjectRoot(),
          opts.getPtyId,
          opts.launchSpec,
          opts.onImagePasted,
          opts.onError,
          (txt) => {
            const prefix = opts.editHandler.consumeClearSequenceIfSelected() ?? '';
            opts.writeUserInput(
              prefix +
                normalizeTerminalPastePayload(txt, Boolean(opts.term.modes.bracketedPasteMode)),
            );
          },
          () => opts.editHandler.consumeClearSequenceIfSelected(),
        );
      };
      opts.term.textarea?.addEventListener('compositionstart', onCompositionStart);
      opts.term.textarea?.addEventListener('blur', onTextareaBlur);
      opts.host.addEventListener('cut', onCutCapture, true);
      opts.host.addEventListener('paste', onPasteCapture, true);
      return () => {
        selectionDisp.dispose();
        opts.term.textarea?.removeEventListener('compositionstart', onCompositionStart);
        opts.term.textarea?.removeEventListener('blur', onTextareaBlur);
        opts.host.removeEventListener('cut', onCutCapture, true);
        opts.host.removeEventListener('paste', onPasteCapture, true);
      };
    },
  };
}
