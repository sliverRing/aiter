export interface PaneReadinessSnapshot {
  ptyId: string;
  bracketedPasteMode: boolean;
  outputCount: number;
  lastOutputAtMs: number;
}

const readinessByPane = new Map<string, PaneReadinessSnapshot>();
const listenersByPane = new Map<string, Set<(snap: PaneReadinessSnapshot) => void>>();

/** Records parsed terminal output so delayed prompt delivery waits until TUI boot settles. */
export function recordPaneOutput(paneId: string, ptyId: string, bracketedPasteMode: boolean): void {
  const prev = readinessByPane.get(paneId);
  const next: PaneReadinessSnapshot = {
    ptyId,
    bracketedPasteMode,
    outputCount: prev?.ptyId === ptyId ? prev.outputCount + 1 : 1,
    lastOutputAtMs: Date.now(),
  };
  readinessByPane.set(paneId, next);
  const listeners = listenersByPane.get(paneId);
  if (!listeners) return;
  for (const cb of listeners) {
    cb(next);
  }
}

export function clearPaneReadiness(paneId: string): void {
  readinessByPane.delete(paneId);
}

export function getPaneReadiness(paneId: string): PaneReadinessSnapshot | undefined {
  return readinessByPane.get(paneId);
}

export function subscribePaneReadiness(
  paneId: string,
  cb: (snap: PaneReadinessSnapshot) => void,
): () => void {
  let set = listenersByPane.get(paneId);
  if (!set) {
    set = new Set();
    listenersByPane.set(paneId, set);
  }
  set.add(cb);
  return () => {
    const cur = listenersByPane.get(paneId);
    if (!cur) return;
    cur.delete(cb);
    if (cur.size === 0) {
      listenersByPane.delete(paneId);
    }
  };
}
