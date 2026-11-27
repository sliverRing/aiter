import { useEffect, useState } from 'react';

import type { IdeDiagnosticItem } from '@/core/contracts/generated';
import { ideBridgeSyncContext } from '@/core/ipc';
import { collectLeafPaneIds, useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { lspClient } from './lspClient';
import { type PeekSelection, usePeekStore } from './store';
import type { GlassTabState } from './tabHelpers';
import { useActiveWorkbenchSurface } from './useActiveWorkbenchTab';
import { useWorkbenchPanesStore } from './workbenchPanesStore';

function mapSeverity(sev: number | undefined): string {
  if (sev === 1) return 'error';
  if (sev === 2) return 'warning';
  if (sev === 3) return 'information';
  return 'hint';
}

export function useIdeBridgeContextSync(): void {
  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot);
  const windowLabel = useWorkspaceStore((s) => s.windowLabel);

  const peekOpen = usePeekStore((s) => s.isOpen);
  const peekTabs = usePeekStore((s) => s.tabs);
  const peekActiveId = usePeekStore((s) => s.activeTabId);
  const peekSelection = usePeekStore((s) => s.activeSelection);

  const wbPanes = useWorkbenchPanesStore((s) => s.panes);
  const activeTermTab = useTerminalStore((s) => s.tabs.find((t) => t.id === s.activeTabId) ?? null);
  const activeSurface = useActiveWorkbenchSurface();
  const [diagTick, setDiagTick] = useState(0);

  let activeTab: GlassTabState | null = null;
  let activeSelection: PeekSelection | null = null;

  const peekPrimary = peekOpen
    ? (peekTabs.find((t) => t.id === peekActiveId) ?? peekTabs[0] ?? null)
    : null;

  let wbPrimary: GlassTabState | null = null;
  let wbSelection: PeekSelection | null = null;
  if (activeTermTab) {
    const focusedWb = wbPanes[activeTermTab.focusedPaneId];
    if (focusedWb) {
      wbPrimary =
        focusedWb.tabs.find((t) => t.id === focusedWb.activeTabId) ?? focusedWb.tabs[0] ?? null;
      wbSelection = focusedWb.activeSelection;
    } else {
      for (const leafId of collectLeafPaneIds(activeTermTab.root)) {
        const candidate = wbPanes[leafId];
        if (candidate) {
          wbPrimary =
            candidate.tabs.find((t) => t.id === candidate.activeTabId) ?? candidate.tabs[0] ?? null;
          wbSelection = candidate.activeSelection;
          break;
        }
      }
    }
  }

  if (peekPrimary && wbPrimary) {
    if (activeSurface === 'workbench' && activeTermTab && wbPanes[activeTermTab.focusedPaneId]) {
      activeTab = wbPrimary;
      activeSelection = wbSelection;
    } else {
      activeTab = peekPrimary;
      activeSelection = peekSelection;
    }
  } else if (peekPrimary) {
    activeTab = peekPrimary;
    activeSelection = peekSelection;
  } else if (wbPrimary) {
    activeTab = wbPrimary;
    activeSelection = wbSelection;
  }

  const activeFile = activeTab && !activeTab.kind.startsWith('db-') ? activeTab.relPath : null;

  useEffect(() => {
    if (!projectRoot || workspaceKind !== 'local-project' || !activeFile) return;
    return lspClient.subscribeDiagnostics(projectRoot, activeFile, () => {
      setDiagTick((n) => n + 1);
    });
  }, [projectRoot, workspaceKind, activeFile]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: diagTick intentionally triggers diagnostic re-sync
  useEffect(() => {
    if (!projectRoot || workspaceKind !== 'local-project') return;
    const timer = window.setTimeout(() => {
      const seenTabs = new Set<string>();
      const openTabs: string[] = [];
      const pushTab = (t: GlassTabState) => {
        if (t.kind.startsWith('db-') || seenTabs.has(t.relPath)) return;
        seenTabs.add(t.relPath);
        openTabs.push(t.relPath);
      };
      if (peekOpen) {
        for (const t of peekTabs) pushTab(t);
      }
      if (activeTermTab) {
        for (const leafId of collectLeafPaneIds(activeTermTab.root)) {
          const pane = wbPanes[leafId];
          if (pane) {
            for (const t of pane.tabs) pushTab(t);
          }
        }
      }

      const diagnostics: IdeDiagnosticItem[] = [];
      for (const relPath of openTabs) {
        for (const raw of lspClient.getCachedDiagnostics(projectRoot, relPath)) {
          if (!raw.message) continue;
          diagnostics.push({
            relPath,
            line: (raw.range?.start.line ?? 0) + 1,
            severity: mapSeverity(raw.severity),
            message: raw.message,
          });
          if (diagnostics.length >= 100) break;
        }
        if (diagnostics.length >= 100) break;
      }

      void ideBridgeSyncContext({
        windowLabel,
        projectRoot,
        activeFile,
        selection:
          activeFile && activeSelection
            ? {
                startLine: activeSelection.startLine,
                startCol: activeSelection.startCol ?? 0,
                endLine: activeSelection.endLine,
                endCol: activeSelection.endCol ?? 0,
              }
            : null,
        selectedText: activeFile ? (activeSelection?.text ?? null) : null,
        openTabs,
        diagnostics,
        muted: false,
      }).catch(() => {});
    }, 150);
    return () => window.clearTimeout(timer);
  }, [
    projectRoot,
    workspaceKind,
    windowLabel,
    peekOpen,
    peekTabs,
    activeTermTab,
    wbPanes,
    activeFile,
    activeSelection,
    diagTick,
  ]);
}
