export interface ClosedHistoryEntry {
  source: 'terminal' | 'peek' | 'workbench';
  restore: () => boolean | Promise<boolean>;
}

const MAX_CLOSED_HISTORY = 25;
let closedHistory: ClosedHistoryEntry[] = [];

export function pushClosedHistory(entry: ClosedHistoryEntry): void {
  closedHistory = [...closedHistory, entry].slice(-MAX_CLOSED_HISTORY);
}

export async function popAndRestoreClosedHistory(): Promise<boolean> {
  while (closedHistory.length > 0) {
    const entry = closedHistory[closedHistory.length - 1];
    closedHistory = closedHistory.slice(0, -1);
    if (!entry) continue;
    try {
      const ok = await entry.restore();
      if (ok) return true;
    } catch {
      // Skip stale entries whose target pane/root was already removed
    }
  }
  return false;
}

export function clearClosedHistory(): void {
  closedHistory = [];
}

export function peekClosedHistoryLength(): number {
  return closedHistory.length;
}
