import { collectLeafPaneIds, useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { usePeekStore } from './store';
import { useActiveWorkbenchSurface } from './useActiveWorkbenchTab';
import { useWorkbenchPanesStore } from './workbenchPanesStore';

/**
 * Picks a single visible owner for `GlassReviewBar` in the current window so
 * Peek overlay, split workbench panes, and the closed-Peek workspace fallback
 * never mount duplicate review cards simultaneously.
 */
export function useReviewBarOwner(standaloneCanvas = false): string {
  const peekVisible = usePeekStore((s) => {
    const active = s.tabs.find((t) => t.id === s.activeTabId) ?? s.tabs[0] ?? null;
    return s.isOpen && Boolean(active?.relPath);
  });
  const activeSurface = useActiveWorkbenchSurface();
  const wbPanes = useWorkbenchPanesStore((s) => s.panes);
  const layoutVisible = useWorkspaceStore(
    (s) =>
      (s.workspaceKind !== 'database-workbench' || s.dbTerminalOpen) &&
      (s.workspaceKind !== 'welcome' || s.projectRoot !== null),
  );
  const visibleWbTargetId = useTerminalStore((s) => {
    if (!layoutVisible) return null;
    const activeTab = s.tabs.find((t) => t.id === s.activeTabId);
    if (!activeTab) return null;
    const candidates = activeTab.zoomedPaneId
      ? [activeTab.zoomedPaneId]
      : collectLeafPaneIds(activeTab.root);
    const wbIds = candidates.filter(
      (id) => s.panes[id]?.mode === 'workbench' && Boolean(wbPanes[id]?.tabs.length),
    );
    if (wbIds.length === 0) return null;
    return wbIds.includes(activeTab.focusedPaneId) ? activeTab.focusedPaneId : (wbIds[0] ?? null);
  });

  if (standaloneCanvas) return 'peek';
  if (peekVisible && (!visibleWbTargetId || activeSurface === 'peek')) return 'peek';
  if (visibleWbTargetId) return visibleWbTargetId;
  return 'peek-fallback';
}
