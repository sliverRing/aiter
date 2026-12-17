import { WebglAddon } from '@xterm/addon-webgl';
import type { Terminal } from '@xterm/xterm';

import { acquireWebgl, isWebglBlocked, markWebglContextLost, touchWebgl } from './webglPool';

export const HIDPI_WEBGL_TRANSPARENCY_MIN_DPR = 1.5;

export function shouldAllowWebglWithTransparency(dpr?: number): boolean {
  const resolved = dpr ?? (typeof window !== 'undefined' ? window.devicePixelRatio : 1);
  return Number.isFinite(resolved) && resolved >= HIDPI_WEBGL_TRANSPARENCY_MIN_DPR;
}

export function isFractionalDpr(dpr: number): boolean {
  return Number.isFinite(dpr) && Math.abs(dpr - Math.round(dpr)) > 0.01;
}

export function shouldAllowWebglForDisplay(opts: {
  transparent: boolean;
  dpr?: number | undefined;
  /** Retained for call-site compatibility; no longer gates WebGL on Windows. */
  isWindows?: boolean | undefined;
}): boolean {
  const resolvedDpr = opts.dpr ?? (typeof window !== 'undefined' ? window.devicePixelRatio : 1);
  // Windows 125%/150%/175% (fractional DPR) must keep WebGL — xterm 6 has no Canvas2D
  // fallback, and DOM renderer drops frames / warps TUI box drawing. Glyph sharpness
  // is handled by the patched `@xterm/addon-webgl` atlas + per-pane context-loss demotion
  // in `webglPool` instead of a hard platform/DPR ban.
  if (opts.transparent && !shouldAllowWebglWithTransparency(resolvedDpr)) {
    return false;
  }
  return true;
}

export function attachPaneWebglAddon(
  paneId: string,
  term: Terminal,
  webglRef: { current: WebglAddon | null },
  isVisible: () => boolean,
  onRendererChange: () => void,
): void {
  if (webglRef.current) {
    touchWebgl(paneId);
    return;
  }
  if (isWebglBlocked(paneId)) return;
  try {
    webglRef.current = acquireWebgl(
      paneId,
      () => {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => {
          markWebglContextLost(paneId);
          if (webglRef.current === webgl) webglRef.current = null;
        });
        term.loadAddon(webgl);
        return webgl;
      },
      () => {
        webglRef.current = null;
        onRendererChange();
      },
      isVisible,
    );
    if (webglRef.current) onRendererChange();
  } catch {
    markWebglContextLost(paneId);
    webglRef.current = null;
  }
}
