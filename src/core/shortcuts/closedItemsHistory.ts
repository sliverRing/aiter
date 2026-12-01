import { useToastStore } from '@/core/toast';

export interface ClosedHistoryEntry {
  source: 'terminal' | 'peek' | 'workbench';
  restore: () => boolean | Promise<boolean>;
}

const MAX_CLOSED_HISTORY = 20;
let closedHistory: ClosedHistoryEntry[] = [];

function dismissUndoNotice(): void {
  const { toast, clearToast } = useToastStore.getState();
  if (toast?.action?.shortcut === 'terminal.reopenClosed') clearToast();
}

export function pushClosedHistory(entry: ClosedHistoryEntry): () => Promise<boolean> {
  closedHistory = [...closedHistory, entry].slice(-MAX_CLOSED_HISTORY);
  dismissUndoNotice();
  return () => restoreEntry(entry);
}

async function restoreEntry(entry: ClosedHistoryEntry): Promise<boolean> {
  const index = closedHistory.indexOf(entry);
  if (index < 0) return false;
  closedHistory.splice(index, 1);
  try {
    return await entry.restore();
  } catch {
    return false;
  }
}

export async function popAndRestoreClosedHistory(): Promise<boolean> {
  for (const entry of [...closedHistory].reverse()) {
    if (await restoreEntry(entry)) return true;
  }
  return false;
}

export function clearClosedHistory(): void {
  closedHistory = [];
  dismissUndoNotice();
}

export function peekClosedHistoryLength(): number {
  return closedHistory.length;
}
