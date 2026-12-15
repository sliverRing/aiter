import type { SessionCliKind } from '@/core/contracts/generated';
import { historyAiSessionBindLatest } from '@/core/ipc';
import {
  isSessionResetSlashCommand,
  summarizePromptForBinding,
  summarizePromptForTitle,
} from './promptTitleTracker';
import { useTerminalStore } from './store';
import { resolveSessionCliKind } from './storeHelpers';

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

const byPty = new Map<string, SessionBinder>();

/** Forward only confirmed submissions, never keyboard activity or buffered drafts. */
export function recordAgentSubmission(paneId: string, ptyId: string, text: string): void {
  const binder = byPty.get(ptyId);
  const store = useTerminalStore.getState();
  const pane = store.panes[paneId];
  if (!binder || !pane || pane.ptyId !== ptyId || pane.status === 'exited') return;
  if (isSessionResetSlashCommand(text)) {
    binder.notifySessionResetCommand();
    if (!/^\s*\/resume(?:\s|$)/i.test(text)) store.setPaneAiSessionId(paneId, null);
  } else {
    const hint = summarizePromptForBinding(text);
    if (!hint) return;
    binder.setPromptHint(hint);
    const title = summarizePromptForTitle(hint);
    if (title) store.setPanePromptTitle(paneId, title);
  }
  binder.schedule([600, 1_800, 4_500, 10_000], true);
}

export function createSessionBinder(
  paneId: string,
  cliKind: SessionCliKind | null,
  initialCwd: string,
): SessionBinder {
  let disposed = false;
  let generation = 0;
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
      if (
        p.id !== paneId &&
        p.aiSessionId?.trim() &&
        resolveSessionCliKind(p.presetId, p.launchSpec?.command) === cliKind
      ) {
        seen.add(p.aiSessionId.trim());
      }
    }
    return Array.from(seen);
  };

  const attemptBind = () => {
    if (disposed || !cliKind || !ptyId) return;
    const stateBefore = useTerminalStore.getState();
    const paneBefore = stateBefore.panes[paneId];
    if (!paneBefore || paneBefore.ptyId !== ptyId) return;
    const epoch = generation;
    const exactId =
      expectedSessionId ??
      (resetRequested || cliKind === 'antigravity' ? null : paneBefore.aiSessionId);

    const bindCwd = paneBefore.liveCwd || baseCwd;
    const hint = promptHint ?? (resetRequested ? null : paneBefore.pendingPromptHint) ?? null;
    const excludeSessionIds = collectExcludedIds();
    void historyAiSessionBindLatest({
      cliType: cliKind,
      cwd: bindCwd,
      ptyId,
      spawnedAfterMs: spawnedAtMs,
      excludeSessionIds,
      expectedSessionId: exactId,
      promptHint: hint,
    }).then(
      (found) => {
        if (
          disposed ||
          epoch !== generation ||
          !found ||
          found.cliType !== cliKind ||
          !found.sessionId.trim() ||
          (exactId && found.sessionId !== exactId)
        )
          return;
        const store = useTerminalStore.getState();
        const currentPane = store.panes[paneId];
        if (
          !currentPane ||
          currentPane.ptyId !== ptyId ||
          currentPane.mode !== 'terminal' ||
          currentPane.status === 'exited'
        )
          return;

        if (collectExcludedIds().includes(found.sessionId)) return;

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

  const binder: SessionBinder = {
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
      if (!cliKind || disposed) return;
      generation++;
      if (ptyId && byPty.get(ptyId) === binder) byPty.delete(ptyId);
      for (const timer of [...initTimers, ...inputTimers]) clearTimeout(timer);
      initTimers.length = 0;
      inputTimers = [];
      resetRequested = false;
      promptHint = null;
      const pane = useTerminalStore.getState().panes[paneId];
      ptyId = ctx.ptyId;
      byPty.set(ptyId, binder);
      baseCwd = ctx.cwd;
      spawnedAtMs = ctx.spawnedAtMs;
      expectedSessionId = ctx.assignedSessionId ?? null;
      if (pane?.launchSpec?.initialPromptHint) {
        recordAgentSubmission(paneId, ptyId, pane.launchSpec.initialPromptHint);
      } else if (pane?.launchSpec?.autoResumed || pane?.aiSessionId)
        binder.schedule([1_500, 5_000]);
    },
    setPromptHint: (hint) => {
      if (hint.trim() && hint.trim() !== promptHint) {
        generation++;
        promptHint = hint.trim();
      }
    },
    notifySessionResetCommand: () => {
      generation++;
      resetRequested = true;
      expectedSessionId = null;
      promptHint = null;
      spawnedAtMs = Date.now();
    },
    dispose: () => {
      disposed = true;
      if (ptyId && byPty.get(ptyId) === binder) byPty.delete(ptyId);
      for (const timer of initTimers) clearTimeout(timer);
      for (const timer of inputTimers) clearTimeout(timer);
    },
  };
  return binder;
}
