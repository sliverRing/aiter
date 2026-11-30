import type { IBufferLine, IBufferRange, IDisposable, ILinkHandler, Terminal } from '@xterm/xterm';

import { clipboardSaveImage, ptyWrite } from '@/core/ipc';
import {
  type ResolvedTerminalLinkTarget,
  type TerminalLinkContext,
  findTerminalLinksInLine,
  formatImagePasteRef,
  parseTerminalLinkTarget,
} from '@/core/utils';
import type { PaneLaunchSpec } from './storeHelpers';
import type { TerminalHoverPopup } from './terminalHoverPopup';

const encoder = new TextEncoder();
const paneTailReaders = new Map<string, (maxLines: number) => string[]>();
const paneFocusTargets = new Map<string, () => void>();

export function registerPaneFocusTarget(paneId: string, focusFn: () => void): () => void {
  paneFocusTargets.set(paneId, focusFn);
  return () => {
    if (paneFocusTargets.get(paneId) === focusFn) {
      paneFocusTargets.delete(paneId);
    }
  };
}

export function focusPaneDomSync(paneId: string): boolean {
  if (typeof document === 'undefined') return false;
  const activeEl = document.activeElement as HTMLElement | null;
  if (activeEl && activeEl !== document.body) {
    const ownerSlot = activeEl.closest?.('[data-pane-slot]');
    if (ownerSlot && ownerSlot.getAttribute('data-pane-slot') !== paneId) {
      activeEl.blur();
    }
  }
  const focusFn = paneFocusTargets.get(paneId);
  if (focusFn) {
    focusFn();
  }
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      const currentActive = document.activeElement as HTMLElement | null;
      if (currentActive?.closest?.('[role="dialog"]')) return;
      const targetSlot = document.querySelector<HTMLElement>(`[data-pane-slot="${paneId}"]`);
      if (!targetSlot || targetSlot.classList.contains('hidden')) return;
      if (currentActive && targetSlot.contains(currentActive)) return;
      paneFocusTargets.get(paneId)?.();
    });
  }
  return Boolean(focusFn);
}

export function registerPaneTailReader(
  paneId: string,
  reader: (maxLines: number) => string[],
): { invalidate(): void; dispose(): void } {
  let cached: { limit: number; lines: string[] } | null = null;
  const read = (limit: number) => {
    if (cached?.limit !== limit) cached = { limit, lines: reader(limit) };
    return cached.lines;
  };
  paneTailReaders.set(paneId, read);
  return {
    invalidate: () => {
      cached = null;
    },
    dispose: () => {
      if (paneTailReaders.get(paneId) === read) paneTailReaders.delete(paneId);
    },
  };
}

export function readPaneTailSync(paneId: string, maxLines = 200): string[] | null {
  const reader = paneTailReaders.get(paneId);
  if (!reader) return null;
  try {
    return reader(maxLines);
  } catch {
    return null;
  }
}

export function extractXtermBufferTail(term: Terminal, maxLines = 200): string[] {
  const buf = term.buffer.active;
  let lastNonEmpty = -1;
  for (let row = buf.length - 1; row >= 0; row -= 1) {
    const line = buf.getLine(row);
    if (line && line.translateToString(true).trim().length > 0) {
      lastNonEmpty = row;
      break;
    }
  }
  if (lastNonEmpty < 0) return [];
  const start = Math.max(0, lastNonEmpty - maxLines + 1);
  const out: string[] = [];
  for (let row = start; row <= lastNonEmpty; row += 1) {
    const line = buf.getLine(row);
    if (line) {
      out.push(line.translateToString(true));
    }
  }
  return out;
}

export interface LinkCellLike {
  getChars(): string;
  getWidth(): number;
}

export interface LinkLineLike {
  readonly length: number;
  getCell?(index: number): LinkCellLike | undefined;
}

export interface HoveredLinkState {
  resolved: ResolvedTerminalLinkTarget;
}

export interface TerminalLinkRoutingOptions {
  isMac: boolean;
  hoverHint: string;
  getContext: () => TerminalLinkContext;
  hoverPopup: TerminalHoverPopup;
  onActivateResolved: (target: ResolvedTerminalLinkTarget) => void;
  onHoverChange?: (hovered: HoveredLinkState | null) => void;
}

export function isLinkActivationModifier(
  event: Pick<MouseEvent, 'metaKey' | 'ctrlKey'>,
  isMac: boolean,
): boolean {
  return isMac ? event.metaKey || event.ctrlKey : event.ctrlKey;
}

export function shouldInterceptTuiLinkClick(
  mouseTrackingMode: 'none' | 'x10' | 'vt200' | 'drag' | 'any',
  event: Pick<MouseEvent, 'button' | 'metaKey' | 'ctrlKey'>,
  isMac: boolean,
): boolean {
  return (
    mouseTrackingMode !== 'none' && event.button === 0 && isLinkActivationModifier(event, isMac)
  );
}

