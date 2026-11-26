import type { SessionCliKind } from '@/core/contracts/generated';
import { historyAiSessionBindLatest } from '@/core/ipc';
import { useTerminalStore } from './store';

export interface SessionBinder {
  schedule: (delays: readonly number[], fromInput?: boolean) => void;
  setBaseCwd: (cwd: string) => void;
  dispose: () => void;
}

/**
 * Periodically binds a running AI CLI pane to its newly created local session
 * record so multi-pane auto-resume targets exact session IDs rather than `--last`.
 */
export function createSessionBinder(
  paneId: string,
  cliKind: SessionCliKind | null,
  initialCwd: string,
): SessionBinder {
  let disposed = false;
  let baseCwd = initialCwd;
  const initTimers: Array<ReturnType<typeof setTimeout>> = [];
  let inputTimers: Array<ReturnType<typeof setTimeout>> = [];

  const attemptBind = () => {
    if (disposed || !cliKind) return;
    const bindCwd = useTerminalStore.getState().panes[paneId]?.liveCwd || baseCwd;
    void historyAiSessionBindLatest(cliKind, bindCwd).then(
      (found) => {
        if (disposed || !found) return;
        const store = useTerminalStore.getState();
        const currentPane = store.panes[paneId];
        if (!currentPane) return;
        if (!currentPane.aiSessionId) {
          const claimedElsewhere = Object.values(store.panes).some(
            (p) => p.id !== paneId && p.ptyId && p.aiSessionId === found.sessionId,
          );
          if (!claimedElsewhere) {
            store.setPaneAiSessionId(paneId, found.sessionId, found.title);
          }
        } else if (
          currentPane.aiSessionId === found.sessionId &&
          found.title.trim() &&
          found.title.trim() !== currentPane.title
        ) {
          store.setPaneAiSessionId(paneId, found.sessionId, found.title);
        }
      },
      () => {},
    );
  };

  return {
    schedule: (delays, fromInput = false) => {
      if (!cliKind || disposed) return;
      if (fromInput) {
        for (const timer of inputTimers) clearTimeout(timer);
        inputTimers = [];
      }
      for (const delayMs of delays) {
        const timer = setTimeout(attemptBind, delayMs);
        if (fromInput) inputTimers.push(timer);
        else initTimers.push(timer);
      }
    },
    setBaseCwd: (cwd) => {
      baseCwd = cwd;
    },
    dispose: () => {
      disposed = true;
      for (const timer of initTimers) clearTimeout(timer);
      for (const timer of inputTimers) clearTimeout(timer);
    },
  };
}
