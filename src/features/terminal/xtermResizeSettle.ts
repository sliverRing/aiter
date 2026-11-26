import type { FitAddon } from '@xterm/addon-fit';
import type { Terminal } from '@xterm/xterm';

export interface TerminalPixelDimensions {
  pixelWidth: number;
  pixelHeight: number;
}

/** Measures the terminal screen canvas dimensions in CSS pixels for TIOCGWINSZ. */
export function measureTerminalPixels(
  term: Pick<Terminal, 'element'>,
  host: HTMLElement,
): TerminalPixelDimensions {
  const screenRect = term.element?.querySelector('.xterm-screen')?.getBoundingClientRect();
  const width = screenRect && screenRect.width > 0 ? screenRect.width : host.clientWidth;
  const height = screenRect && screenRect.height > 0 ? screenRect.height : host.clientHeight;
  return {
    pixelWidth: Math.max(0, Math.min(65_535, Math.round(width))),
    pixelHeight: Math.max(0, Math.min(65_535, Math.round(height))),
  };
}

export interface ResizeSettleController {
  schedule: () => void;
  flushNow: () => void;
  dispose: () => void;
}

/**
 * Coalesces container resize bursts and defers PTY resize IPC while the user is
 * actively dragging split dividers or the sidebar, settling once drag completes.
 */
export function createResizeSettleController({
  term,
  fitAddon,
  host,
  onFitted,
  onCommitPtySize,
  settleDelayMs = 150,
}: {
  term: Terminal;
  fitAddon: FitAddon;
  host: HTMLElement;
  onFitted?: (() => void) | undefined;
  onCommitPtySize: (cols: number, rows: number, pixelWidth: number, pixelHeight: number) => void;
  settleDelayMs?: number;
}): ResizeSettleController {
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastCols = Math.max(10, term.cols || 80);
  let lastRows = Math.max(4, term.rows || 24);
  let lastPxWidth = 0;
  let lastPxHeight = 0;

  const commitFit = () => {
    if (disposed || host.clientWidth <= 0 || host.clientHeight <= 0) return;
    fitAddon.fit();
    onFitted?.();
    const { pixelWidth, pixelHeight } = measureTerminalPixels(term, host);
    const cols = Math.max(10, term.cols || 80);
    const rows = Math.max(4, term.rows || 24);
    if (
      cols !== lastCols ||
      rows !== lastRows ||
      pixelWidth !== lastPxWidth ||
      pixelHeight !== lastPxHeight
    ) {
      lastCols = cols;
      lastRows = rows;
      lastPxWidth = pixelWidth;
      lastPxHeight = pixelHeight;
      onCommitPtySize(cols, rows, pixelWidth, pixelHeight);
    }
  };

  const schedule = () => {
    if (disposed) return;
    if (timer !== null) clearTimeout(timer);
    if (document.body.dataset.resizing === 'true') {
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      if (document.body.dataset.resizing === 'true') return;
      commitFit();
    }, settleDelayMs);
  };

  const onDragSettled = () => {
    if (disposed) return;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    commitFit();
  };
  window.addEventListener('aiter:resize-settled', onDragSettled);

  return {
    schedule,
    flushNow: onDragSettled,
    dispose: () => {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      window.removeEventListener('aiter:resize-settled', onDragSettled);
    },
  };
}