export function formatLinkHoverLabel(target: ResolvedTerminalLinkTarget): string {
  if (target.kind === 'url') {
    return target.target;
  }
  const base = target.kind === 'file' ? target.relPath : target.absPath;
  if (target.line === undefined) return base;
  return target.col !== undefined
    ? `${base}:${target.line}:${target.col}`
    : `${base}:${target.line}`;
}

export function mapStringRangeToCellRange(
  line: Pick<IBufferLine, 'length'> & LinkLineLike,
  startIdx: number,
  endIdx: number,
  bufferLineNumber: number,
): IBufferRange {
  if (typeof line.getCell !== 'function' || startIdx >= endIdx) {
    return {
      start: { x: startIdx + 1, y: bufferLineNumber },
      end: { x: Math.max(startIdx + 1, endIdx), y: bufferLineNumber },
    };
  }

  let strOffset = 0;
  let startCell = startIdx + 1;
  let endCell = Math.max(startIdx + 1, endIdx);
  let foundStart = false;

  for (let col = 0; col < line.length; col += 1) {
    const cell = line.getCell(col);
    if (!cell) continue;
    const width = cell.getWidth();
    if (width <= 0) continue;
    const text = cell.getChars();
    const charLen = text.length > 0 ? text.length : 1;
    const cellNextStrOffset = strOffset + charLen;

    if (!foundStart && startIdx >= strOffset && startIdx < cellNextStrOffset) {
      startCell = col + 1;
      foundStart = true;
    }
    if (endIdx > strOffset && endIdx <= cellNextStrOffset) {
      endCell = col + width;
      break;
    }
    endCell = col + width;
    strOffset = cellNextStrOffset;
  }

  return {
    start: { x: startCell, y: bufferLineNumber },
    end: { x: Math.max(startCell, endCell), y: bufferLineNumber },
  };
}

export function createOsc8LinkHandler(opts: TerminalLinkRoutingOptions): ILinkHandler {
  return {
    allowNonHttpProtocols: true,
    activate(event, uri) {
      if (!isLinkActivationModifier(event, opts.isMac)) return;
      const resolved = parseTerminalLinkTarget(uri, opts.getContext());
      if (resolved) opts.onActivateResolved(resolved);
    },
    hover(event, uri) {
      const resolved = parseTerminalLinkTarget(uri, opts.getContext());
      if (!resolved) {
        opts.hoverPopup.hide();
        opts.onHoverChange?.(null);
        return;
      }
      opts.onHoverChange?.({ resolved });
      opts.hoverPopup.show(event, formatLinkHoverLabel(resolved), opts.hoverHint);
    },
    leave() {
      opts.hoverPopup.hide();
      opts.onHoverChange?.(null);
    },
  };
}

export function attachTerminalLinkProvider(
  term: Terminal,
  opts: TerminalLinkRoutingOptions,
): IDisposable {
  return term.registerLinkProvider({
    provideLinks(bufferLineNumber, callback) {
      const line = term.buffer.active.getLine(bufferLineNumber - 1);
      if (!line) {
        callback(undefined);
        return;
      }
      const lineText = line.translateToString(true);
      const parsed = findTerminalLinksInLine(lineText);
      if (parsed.length === 0) {
        callback(undefined);
        return;
      }
      callback(
        parsed.map((item) => {
          const resolveCurrent = () => parseTerminalLinkTarget(item.raw, opts.getContext());
          return {
            range: mapStringRangeToCellRange(line, item.startCol, item.endCol, bufferLineNumber),
            text: item.raw,
            activate(event) {
              if (!isLinkActivationModifier(event, opts.isMac)) return;
              const resolved = resolveCurrent();
              if (resolved) opts.onActivateResolved(resolved);
            },
            hover(event) {
              const resolved = resolveCurrent();
              if (!resolved) {
                opts.hoverPopup.hide();
                opts.onHoverChange?.(null);
                return;
              }
              opts.onHoverChange?.({ resolved });
              opts.hoverPopup.show(event, formatLinkHoverLabel(resolved), opts.hoverHint);
            },
            leave() {
              opts.hoverPopup.hide();
              opts.onHoverChange?.(null);
            },
          };
        }),
      );
    },
  });
}

export function handleTerminalImagePaste(
  event: ClipboardEvent,
  projectRoot: string,
  getPtyId: () => string | null,
  launchSpec: PaneLaunchSpec,
  onPasted: (fileName: string) => void,
  onError: (err: unknown) => void,
): void {
  const plain = event.clipboardData?.getData('text/plain') ?? '';
  if (plain.length > 0) return;

  const ptyId = getPtyId();
  if (!ptyId) return;

  event.preventDefault();
  void clipboardSaveImage(projectRoot).then(
    (saved) => {
      if (!saved) return;
      const livePty = getPtyId();
      if (!livePty) return;
      const refText = formatImagePasteRef(
        launchSpec.imagePasteMode,
        launchSpec.fileRefTemplate,
        saved.absPath,
      );
      void ptyWrite(livePty, encoder.encode(refText));
      onPasted(saved.fileName);
    },
    (err: unknown) => onError(err),
  );
}
