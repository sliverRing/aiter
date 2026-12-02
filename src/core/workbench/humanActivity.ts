export { isTerminalProtocolReply } from '@/core/utils';

const humanInputAtMs = new Map<string, number>();
const listeners = new Set<(paneId: string) => void>();

export function recordHumanPaneInput(paneId: string, nowMs: number = Date.now()): void {
  if (!paneId) return;
  humanInputAtMs.set(paneId, nowMs);
  for (const listener of listeners) {
    listener(paneId);
  }
}

export function getHumanPaneInputAtMs(paneId: string): number | null {
  return humanInputAtMs.get(paneId) ?? null;
}

export function clearHumanPaneInput(paneId: string): void {
  humanInputAtMs.delete(paneId);
}

export function subscribeHumanActivity(listener: (paneId: string) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
