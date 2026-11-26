import type { LayoutDirection } from '@/core/contracts/generated';
import { translate } from '@/core/i18n';
import { showToast } from '@/core/toast';
import { useSkinStore } from '@/skins';
import {
  MAX_PANES_PER_TAB,
  type SplitViewportSize,
  canSplitPaneInTree,
  collectLeafPaneIds,
  containsPane,
  splitLeaf,
} from './splitTree';
import { type PaneModel, type TerminalTab, nextUid } from './storeHelpers';

export function makeEmptyPane(
  title = translate()('terminal.newPaneTitle'),
  initialCwd: string | null = null,
): PaneModel {
  return {
    id: nextUid('pane'),
    mode: 'launcher',
    ptyId: null,
    title,
    customTitle: false,
    presetId: null,
    resumePresetId: null,
    resumeFallbackReason: null,
    launchSpec: null,
    status: 'idle',
    initialCwd,
    liveCwd: initialCwd,
    worktreeRoot: null,
    worktreeBranch: null,
    aiSessionId: null,
    ghostTailLines: [],
    activePorts: [],
    exitInfo: null,
    ptySpawnedAtMs: null,
    unreadAttention: false,
    lastNotice: null,
    progress: null,
    attentionKind: null,
    attentionSinceMs: null,
    oscTitle: null,
    latestCheckpointId: null,
    clearNonce: 0,
    searchOpen: false,
    searchFocusNonce: 0,
  };
}

export function resolveInheritedCwd(
  panes: Record<string, PaneModel>,
  sourcePaneId: string | undefined,
): string | null {
  if (!useSkinStore.getState().inheritPaneCwd || !sourcePaneId) return null;
  return panes[sourcePaneId]?.liveCwd ?? null;
}

export function computeFocusPaneUpdate(
  tabs: TerminalTab[],
  panes: Record<string, PaneModel>,
  paneId: string,
): { tabs: TerminalTab[]; panes: Record<string, PaneModel> } | null {
  const p = panes[paneId];
  const needsPaneReset = Boolean(p && (p.unreadAttention || p.status === 'attention'));
  const needsTabUpdate = tabs.some(
    (tab) =>
      collectLeafPaneIds(tab.root).includes(paneId) &&
      (tab.focusedPaneId !== paneId || (tab.zoomedPaneId !== null && tab.zoomedPaneId !== paneId)),
  );
  if (!needsPaneReset && !needsTabUpdate) {
    return null;
  }
  const nextPanes =
    p && needsPaneReset
      ? {
          ...panes,
          [paneId]: {
            ...p,
            unreadAttention: false,
            status:
              p.status === 'attention' ? (p.launchSpec?.command ? 'waiting' : 'idle') : p.status,
          },
        }
      : panes;
  const nextTabs = needsTabUpdate
    ? tabs.map((tab) => {
        if (!collectLeafPaneIds(tab.root).includes(paneId)) return tab;
        return {
          ...tab,
          focusedPaneId: paneId,
          zoomedPaneId: tab.zoomedPaneId && tab.zoomedPaneId !== paneId ? null : tab.zoomedPaneId,
        };
      })
    : tabs;
  return { tabs: nextTabs, panes: nextPanes };
}

export function computeSplitPaneUpdate(
  tabs: TerminalTab[],
  panes: Record<string, PaneModel>,
  viewportSize: SplitViewportSize | null,
  paneId: string,
  direction: LayoutDirection,
): { panes: Record<string, PaneModel>; tabs: TerminalTab[] } | null {
  const targetTab = tabs.find((tab) => containsPane(tab.root, paneId));
  if (!targetTab) return null;
  const check = canSplitPaneInTree(targetTab.root, paneId, direction, viewportSize);
  if (!check.allowed) {
    showToast(
      check.reason === 'max-panes'
        ? translate()('toast.splitMaxPanes', { max: MAX_PANES_PER_TAB })
        : translate()('toast.splitNoSpace'),
      'info',
    );
    return null;
  }
  const inheritedCwd = resolveInheritedCwd(panes, paneId);
  const newPane = makeEmptyPane(undefined, inheritedCwd);
  return {
    panes: { ...panes, [newPane.id]: newPane },
    tabs: tabs.map((tab) => {
      if (tab.id !== targetTab.id) return tab;
      return {
        ...tab,
        root: splitLeaf(tab.root, paneId, newPane.id, direction, nextUid('split')),
        focusedPaneId: newPane.id,
        zoomedPaneId: null,
      };
    }),
  };
}

export function computeInsertWorkbenchUpdate(
  tabs: TerminalTab[],
  panes: Record<string, PaneModel>,
  viewportSize: SplitViewportSize | null,
  targetPaneId: string,
  side: 'left' | 'right' | 'top' | 'bottom',
  initialTitle?: string,
): { newPaneId: string; panes: Record<string, PaneModel>; tabs: TerminalTab[] } | null {
  const targetTab = tabs.find((tab) => containsPane(tab.root, targetPaneId));
  if (!targetTab) return null;
  const direction: LayoutDirection =
    side === 'left' || side === 'right' ? 'horizontal' : 'vertical';
  const placement = side === 'left' || side === 'top' ? 'before' : 'after';
  const check = canSplitPaneInTree(targetTab.root, targetPaneId, direction, viewportSize);
  if (!check.allowed) {
    return null;
  }
  const newPane: PaneModel = {
    ...makeEmptyPane(initialTitle || translate()('workbench.paneTitle'), null),
    mode: 'workbench',
    status: 'idle',
  };
  return {
    newPaneId: newPane.id,
    panes: { ...panes, [newPane.id]: newPane },
    tabs: tabs.map((tab) => {
      if (tab.id !== targetTab.id) return tab;
      return {
        ...tab,
        root: splitLeaf(tab.root, targetPaneId, newPane.id, direction, nextUid('split'), placement),
        focusedPaneId: newPane.id,
        zoomedPaneId: null,
      };
    }),
  };
}
