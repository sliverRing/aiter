import { WebglAddon } from '@xterm/addon-webgl';
import type { Terminal } from '@xterm/xterm';
import { acquireWebgl, isWebglBlocked, markWebglContextLost, touchWebgl } from './webglPool';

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
