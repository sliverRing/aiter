import { useEffect, useRef } from 'react';

import type { IdeDiagnosticItem } from '@/core/contracts/generated';
import { omniMirrorSync } from '@/core/ipc';
import { subscribeHumanActivity } from '@/core/workbench/humanActivity';
import { useOmniStore } from '@/features/omni-ui';
import {
  lspClient,
  useActiveWorkbenchSurface,
  usePeekStore,
  useWorkbenchPanesStore,
} from '@/features/peek';
import { useTreeStore } from '@/features/sidebar';
import { useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { buildOmniWindowMirrorPayload } from './buildMirrorPayload';

const MIRROR_THROTTLE_MS = 150;

function mapDiagSeverity(sev: number | undefined): string {
  if (sev === 1) return 'error';
  if (sev === 2) return 'warning';
  if (sev === 3) return 'information';
  return 'hint';
}

function buildTopologyKey(): string {
  const { tabs, panes } = useTerminalStore.getState();
  const tabKey = tabs.map((t) => t.id).join(',');
  const paneKey = Object.keys(panes)
    .sort()
    .map((id) => `${id}:${panes[id]?.ptyId ?? ''}:${panes[id]?.aiSessionId ?? ''}`)
    .join(',');
  return `${tabKey}|${paneKey}`;
}

export function useOmniMirrorSync(): void {
  const activeSurface = useActiveWorkbenchSurface();
  const surfaceRef = useRef(activeSurface);
  surfaceRef.current = activeSurface;
  const workspaceKey = useWorkspaceStore((s) => `${s.workspaceKind}:${s.projectRoot ?? ''}`);

  useEffect(() => {
    void workspaceKey;
    useOmniStore.getState().resetOmniUi();
  }, [workspaceKey]);

  const timerRef = useRef<number | null>(null);
  const lastFingerprintRef = useRef<string>('');
  const lastTopologyKeyRef = useRef<string>('');
  const lastSyncedAtMsRef = useRef<number>(0);
  const scheduleRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (typeof window === 'undefined') return;

    let retryTimer: number | null = null;
    let inFlight = false;
    let pendingFlush = false;
    let disposed = false;

    const flush = () => {
      if (disposed) return;
      timerRef.current = null;
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (inFlight) {
        pendingFlush = true;
        return;
      }
      lastTopologyKeyRef.current = buildTopologyKey();
      const ws = useWorkspaceStore.getState();
      if (!ws.windowLabel) return;
      const term = useTerminalStore.getState();
      const tree = useTreeStore.getState();
      const peek = usePeekStore.getState();
      const wb = useWorkbenchPanesStore.getState();

      const projectRoot = ws.projectRoot;
      const getDiagnostics =
        projectRoot && ws.workspaceKind === 'local-project'
          ? (relPath: string): IdeDiagnosticItem[] =>
              lspClient.getCachedDiagnostics(projectRoot, relPath).flatMap((raw) =>
                raw.message
                  ? [
                      {
                        relPath,
                        line: (raw.range?.start.line ?? 0) + 1,
                        severity: mapDiagSeverity(raw.severity),
                        message: raw.message,
                      },
                    ]
                  : [],
              )
          : undefined;

      const basePayload = buildOmniWindowMirrorPayload({
        windowLabel: ws.windowLabel,
        workspaceKind: ws.workspaceKind,
        projectRoot: ws.projectRoot,
        windowFocused: typeof document !== 'undefined' ? document.hasFocus() : true,
        sidebarView: tree.activeView,
        sidebarCollapsed: ws.sidebarCollapsed,
        activeTabId: term.activeTabId,
        tabs: term.tabs,
        panes: term.panes,
        peek: {
          isOpen: peek.isOpen,
          presentation: peek.presentation,
          tabs: peek.tabs,
          activeTabId: peek.activeTabId,
          activeSelection: peek.activeSelection,
        },
        workbenchPanes: wb.panes,
        activeSurface: surfaceRef.current,
        ...(getDiagnostics ? { getDiagnostics } : {}),
        syncedAtMs: 0,
      });

      const fingerprint = JSON.stringify(basePayload);
      if (fingerprint === lastFingerprintRef.current) return;
      lastFingerprintRef.current = fingerprint;

      const syncedAtMs = Math.max(Date.now(), lastSyncedAtMsRef.current + 1);
      lastSyncedAtMsRef.current = syncedAtMs;
      inFlight = true;

      void omniMirrorSync({
        ...basePayload,
        syncedAtMs,
      })
        .catch(() => {
          if (lastFingerprintRef.current === fingerprint) {
            lastFingerprintRef.current = '';
          }
          if (!disposed && retryTimer === null) {
            retryTimer = window.setTimeout(() => {
              retryTimer = null;
              schedule();
            }, 1_000);
          }
        })
        .finally(() => {
          inFlight = false;
          if (!disposed && pendingFlush) {
            pendingFlush = false;
            flush();
          }
        });
    };

    const schedule = () => {
      if (timerRef.current !== null) return;
      timerRef.current = window.setTimeout(flush, MIRROR_THROTTLE_MS);
    };
    scheduleRef.current = schedule;

    const onTerminalChange = () => {
      const nextTopology = buildTopologyKey();
      if (nextTopology !== lastTopologyKeyRef.current) {
        lastTopologyKeyRef.current = nextTopology;
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        flush();
        return;
      }
      schedule();
    };

    const unsubs = [
      useWorkspaceStore.subscribe(schedule),
      useTerminalStore.subscribe(onTerminalChange),
      useTreeStore.subscribe(schedule),
      usePeekStore.subscribe(schedule),
      useWorkbenchPanesStore.subscribe(schedule),
      subscribeHumanActivity(() => schedule()),
      lspClient.subscribeAnyDiagnostics(() => schedule()),
    ];

    window.addEventListener('focus', schedule);
    window.addEventListener('blur', schedule);
    schedule();

    return () => {
      disposed = true;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      window.removeEventListener('focus', schedule);
      window.removeEventListener('blur', schedule);
      for (const unsub of unsubs) unsub();
    };
  }, []);

  // Trigger sync when active workbench surface toggles between peek and split workbench.
  // biome-ignore lint/correctness/useExhaustiveDependencies: activeSurface changes should coalesce a mirror sync
  useEffect(() => {
    scheduleRef.current();
  }, [activeSurface]);
}
