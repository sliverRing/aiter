import { create } from 'zustand';

import { collectLeafPaneIds, useTerminalStore } from '@/features/terminal';
import { usePeekStore } from './store';
import type { GlassTabState } from './tabHelpers';
import { useWorkbenchPanesStore } from './workbenchPanesStore';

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

  let focusedWbTab: GlassTabState | null = null;
  let visibleWbTab: GlassTabState | null = null;

  if (activeTermTab) {
    const directPane = wbPanes[activeTermTab.focusedPaneId];
    if (directPane) {
      focusedWbTab =
        directPane.tabs.find((t) => t.id === directPane.activeTabId) ?? directPane.tabs[0] ?? null;
    }
    const leafIds = collectLeafPaneIds(activeTermTab.root);
    for (const id of leafIds) {
      const pane = wbPanes[id];
      if (pane) {
        visibleWbTab = pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0] ?? null;
        break;
      }
    }
  }

  const candidateWbTab = focusedWbTab ?? visibleWbTab;
  if (peekTab && candidateWbTab) {
    return lastSurface === 'workbench' && focusedWbTab ? focusedWbTab : peekTab;
  }
  return peekTab ?? candidateWbTab ?? null;
}
