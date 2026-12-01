import { create } from 'zustand';

import { useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { usePeekStore } from './store';
import type { GlassTabState } from './tabHelpers';
import { panesByFocus, useWorkbenchPanesStore } from './workbenchPanesStore';

export type WorkbenchSurfaceKind = 'peek' | 'workbench';

interface ActiveSurfaceState {
  surface: WorkbenchSurfaceKind;
  setSurface: (surface: WorkbenchSurfaceKind) => void;
}

const useActiveSurfaceStore = create<ActiveSurfaceState>((set) => ({
  surface: 'peek',
  setSurface: (surface) => set((prev) => (prev.surface === surface ? prev : { surface })),
}));

export function setActiveWorkbenchSurface(surface: WorkbenchSurfaceKind): void {
  useActiveSurfaceStore.getState().setSurface(surface);
}

export function useActiveWorkbenchSurface(): WorkbenchSurfaceKind {
  return useActiveSurfaceStore((s) => s.surface);
}

/**
 * Resolves the currently active file or database tab across both the floating/docked
 * `GlassPeekPanel` and any split `EmbeddedWorkbenchPane` in the active workspace tab.
 */
export function useActiveWorkbenchTab(): GlassTabState | null {
  const peekTab = usePeekStore((s) =>
    s.isOpen ? (s.tabs.find((t) => t.id === s.activeTabId) ?? s.tabs[0] ?? null) : null,
  );
  const activeTermTab = useTerminalStore((s) => s.tabs.find((t) => t.id === s.activeTabId) ?? null);
  const wbPanes = useWorkbenchPanesStore((s) => s.panes);
  const lastSurface = useActiveSurfaceStore((s) => s.surface);

  const layoutVisible = useWorkspaceStore(
    (s) =>
      (s.workspaceKind !== 'database-workbench' || s.dbTerminalOpen) &&
      (s.workspaceKind !== 'welcome' || s.projectRoot !== null),
  );
  const pane =
    layoutVisible && activeTermTab
      ? panesByFocus(activeTermTab, wbPanes).find(
          (candidate) =>
            !activeTermTab.zoomedPaneId || candidate.paneId === activeTermTab.zoomedPaneId,
        )
      : undefined;
  const embeddedTab = pane?.tabs.find((tab) => tab.id === pane.activeTabId) ?? null;
  if (lastSurface === 'workbench' && pane) return embeddedTab;
  return peekTab ?? embeddedTab;
}
