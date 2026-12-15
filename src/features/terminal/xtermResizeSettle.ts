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

type PtySize = [cols: number, rows: number, pixelWidth: number, pixelHeight: number];

export interface ResizeSettleController {
  schedule: () => void;
  flushNow: () => void;
  invalidateMetrics: () => void;
  recordSpawnSize: (cols: number, rows: number, pixelWidth: number, pixelHeight: number) => void;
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
  onDprChange,
  onCommitPtySize,
  onResizeError,
  settleDelayMs = 150,
}: {
  term: Terminal;
  fitAddon: FitAddon;
  host: HTMLElement;
  onFitted?: (() => void) | undefined;
  onDprChange?: (() => void) | undefined;
  onCommitPtySize: (...size: PtySize) => Promise<void> | undefined;
  onResizeError: (error: unknown) => void;
  settleDelayMs?: number;
}): ResizeSettleController {
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastSize: PtySize | null = null;
  let inFlight: Promise<void> | undefined;

  let lastHost: { width: number; height: number; dpr: number } | null = null;

  // Keep local xterm fitting responsive. A PTY has one outstanding IPC and
  // only the latest desired geometry survives while the native call is busy.
  const sendLatest = async (retry = true): Promise<void> => {
    if (disposed || inFlight || !lastSize) return;
    const sent = lastSize;
    const request = onCommitPtySize(...sent);
    if (!request) {
      lastSize = null;
      return;
    }
    inFlight = request;
    try {
      await request;
    } catch (error) {
      if (disposed || inFlight !== request) return;
      inFlight = undefined;
      if (lastSize !== sent) void sendLatest();
      else if (retry) void sendLatest(false);
      else {
        lastSize = null;
        onResizeError(error);
      }
      return;
    }
    if (disposed || inFlight !== request) return;
    inFlight = undefined;
    if (lastSize && sent.some((value, i) => value !== lastSize?.[i])) void sendLatest();
  };

  const commitFit = () => {
    if (disposed || host.clientWidth <= 0 || host.clientHeight <= 0) return;
    const width = host.clientWidth;
    const height = host.clientHeight;
    const dpr = window.devicePixelRatio;
    const pixels = measureTerminalPixels(term, host);
    if (
      lastHost?.width === width &&
      lastHost.height === height &&
      lastHost.dpr === dpr &&
      lastSize &&
      lastSize[0] === term.cols &&
      lastSize[1] === term.rows &&
      lastSize[2] === pixels.pixelWidth &&
      lastSize[3] === pixels.pixelHeight
    )
      return;
    const grid = fitAddon.proposeDimensions();
    if (!grid) return;
    const needsFit = grid.cols !== term.cols || grid.rows !== term.rows;
    if (needsFit) fitAddon.fit();
    onFitted?.();
    const { pixelWidth, pixelHeight } = needsFit ? measureTerminalPixels(term, host) : pixels;
    lastHost = { width, height, dpr };
    const cols = Math.max(10, term.cols || 80);
    const rows = Math.max(4, term.rows || 24);
    const next: PtySize = [cols, rows, pixelWidth, pixelHeight];
    if (lastSize && next.every((value, i) => value === lastSize?.[i])) return;
    lastSize = next;
    void sendLatest();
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
  const invalidateMetrics = () => {
    lastHost = null;
    schedule();
  };
  document.fonts.addEventListener('loadingdone', invalidateMetrics);
  let resolution = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  const onResolutionChange = () => {
    resolution.removeEventListener('change', onResolutionChange);
    resolution = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    resolution.addEventListener('change', onResolutionChange);
    lastHost = null;
    onDprChange?.();
    schedule();
  };
  resolution.addEventListener('change', onResolutionChange);

  return {
    schedule,
    invalidateMetrics,
    flushNow: onDragSettled,
    recordSpawnSize: (...size) => {
      inFlight = undefined;
      lastSize = size;
    },
    dispose: () => {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      window.removeEventListener('aiter:resize-settled', onDragSettled);
      resolution.removeEventListener('change', onResolutionChange);
      document.fonts.removeEventListener('loadingdone', invalidateMetrics);
    },
  };
}
