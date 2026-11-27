import type { SessionCliKind } from '@/core/contracts/generated';
import { historyAiSessionBindLatest } from '@/core/ipc';
import { useTerminalStore } from './store';

export interface SessionBinder {
  schedule: (delays: readonly number[], fromInput?: boolean) => void;
  setSpawnContext: (ctx: {
    ptyId: string;
    cwd: string;
    spawnedAtMs: number;
    assignedSessionId?: string | null | undefined;
  }) => void;
  setPromptHint: (hint: string) => void;
  notifySessionResetCommand: () => void;
  dispose: () => void;
}

/**
 * Deterministically binds a running AI CLI pane to its exact local session
 * using per-PTY log/UUID hooks (`--log-file` for Antigravity, `--session-id`
 * for Claude) and strict spawn-time + sibling-exclusion + prompt matching for
 * Codex, OpenCode, and Aider so multi-split panes never cross-steal titles or IDs.
 */
export function createSessionBinder(
  paneId: string,
  cliKind: SessionCliKind | null,
  initialCwd: string,
): SessionBinder {
  let disposed = false;
  let baseCwd = initialCwd;
  let ptyId: string | null = null;
  let spawnedAtMs = Date.now();
  let expectedSessionId: string | null = null;
  let promptHint: string | null = null;
  let resetRequested = false;
  const initTimers: Array<ReturnType<typeof setTimeout>> = [];
  let inputTimers: Array<ReturnType<typeof setTimeout>> = [];

  const collectExcludedIds = (): string[] => {
    const panes = useTerminalStore.getState().panes;
    const seen = new Set<string>();
    for (const p of Object.values(panes)) {
      if (p.id !== paneId && p.aiSessionId?.trim()) {
        seen.add(p.aiSessionId.trim());
      }
    }
    return Array.from(seen);
  };

  const attemptBind = () => {
    if (disposed || !cliKind) return;
    const stateBefore = useTerminalStore.getState();
    const paneBefore = stateBefore.panes[paneId];
    if (!paneBefore) return;

    const bindCwd = paneBefore.liveCwd || baseCwd;
    const hint = promptHint ?? paneBefore.pendingPromptHint ?? null;
    const excludeSessionIds = collectExcludedIds();

    void historyAiSessionBindLatest({
      cliType: cliKind,
      cwd: bindCwd,
      ptyId,
      spawnedAfterMs: spawnedAtMs,
      excludeSessionIds,
      expectedSessionId,
      promptHint: hint,
    }).then(
      (found) => {
        if (disposed || !found) return;
        const store = useTerminalStore.getState();
        const currentPane = store.panes[paneId];
        if (!currentPane) return;

        const claimedElsewhere = Object.values(store.panes).some(
          (p) => p.id !== paneId && p.aiSessionId === found.sessionId,
        );
        if (claimedElsewhere) return;

        const allowSwitch = cliKind === 'antigravity' || resetRequested;
        if (!currentPane.aiSessionId) {
          resetRequested = false;
          store.setPaneAiSessionId(paneId, found.sessionId, found.title);
        } else if (currentPane.aiSessionId === found.sessionId) {
          if (
            !currentPane.promptTitled &&
            found.title.trim() &&
            found.title.trim() !== currentPane.title
          ) {
            store.setPaneAiSessionId(paneId, found.sessionId, found.title);
          }
        } else if (allowSwitch) {
          resetRequested = false;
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
    setSpawnContext: (ctx) => {
      ptyId = ctx.ptyId;
      baseCwd = ctx.cwd;
      spawnedAtMs = ctx.spawnedAtMs;
      expectedSessionId = ctx.assignedSessionId ?? null;
    },
    setPromptHint: (hint) => {
      if (hint.trim()) {
        promptHint = hint.trim();
      }
    },
    notifySessionResetCommand: () => {
      resetRequested = true;
      expectedSessionId = null;
      promptHint = null;
      spawnedAtMs = Date.now();
    },
    dispose: () => {
      disposed = true;
      for (const timer of initTimers) clearTimeout(timer);
      for (const timer of inputTimers) clearTimeout(timer);
    },
  };
}
