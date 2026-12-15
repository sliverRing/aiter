import type {
  IdeDiagnosticItem,
  IdeSelectionRange,
  OmniGlassSnapshot,
  OmniGlassTabSummary,
  OmniPaneMirrorInput,
  OmniSplitNode,
  OmniTabMirror,
  OmniWindowMirrorSyncRequest,
  WorkspaceKind,
} from '@/core/contracts/generated';
import { getHumanPaneInputAtMs } from '@/core/workbench/humanActivity';
import type { GlassTabState, PeekPresentation, PeekSelection } from '@/features/peek';
import type { SidebarViewMode } from '@/features/sidebar';
import type { PaneModel, SplitNode, TerminalTab } from '@/features/terminal';

export interface OmniMirrorBuildInput {
  windowLabel: string;
  workspaceKind: WorkspaceKind;
  projectRoot: string | null;
  windowFocused: boolean;
  sidebarView: SidebarViewMode;
  sidebarCollapsed: boolean;
  activeTabId: string | null;
  tabs: ReadonlyArray<TerminalTab>;
  panes: Record<string, PaneModel>;
  peek: {
    isOpen: boolean;
    presentation: PeekPresentation;
    tabs: ReadonlyArray<GlassTabState>;
    activeTabId: string | null;
    activeSelection: PeekSelection | null;
  };
  workbenchPanes: Record<
    string,
    {
      tabs: ReadonlyArray<GlassTabState>;
      activeTabId: string | null;
      activeSelection: PeekSelection | null;
    }
  >;
  activeSurface: 'peek' | 'workbench';
  getDiagnostics?: (relPath: string) => Iterable<IdeDiagnosticItem>;
  getHumanInputAtMs?: (paneId: string) => number | null;
  syncedAtMs?: number;
}

export function convertSplitNode(node: SplitNode): OmniSplitNode {
  if (node.type === 'leaf') {
    return { type: 'leaf', paneId: node.paneId };
  }
  return {
    type: 'split',
    id: node.id,
    direction: node.direction,
    ratio: node.ratio,
    first: convertSplitNode(node.first),
    second: convertSplitNode(node.second),
  };
}

function collectSplitPaneIds(node: SplitNode, out: string[]): void {
  if (node.type === 'leaf') {
    out.push(node.paneId);
    return;
  }
  collectSplitPaneIds(node.first, out);
  collectSplitPaneIds(node.second, out);
}

function toIdeSelection(selection: PeekSelection | null): IdeSelectionRange | null {
  if (!selection) return null;
  return {
    startLine: selection.startLine,
    startCol: selection.startCol ?? 1,
    endLine: selection.endLine,
    endCol: selection.endCol ?? 1,
  };
}

function toTabSummary(tab: GlassTabState, activeId: string | null): OmniGlassTabSummary {
  return {
    id: tab.id,
    kind: tab.kind,
    title: tab.title,
    relPath: tab.relPath,
    viewMode: tab.viewMode,
    isDirty: tab.isDirty,
    isActive: tab.id === activeId,
  };
}

// Match the receiving limits in services/omni/mirror.rs before fingerprinting and IPC.
const MAX_DIAGNOSTICS = 200;
const MAX_SELECTED_TEXT_BYTES = 32 * 1024;
const encoder = new TextEncoder();

function selectedPrefix(text: string | undefined | null): string | null {
  if (text == null || text.length * 3 <= MAX_SELECTED_TEXT_BYTES) return text ?? null;
  // One extra code unit keeps a surrogate pair intact at the slice boundary.
  const { read } = encoder.encodeInto(
    text.slice(0, MAX_SELECTED_TEXT_BYTES + 1),
    new Uint8Array(MAX_SELECTED_TEXT_BYTES),
  );
  return text.slice(0, read);
}

function resolveGlassSnapshot(input: OmniMirrorBuildInput): OmniGlassSnapshot {
  const activeTab = input.tabs.find((t) => t.id === input.activeTabId) ?? null;
  const peekPrimary = input.peek.isOpen
    ? (input.peek.tabs.find((t) => t.id === input.peek.activeTabId) ?? input.peek.tabs[0] ?? null)
    : null;

  let wbPane: {
    tabs: ReadonlyArray<GlassTabState>;
    activeTabId: string | null;
    activeSelection: PeekSelection | null;
  } | null = null;

  if (activeTab) {
    const focusedWb = input.workbenchPanes[activeTab.focusedPaneId];
    if (focusedWb) {
      wbPane = focusedWb;
    } else {
      const ids: string[] = [];
      collectSplitPaneIds(activeTab.root, ids);
      for (const id of ids) {
        const candidate = input.workbenchPanes[id];
        if (candidate) {
          wbPane = candidate;
          break;
        }
      }
    }
  }

  const wbPrimary = wbPane
    ? (wbPane.tabs.find((t) => t.id === wbPane.activeTabId) ?? wbPane.tabs[0] ?? null)
    : null;

  const useWorkbench = Boolean(wbPrimary) && (input.activeSurface === 'workbench' || !peekPrimary);
  const chosenPrimary = useWorkbench ? wbPrimary : peekPrimary;
  const chosenTabs = useWorkbench ? (wbPane?.tabs ?? []) : input.peek.isOpen ? input.peek.tabs : [];
  const chosenActiveId = useWorkbench ? (wbPrimary?.id ?? null) : (peekPrimary?.id ?? null);
  const chosenSelection = useWorkbench
    ? (wbPane?.activeSelection ?? null)
    : input.peek.activeSelection;

  const activeFile =
    chosenPrimary && !chosenPrimary.kind.startsWith('db-') ? chosenPrimary.relPath : null;

  const diagnostics: IdeDiagnosticItem[] = [];
  if (input.getDiagnostics) {
    const seenFiles = new Set<string>();
    files: for (const tab of chosenTabs) {
      if (tab.kind.startsWith('db-') || seenFiles.has(tab.relPath)) continue;
      seenFiles.add(tab.relPath);
      for (const diag of input.getDiagnostics(tab.relPath)) {
        diagnostics.push(diag);
        if (diagnostics.length === MAX_DIAGNOSTICS) break files;
      }
    }
  }

  return {
    isOpen: input.peek.isOpen || Boolean(wbPrimary),
    presentation: useWorkbench ? 'workbench' : input.peek.presentation,
    activeTabId: chosenActiveId,
    activeFile,
    selection: toIdeSelection(chosenSelection),
    selectedText: selectedPrefix(chosenSelection?.text),
    tabs: chosenTabs.map((t) => toTabSummary(t, chosenActiveId)),
    diagnostics,
  };
}

export function buildOmniWindowMirrorPayload(
  input: OmniMirrorBuildInput,
): OmniWindowMirrorSyncRequest {
  const resolveHumanTs = input.getHumanInputAtMs ?? getHumanPaneInputAtMs;
  const tabs: OmniTabMirror[] = [];
  const panes: OmniPaneMirrorInput[] = [];

  for (const tab of input.tabs) {
    const paneIds: string[] = [];
    collectSplitPaneIds(tab.root, paneIds);
    tabs.push({
      id: tab.id,
      title: tab.title,
      root: convertSplitNode(tab.root),
      focusedPaneId: tab.focusedPaneId,
      zoomedPaneId: tab.zoomedPaneId,
      paneIds,
    });

    for (const paneId of paneIds) {
      const pane = input.panes[paneId];
      if (!pane) continue;
      panes.push({
        paneId: pane.id,
        tabId: tab.id,
        mode: pane.mode,
        ptyId: pane.ptyId,
        title: pane.title,
        presetId: pane.launchSpec?.presetId ?? pane.presetId ?? null,
        aiSessionId: pane.aiSessionId ?? null,
        status: pane.status,
        liveCwd: pane.liveCwd ?? pane.initialCwd ?? null,
        worktreeRoot: pane.worktreeRoot ?? null,
        worktreeBranch: pane.worktreeBranch ?? null,
        sshHostId: pane.launchSpec?.sshHostId ?? null,
        sshEnvTag: pane.launchSpec?.sshEnvTag ?? null,
        dockerContainerId: pane.launchSpec?.dockerContainerId ?? null,
        activePorts: pane.activePorts,
        exitCode: pane.exitInfo?.exitCode ?? null,
        unreadAttention: pane.unreadAttention,
        attentionKind: pane.attentionKind,
        humanLastInputAtMs: resolveHumanTs(pane.id),
        humanLocked: false,
      });
    }
  }

  return {
    windowLabel: input.windowLabel,
    workspaceKind: input.workspaceKind,
    projectRoot: input.projectRoot,
    windowFocused: input.windowFocused,
    sidebarView: input.sidebarView,
    sidebarCollapsed: input.sidebarCollapsed,
    activeTabId: input.activeTabId,
    tabs,
    panes,
    glass: resolveGlassSnapshot(input),
    syncedAtMs: input.syncedAtMs ?? Date.now(),
  };
}
