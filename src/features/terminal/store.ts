import { create } from 'zustand';

import type {
  CliPreset,
  DetectResult,
  DockerContainerInfo,
  EnvSummary,
  LayoutCommandEvent,
  LayoutDirection,
  ProjectConfig,
  ProjectLastLayout,
  PtyExitEvent,
  PtyOscCwdEvent,
  PtyStatusEvent,
  SavedTabLayout,
  SessionCliKind,
  SshHostConfig,
} from '@/core/contracts/generated';
import { translate, useI18nStore } from '@/core/i18n';
import { gitCheckpointCreate, ptyKill, ptyWrite, ptyWriteBatch, windowNotify } from '@/core/ipc';
import { clearClosedHistory, pushClosedHistory } from '@/core/shortcuts/closedItemsHistory';
import { showToast } from '@/core/toast';
import {
  formatCodeSnippet,
  formatFailedCommandDiagnostic,
  formatFileRef,
  formatLineRef,
  wrapBracketedPaste,
} from '@/core/utils';
import { useWorkspaceStore } from '@/features/workspace';
import { useDraftStore } from './draftStore';
import {
  type SplitViewportSize,
  canSplitPaneInTree,
  collectLeafPaneIds,
  containsPane,
  hydrateLayout,
  removeLeaf,
  splitLeaf,
  updateSplitRatio,
} from './splitTree';
import {
  type ClosedItem,
  MAX_CLOSED_STACK,
  type PaneLaunchSpec,
  type PaneModel,
  type ResumeFallbackReason,
  type TerminalTab,
  canClosePaneInWorkspace,
  canCloseTabInWorkspace,
  captureLayoutSyncWithGhostTails,
  createDockerLaunchSpec,
  createLaunchSpec,
  createSshLaunchSpec,
  isPaneBusy,
  isRemoteSshPane,
  listAttentionPanes,
  nextDefaultViewTitle,
  nextUid,
  tryBuildAutoResumeLaunchSpec,
} from './storeHelpers';
import {
  computeFocusPaneUpdate,
  computeInsertWorkbenchUpdate,
  computeSplitPaneUpdate,
  makeEmptyPane,
  resolveInheritedCwd,
} from './storeLayoutActions';
import { getWorkbenchBridge } from './workbenchBridge';
import { focusPaneDomSync, readPaneTailSync } from './xtermHelpers';

const encoder = new TextEncoder();
const LAST_NOTIFY_MS = new Map<string, number>();
const NOTIFY_COOLDOWN_MS = 5000;
const LAST_CHECKPOINT_MS = new Map<string, number>();
const CHECKPOINT_COOLDOWN_MS = 10_000;

function maybeScheduleAutoCheckpoint(
  projectRoot: string | null,
  pane: PaneModel,
  setPaneCheckpoint: (paneId: string, checkpointId: string | null) => void,
  force = false,
): void {
  const effectiveRoot = pane.worktreeRoot ?? projectRoot;
  if (!effectiveRoot || pane.mode !== 'terminal' || isRemoteSshPane(pane)) return;
  if (!pane.presetId || pane.presetId === 'shell') return;
  const now = Date.now();
  const prev = LAST_CHECKPOINT_MS.get(pane.id) ?? 0;
  if (!force && now - prev < CHECKPOINT_COOLDOWN_MS) return;
  LAST_CHECKPOINT_MS.set(pane.id, now);
  void gitCheckpointCreate(effectiveRoot, pane.id).then(
    (res) => {
      if (res.checkpoint?.id) {
        setPaneCheckpoint(pane.id, res.checkpoint.id);
      }
    },
    () => {},
  );
}

export interface PendingExactSessionLaunch {
  cliType: SessionCliKind;
  sessionId: string;
  cwd: string;
  title: string;
  fork: boolean;
}

interface TerminalState {
  tabs: TerminalTab[];
  activeTabId: string | null;
  panes: Record<string, PaneModel>;
  closedStack: ClosedItem[];
  workspaceProjectRoot: string | null;
  envSummary: EnvSummary | null;
  viewportSize: SplitViewportSize | null;
  pendingExactLaunch: PendingExactSessionLaunch | null;
  cachedPresets: CliPreset[];
  cachedDetectMap: Record<string, DetectResult>;
  editingPaneId: string | null;
  setEditingPaneId: (paneId: string | null) => void;
  setEnvSummary: (summary: EnvSummary) => void;
  setViewportSize: (size: SplitViewportSize) => void;
  setPendingExactLaunch: (req: PendingExactSessionLaunch | null) => void;
  fallbackPaneToResumeSkeleton: (
    paneId: string,
    reason: Exclude<ResumeFallbackReason, 'pending-tab'>,
  ) => void;
  resetWorkspace: () => void;
  initForProject: (
    config: ProjectConfig,
    presets: CliPreset[],
    detectMap?: Record<string, DetectResult>,
  ) => void;
  initForScratch: (presets: CliPreset[], initialCwd: string) => void;
  initForRemoteSftp: (host: SshHostConfig, remoteRoot: string) => void;
  launchSshInPane: (paneId: string, host: SshHostConfig, remoteDirOverride?: string | null) => void;
  openSshSession: (
    host: SshHostConfig,
    mode: 'tab' | 'split-right' | 'active',
    remoteDirOverride?: string | null,
  ) => boolean;
  openDockerSession: (container: DockerContainerInfo, mode: 'tab' | 'active') => void;
  applyLayoutSnapshot: (layout: ProjectLastLayout) => void;
  reopenLastClosed: () => boolean;
  createTab: (preset?: CliPreset | null, detectResult?: DetectResult) => void;
  selectTab: (tabId: string) => void;
  selectTabByIndex: (oneBased: number) => void;
  cycleTab: (delta: -1 | 1) => void;
  renameTab: (tabId: string, title: string) => void;
  renamePane: (paneId: string, title: string) => void;
  setPanePromptTitle: (paneId: string, title: string) => void;
  syncPresetDefaultTitle: (presetId: string, nextTitle: string, prevTitles: string[]) => void;
  reorderTab: (fromTabId: string, toTabId: string) => void;
  toggleZoomPane: (paneId?: string) => void;
  focusPane: (paneId: string) => void;
  focusPaneByIndex: (oneBased: number) => void;
  splitPane: (paneId: string, direction: LayoutDirection) => boolean;
  insertWorkbenchPane: (
    targetPaneId: string,
    side: 'left' | 'right' | 'top' | 'bottom',
    initialTitle?: string,
  ) => string | null;
  updateRatio: (
    tabId: string,
    splitId: string,
    ratio: number,
    bounds?: { min: number; max: number },
  ) => void;
  launchPanePreset: (
    paneId: string,
    preset: CliPreset,
    resume?: boolean,
    detectResult?: DetectResult,
    aiSessionId?: string | null,
    forkSession?: boolean,
    worktree?: { root: string; branch: string } | null,
  ) => void;
  launchExactAiSession: (
    preset: CliPreset,
    sessionId: string,
    cwd: string | null,
    options?: {
      split?: boolean | undefined;
      fork?: boolean | undefined;
      title?: string | null | undefined;
      detectResult?: DetectResult | undefined;
    },
  ) => boolean;
  setPaneAiSessionId: (
    paneId: string,
    sessionId: string | null,
    sessionTitle?: string | null,
  ) => void;
  writeRawToActivePane: (text: string) => boolean;
  launchInstallCommand: (
    paneId: string,
    preset: CliPreset,
    recipeCommand: string,
    autoRegisterPath: boolean,
  ) => void;
  launchInstallInAvailablePane: (
    preset: CliPreset,
    recipeCommand: string,
    autoRegisterPath: boolean,
  ) => void;
  resumePane: (paneId: string, preset: CliPreset, detectResult?: DetectResult) => void;
  showPaneLauncher: (paneId: string) => void;
  restartPane: (paneId: string) => void;
  setPanePty: (
    paneId: string,
    ptyId: string,
    title: string,
    resolvedCwd?: string,
    assignedSessionId?: string | null,
  ) => void;
  setPaneLiveCwd: (paneId: string, cwd: string) => void;
  setPaneOscTitle: (paneId: string, title: string) => void;
  setPaneCheckpoint: (paneId: string, checkpointId: string | null) => void;
  clearPaneWorktree: (paneId: string) => void;
  jumpNextAttention: () => boolean;
  applyOscCwdEvent: (event: PtyOscCwdEvent) => void;
  clearPanePty: (paneId: string, ptyId: string) => void;
  applyStatusEvent: (event: PtyStatusEvent) => void;
  applyExitEvent: (event: PtyExitEvent) => void;
  markPaneUserInput: (paneId: string, submitted?: boolean) => void;
  clearActivePane: () => void;
  setPaneSearchOpen: (paneId: string, open: boolean) => void;
  handleLayoutCommand: (event: LayoutCommandEvent) => void;
  closePaneForce: (paneId: string) => void;
  closeTabForce: (tabId: string) => void;
  closeOtherTabsForce: (keepTabId: string) => void;
  diagnoseFailedCommand: (
    sourcePaneId: string,
    command: string,
    exitCode: number,
    output: string,
    cwd: string,
  ) => 'sent' | 'draft';
  countBusyInPane: (paneId: string) => number;
  countBusyInTab: (tabId: string) => number;
  countBusyTotal: () => number;
  injectPathToPane: (paneId: string, relPath: string, absPath: string) => boolean;
  injectPathToActivePane: (relPath: string, absPath: string) => boolean;
  injectLineRefToTarget: (
    target: 'active' | 'all' | string,
    relPath: string,
    absPath: string,
    startLine: number,
    endLine: number,
    includeRemoteSsh?: boolean,
  ) => number;
  injectSnippetToTarget: (
    target: 'active' | 'all' | string,
    relPath: string,
    startLine: number,
    endLine: number,
    code: string,
    includeRemoteSsh?: boolean,
  ) => number;
  countActiveTabBroadcastTargets: () => { localRunning: number; remoteSshRunning: number };
  sendBracketedTextToActivePane: (text: string) => boolean;
  cdActivePaneToDir: (dirPath: string) => boolean;
  broadcastBracketedTextToActiveTab: (text: string, includeRemoteSsh?: boolean) => number;
  injectDraftToTarget: (
    target: 'active' | 'all' | string,
    text: string,
    includeRemoteSsh?: boolean,
  ) => number;
}

function applyPresetLaunchToState(
  state: TerminalState,
  paneId: string,
  preset: CliPreset,
  resume: boolean,
  detectResult?: DetectResult,
  aiSessionIdOverride?: string | null,
  forkSession = false,
  worktree?: { root: string; branch: string } | null,
): TerminalState | Pick<TerminalState, 'panes' | 'tabs'> {
  const existing = state.panes[paneId];
  if (!existing) return state;
  if (existing.ptyId) void ptyKill(existing.ptyId);
  const nextSessionId = resume
    ? aiSessionIdOverride !== undefined
      ? aiSessionIdOverride
      : existing.aiSessionId
    : (aiSessionIdOverride ?? null);
  const baseSpec = createLaunchSpec(preset, resume, detectResult, nextSessionId, forkSession);
  const resolvedWorktreeRoot = worktree?.root ?? existing.worktreeRoot;
  const resolvedWorktreeBranch = worktree?.branch ?? existing.worktreeBranch;
  const spec: PaneLaunchSpec = resolvedWorktreeRoot
    ? {
        ...baseSpec,
        cwdOverride: resolvedWorktreeRoot,
        worktreeBranch: resolvedWorktreeBranch,
      }
    : baseSpec;
  const preserveCustomOrSkeletonTitle =
    Boolean(existing.customTitle && existing.title.trim()) ||
    (resume &&
      existing.mode === 'resume-skeleton' &&
      Boolean(existing.title.trim()) &&
      existing.title !== preset.name &&
      existing.title !== preset.shortLabel);
  const resolvedTitle = preserveCustomOrSkeletonTitle ? existing.title : spec.title;
  return {
    panes: {
      ...state.panes,
      [paneId]: {
        ...existing,
        mode: 'terminal',
        ptyId: null,
        presetId: preset.id,
        resumeFallbackReason: null,
        title: resolvedTitle,
        customTitle: Boolean(existing.customTitle && existing.title.trim()),
        promptTitled: false,
        pendingPromptHint: null,
        assignedSessionId: null,
        launchSpec: preserveCustomOrSkeletonTitle ? { ...spec, title: resolvedTitle } : spec,
        liveCwd: resolvedWorktreeRoot ?? existing.liveCwd,
        worktreeRoot: resolvedWorktreeRoot,
        worktreeBranch: resolvedWorktreeBranch,
        aiSessionId: forkSession ? null : nextSessionId,
        status: spec.command ? 'running' : 'idle',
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
      },
    },
    tabs: state.tabs,
  };
}

function hydrateSavedTab(
  st: SavedTabLayout,
  panes: Record<string, PaneModel>,
  presets: readonly CliPreset[] = [],
  detectMap?: Record<string, DetectResult>,
  isActiveTab = true,
  projectRoot: string | null = null,
): TerminalTab {
  const hydrated = hydrateLayout(st.root, () => nextUid('n'));
  for (const leaf of hydrated.leaves) {
    const paneTitle = leaf.title ?? st.title;
    let mode: PaneModel['mode'] = 'launcher';
    let resumeFallbackReason: ResumeFallbackReason | null = null;
    let launchSpec: PaneLaunchSpec | null = null;
    if (leaf.workbenchState) {
      mode = 'workbench';
      getWorkbenchBridge()?.hydratePane(leaf.paneId, projectRoot ?? '', leaf.workbenchState);
    } else if (leaf.presetId) {
      const autoSpec = tryBuildAutoResumeLaunchSpec(
        {
          title: paneTitle,
          presetId: leaf.presetId,
          resumePresetId: leaf.presetId,
          aiSessionId: leaf.aiSessionId,
          worktreeRoot: leaf.worktreeRoot,
          worktreeBranch: leaf.worktreeBranch,
        },
        presets,
        detectMap,
      );
      if (!autoSpec.ok) {
        mode = 'resume-skeleton';
        resumeFallbackReason = autoSpec.reason;
      } else if (!isActiveTab) {
        mode = 'resume-skeleton';
        resumeFallbackReason = 'pending-tab';
      } else {
        mode = 'terminal';
        launchSpec = autoSpec.launchSpec;
      }
    }
    panes[leaf.paneId] = {
      id: leaf.paneId,
      mode,
      ptyId: null,
      title: paneTitle,
      customTitle: leaf.customTitle,
      promptTitled: false,
      pendingPromptHint: null,
      assignedSessionId: null,
      presetId: leaf.presetId,
      resumePresetId: leaf.presetId,
      resumeFallbackReason,
      launchSpec,
      status: launchSpec?.command ? 'running' : 'idle',
      initialCwd: leaf.worktreeRoot ?? leaf.liveCwd,
      liveCwd: leaf.worktreeRoot ?? leaf.liveCwd,
      worktreeRoot: leaf.worktreeRoot,
      worktreeBranch: leaf.worktreeBranch,
      aiSessionId: leaf.aiSessionId,
      ghostTailLines: leaf.ghostTailLines,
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
  const focusLeaf =
    st.focusedLeafIndex !== null && st.focusedLeafIndex >= 0
      ? hydrated.leaves[st.focusedLeafIndex]
      : undefined;
  const zoomLeaf =
    st.zoomedLeafIndex !== null && st.zoomedLeafIndex >= 0
      ? hydrated.leaves[st.zoomedLeafIndex]
      : undefined;
  return {
    id: nextUid('tab'),
    title: st.title,
    root: hydrated.root,
    focusedPaneId: focusLeaf?.paneId ?? hydrated.leaves[0]?.paneId ?? nextUid('pane'),
    zoomedPaneId: zoomLeaf?.paneId ?? null,
    customTitle: Boolean(st.customTitle),
  };
}

function hydrateSavedLayout(
  layout: ProjectLastLayout,
  presets: readonly CliPreset[] = [],
  detectMap?: Record<string, DetectResult>,
  projectRoot: string | null = null,
): {
  tabs: TerminalTab[];
  activeTabId: string | null;
  panes: Record<string, PaneModel>;
} {
  const panes: Record<string, PaneModel> = {};
  const matchedIdx = layout.tabs.findIndex((st) => Boolean(st.id && st.id === layout.activeTabId));
  const activeIndex = matchedIdx >= 0 ? matchedIdx : 0;
  let matchedActiveId: string | null = null;
  const tabs: TerminalTab[] = layout.tabs.map((st, idx) => {
    const isActiveTab = idx === activeIndex;
    const tab = hydrateSavedTab(st, panes, presets, detectMap, isActiveTab, projectRoot);
    if (isActiveTab && !matchedActiveId) {
      matchedActiveId = tab.id;
    }
    return tab;
  });
  return {
    tabs,
    activeTabId: matchedActiveId ?? tabs[0]?.id ?? null,
    panes,
  };
}

export const useTerminalStore = create<TerminalState>((set, get) => ({
  tabs: [],
  activeTabId: null,
  panes: {},
  closedStack: [],
  workspaceProjectRoot: null,
  envSummary: null,
  viewportSize: null,
  pendingExactLaunch: null,
  cachedPresets: [],
  cachedDetectMap: {},
  editingPaneId: null,
  setEditingPaneId: (editingPaneId) => set({ editingPaneId }),
  setEnvSummary: (envSummary) => set({ envSummary }),
  setViewportSize: (size) => {
    const width = Math.max(0, Math.round(size.width));
    const height = Math.max(0, Math.round(size.height));
    set((state) =>
      state.viewportSize &&
      state.viewportSize.width === width &&
      state.viewportSize.height === height
        ? state
        : { viewportSize: { width, height } },
    );
  },
  setPendingExactLaunch: (pendingExactLaunch) => set({ pendingExactLaunch }),
  resetWorkspace: () => {
    for (const p of Object.values(get().panes)) {
      if (p.ptyId) void ptyKill(p.ptyId);
    }
    getWorkbenchBridge()?.resetAll();
    clearClosedHistory();
    set({
      tabs: [],
      activeTabId: null,
      panes: {},
      closedStack: [],
      workspaceProjectRoot: null,
      pendingExactLaunch: null,
    });
  },

  initForProject: (config, presets, detectMap) => {
    const oldPanes = Object.values(get().panes);
    for (const p of oldPanes) {
      if (p.ptyId) void ptyKill(p.ptyId);
    }
    getWorkbenchBridge()?.resetAll();

    const savedTabs = config.lastLayout?.tabs ?? [];
    if (config.lastLayout && savedTabs.length > 0) {
      const restored = hydrateSavedLayout(config.lastLayout, presets, detectMap, config.path);
      set({
        tabs: restored.tabs,
        activeTabId: restored.activeTabId,
        panes: restored.panes,
        closedStack: [],
        workspaceProjectRoot: config.path,
        cachedPresets: presets,
        cachedDetectMap: detectMap ?? {},
      });
    } else {
      const panes: Record<string, PaneModel> = {};
      const pane = makeEmptyPane();
      const autoPreset = config.autoLaunchPresetId
        ? (presets.find((p) => p.id === config.autoLaunchPresetId) ?? null)
        : null;
      if (autoPreset) {
        pane.mode = 'terminal';
        pane.presetId = autoPreset.id;
        pane.title = autoPreset.shortLabel || autoPreset.name;
        pane.launchSpec = createLaunchSpec(autoPreset, false, detectMap?.[autoPreset.id]);
        pane.status = autoPreset.command ? 'running' : 'idle';
      }
      panes[pane.id] = pane;
      const tab: TerminalTab = {
        id: nextUid('tab'),
        title: nextDefaultViewTitle([]),
        root: { type: 'leaf', paneId: pane.id },
        focusedPaneId: pane.id,
        zoomedPaneId: null,
        customTitle: false,
      };
      set({
        tabs: [tab],
        activeTabId: tab.id,
        panes,
        closedStack: [],
        workspaceProjectRoot: config.path,
        cachedPresets: presets,
        cachedDetectMap: detectMap ?? {},
      });
    }

    const pending = get().pendingExactLaunch;
    if (pending) {
      set({ pendingExactLaunch: null });
      const matched =
        presets.find((p) => p.id.toLowerCase() === pending.cliType) ??
        presets.find((p) => p.command.trim().split('/').pop()?.toLowerCase() === pending.cliType);
      if (matched) {
        get().launchExactAiSession(matched, pending.sessionId, pending.cwd, {
          fork: pending.fork,
          title: pending.title,
          detectResult: detectMap?.[matched.id],
        });
      }
    }
  },

  initForScratch: (presets, initialCwd) => {
    const oldPanes = Object.values(get().panes);
    for (const p of oldPanes) {
      if (p.ptyId) void ptyKill(p.ptyId);
    }
    getWorkbenchBridge()?.resetAll();
    const shellPreset = presets.find((p) => p.id === 'shell') ?? null;
    const launchSpec = shellPreset
      ? createLaunchSpec(shellPreset, false)
      : {
          presetId: 'shell',
          command: null,
          args: [],
          env: null,
          title: '~',
          fileRefTemplate: '{{relPath}} ',
          lineRefTemplate: '{{relPath}}:{{startLine}}-{{endLine}} ',
          newlineSequence: '\n',
          imagePasteMode: 'path' as const,
          triggers: [],
        };
    const pane = makeEmptyPane('~', initialCwd);
    pane.mode = 'terminal';
    pane.presetId = launchSpec.presetId;
    pane.launchSpec = launchSpec;
    const tab: TerminalTab = {
      id: nextUid('tab'),
      title: nextDefaultViewTitle([]),
      root: { type: 'leaf', paneId: pane.id },
      focusedPaneId: pane.id,
      zoomedPaneId: null,
      customTitle: false,
    };
    set({
      tabs: [tab],
      activeTabId: tab.id,
      panes: { [pane.id]: pane },
      closedStack: [],
      workspaceProjectRoot: null,
      cachedPresets: presets,
      cachedDetectMap: {},
    });
  },

  initForRemoteSftp: (host, remoteRoot) => {
    const oldPanes = Object.values(get().panes);
    for (const p of oldPanes) {
      if (p.ptyId) void ptyKill(p.ptyId);
    }
    getWorkbenchBridge()?.resetAll();
    const spec = createSshLaunchSpec(host, remoteRoot);
    const pane = makeEmptyPane(spec.title, remoteRoot);
    pane.mode = 'terminal';
    pane.launchSpec = spec;
    pane.status = 'running';
    const tab: TerminalTab = {
      id: nextUid('tab'),
      title: nextDefaultViewTitle([]),
      root: { type: 'leaf', paneId: pane.id },
      focusedPaneId: pane.id,
      zoomedPaneId: null,
      customTitle: false,
    };
    set({
      tabs: [tab],
      activeTabId: tab.id,
      panes: { [pane.id]: pane },
      closedStack: [],
      workspaceProjectRoot: remoteRoot,
    });
  },

  launchSshInPane: (paneId, host, remoteDirOverride) =>
    set((state) => {
      const existing = state.panes[paneId];
      if (!existing) return state;
      if (existing.ptyId) void ptyKill(existing.ptyId);
      const spec = createSshLaunchSpec(host, remoteDirOverride);
      return {
        panes: {
          ...state.panes,
          [paneId]: {
            ...existing,
            mode: 'terminal',
            ptyId: null,
            title: spec.title,
            presetId: null,
            resumePresetId: null,
            resumeFallbackReason: null,
            launchSpec: spec,
            status: 'running',
            aiSessionId: null,
            ghostTailLines: [],
            activePorts: [],
            exitInfo: null,
            ptySpawnedAtMs: null,
            unreadAttention: false,
            lastNotice: null,
          },
        },
        tabs: state.tabs,
      };
    }),

  openSshSession: (host, mode, remoteDirOverride) => {
    if (host.role === 'git-identity' || host.role === 'sftp-only') {
      return false;
    }
    const { tabs, activeTabId, panes } = get();
    const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
    const focusedPane = activeTab ? panes[activeTab.focusedPaneId] : undefined;
    if (mode === 'split-right') {
      if (!activeTab || !focusedPane || focusedPane.mode === 'launcher') {
        return false;
      }
      const ok = get().splitPane(activeTab.focusedPaneId, 'horizontal');
      if (!ok) {
        return false;
      }
      const nextTab = get().tabs.find((t) => t.id === activeTab.id);
      if (!nextTab) {
        return false;
      }
      get().launchSshInPane(nextTab.focusedPaneId, host, remoteDirOverride);
      return true;
    }
    if ((mode === 'active' || mode === 'tab') && focusedPane && focusedPane.mode === 'launcher') {
      get().launchSshInPane(focusedPane.id, host, remoteDirOverride);
      return true;
    }
    const spec = createSshLaunchSpec(host, remoteDirOverride);
    const pane = makeEmptyPane(spec.title, null);
    pane.mode = 'terminal';
    pane.launchSpec = spec;
    pane.status = 'running';
    set((curr) => {
      const tab: TerminalTab = {
        id: nextUid('tab'),
        title: nextDefaultViewTitle(curr.tabs),
        root: { type: 'leaf', paneId: pane.id },
        focusedPaneId: pane.id,
        zoomedPaneId: null,
        customTitle: false,
      };
      return {
        tabs: [...curr.tabs, tab],
        activeTabId: tab.id,
        panes: { ...curr.panes, [pane.id]: pane },
      };
    });
    return true;
  },

  openDockerSession: (container, mode) => {
    const { tabs, activeTabId, panes } = get();
    const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
    const focusedPane = activeTab ? panes[activeTab.focusedPaneId] : undefined;
    const spec = createDockerLaunchSpec(container);
    if (mode === 'active' && focusedPane && focusedPane.mode === 'launcher') {
      set((state) => ({
        panes: {
          ...state.panes,
          [focusedPane.id]: {
            ...focusedPane,
            mode: 'terminal',
            ptyId: null,
            title: spec.title,
            presetId: null,
            launchSpec: spec,
            status: 'running',
            exitInfo: null,
            ptySpawnedAtMs: null,
          },
        },
      }));
      return;
    }
    const pane = makeEmptyPane(spec.title, null);
    pane.mode = 'terminal';
    pane.launchSpec = spec;
    pane.status = 'running';
    set((curr) => {
      const tab: TerminalTab = {
        id: nextUid('tab'),
        title: nextDefaultViewTitle(curr.tabs),
        root: { type: 'leaf', paneId: pane.id },
        focusedPaneId: pane.id,
        zoomedPaneId: null,
        customTitle: false,
      };
      return {
        tabs: [...curr.tabs, tab],
        activeTabId: tab.id,
        panes: { ...curr.panes, [pane.id]: pane },
      };
    });
  },

  applyLayoutSnapshot: (layout) => {
    if (layout.tabs.length === 0) return;
    for (const p of Object.values(get().panes)) {
      if (p.ptyId) void ptyKill(p.ptyId);
    }
    getWorkbenchBridge()?.resetAll();
    const { cachedPresets, cachedDetectMap, workspaceProjectRoot } = get();
    const restored = hydrateSavedLayout(
      layout,
      cachedPresets,
      cachedDetectMap,
      workspaceProjectRoot,
    );
    set({
      tabs: restored.tabs,
      activeTabId: restored.activeTabId,
      panes: restored.panes,
    });
  },

  reopenLastClosed: () => {
    const {
      closedStack,
      tabs,
      panes,
      viewportSize,
      cachedPresets,
      cachedDetectMap,
      workspaceProjectRoot,
    } = get();
    const top = closedStack[closedStack.length - 1];
    if (!top) return false;
    const nextStack = closedStack.slice(0, -1);

    if (top.kind === 'tab') {
      const nextPanes = { ...panes };
      const restoredTab = hydrateSavedTab(
        top.savedTab,
        nextPanes,
        cachedPresets,
        cachedDetectMap,
        true,
        workspaceProjectRoot,
      );
      const nextTabs = [...tabs];
      const insertAt = Math.min(Math.max(0, top.tabIndex), nextTabs.length);
      nextTabs.splice(insertAt, 0, restoredTab);
      set({
        tabs: nextTabs,
        activeTabId: restoredTab.id,
        panes: nextPanes,
        closedStack: nextStack,
      });
      return true;
    }

    let paneMode: PaneModel['mode'] = 'launcher';
    let fallbackReason: ResumeFallbackReason | null = null;
    let paneLaunchSpec: PaneLaunchSpec | null = null;
    if (top.presetId) {
      const autoSpec = tryBuildAutoResumeLaunchSpec(
        {
          title: top.title,
          presetId: top.presetId,
          resumePresetId: top.presetId,
          aiSessionId: top.aiSessionId,
          worktreeRoot: top.worktreeRoot,
          worktreeBranch: top.worktreeBranch,
        },
        cachedPresets,
        cachedDetectMap,
      );
      if (autoSpec.ok) {
        paneMode = 'terminal';
        paneLaunchSpec = autoSpec.launchSpec;
      } else {
        paneMode = 'resume-skeleton';
        fallbackReason = autoSpec.reason;
      }
    }

    const restoredPane: PaneModel = {
      ...makeEmptyPane(top.title, top.worktreeRoot ?? top.liveCwd),
      mode: paneMode,
      presetId: top.presetId,
      resumePresetId: top.presetId,
      resumeFallbackReason: fallbackReason,
      launchSpec: paneLaunchSpec,
      status: paneLaunchSpec?.command ? 'running' : 'idle',
      initialCwd: top.worktreeRoot ?? top.liveCwd,
      liveCwd: top.worktreeRoot ?? top.liveCwd,
      worktreeRoot: top.worktreeRoot,
      worktreeBranch: top.worktreeBranch,
      aiSessionId: top.aiSessionId,
      ghostTailLines: top.ghostTailLines,
    };
    const targetTab = tabs.find((t) => t.id === top.tabId);
    if (
      targetTab &&
      canSplitPaneInTree(targetTab.root, targetTab.focusedPaneId, 'horizontal', viewportSize)
        .allowed
    ) {
      set({
        panes: { ...panes, [restoredPane.id]: restoredPane },
        tabs: tabs.map((tab) =>
          tab.id === targetTab.id
            ? {
                ...tab,
                root: splitLeaf(
                  tab.root,
                  targetTab.focusedPaneId,
                  restoredPane.id,
                  'horizontal',
                  nextUid('split'),
                ),
                focusedPaneId: restoredPane.id,
                zoomedPaneId: null,
              }
            : tab,
        ),
        activeTabId: targetTab.id,
        closedStack: nextStack,
      });
      return true;
    }

    const newTab: TerminalTab = {
      id: nextUid('tab'),
      title: nextDefaultViewTitle(tabs),
      root: { type: 'leaf', paneId: restoredPane.id },
      focusedPaneId: restoredPane.id,
      zoomedPaneId: null,
      customTitle: false,
    };
    set({
      tabs: [...tabs, newTab],
      activeTabId: newTab.id,
      panes: { ...panes, [restoredPane.id]: restoredPane },
      closedStack: nextStack,
    });
    return true;
  },

  createTab: (preset, detectResult) => {
    const prev = get();
    const activeTab = prev.tabs.find((t) => t.id === prev.activeTabId);
    const inheritedCwd = resolveInheritedCwd(prev.panes, activeTab?.focusedPaneId);
    const pane = makeEmptyPane(
      preset?.shortLabel ?? translate()('titlebar.defaultTabTitle'),
      inheritedCwd,
    );
    if (preset) {
      pane.mode = 'terminal';
      pane.presetId = preset.id;
      pane.launchSpec = createLaunchSpec(preset, false, detectResult);
      pane.status = preset.command ? 'running' : 'idle';
    }
    set((state) => {
      const tab: TerminalTab = {
        id: nextUid('tab'),
        title: nextDefaultViewTitle(state.tabs),
        root: { type: 'leaf', paneId: pane.id },
        focusedPaneId: pane.id,
        zoomedPaneId: null,
        customTitle: false,
      };
      return {
        tabs: [...state.tabs, tab],
        activeTabId: tab.id,
        panes: { ...state.panes, [pane.id]: pane },
      };
    });
  },

  selectTab: (tabId) => {
    set((state) => {
      const targetTab = state.tabs.find((t) => t.id === tabId);
      if (!targetTab) return { activeTabId: tabId };
      const nextPanes = { ...state.panes };
      for (const id of collectLeafPaneIds(targetTab.root)) {
        const p = nextPanes[id];
        if (!p) continue;
        if (p.mode === 'resume-skeleton' && p.resumeFallbackReason === 'pending-tab') {
          const autoSpec = tryBuildAutoResumeLaunchSpec(
            p,
            state.cachedPresets,
            state.cachedDetectMap,
          );
          nextPanes[id] = autoSpec.ok
            ? {
                ...p,
                mode: 'terminal',
                presetId: autoSpec.presetId,
                launchSpec: autoSpec.launchSpec,
                resumeFallbackReason: null,
                status: autoSpec.launchSpec.command ? 'running' : 'idle',
                unreadAttention: false,
              }
            : {
                ...p,
                resumeFallbackReason: autoSpec.reason,
                unreadAttention: false,
              };
          continue;
        }
        nextPanes[id] = {
          ...p,
          unreadAttention: false,
          status:
            p.status === 'attention' ? (p.launchSpec?.command ? 'waiting' : 'idle') : p.status,
        };
      }
      return { activeTabId: tabId, panes: nextPanes };
    });
    const switchedTab = get().tabs.find((t) => t.id === tabId);
    if (switchedTab) {
      focusPaneDomSync(switchedTab.focusedPaneId);
    }
  },
  selectTabByIndex: (oneBased) => {
    const tab = get().tabs[oneBased - 1];
    if (tab) get().selectTab(tab.id);
  },
  cycleTab: (delta) => {
    const { tabs, activeTabId } = get();
    if (tabs.length <= 1 || !activeTabId) return;
    const idx = tabs.findIndex((t) => t.id === activeTabId);
    const nextIdx = (idx + delta + tabs.length) % tabs.length;
    const nextTab = tabs[nextIdx];
    if (nextTab) get().selectTab(nextTab.id);
  },

  renameTab: (tabId, rawTitle) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => {
        if (tab.id !== tabId) return tab;
        const trimmed = rawTitle.trim();
        if (trimmed.length > 0) {
          return { ...tab, title: trimmed, customTitle: true };
        }
        const fallback = nextDefaultViewTitle(state.tabs.filter((t) => t.id !== tabId));
        return { ...tab, title: fallback, customTitle: false };
      }),
    })),

  renamePane: (paneId, rawTitle) =>
    set((state) => {
      const pane = state.panes[paneId];
      if (!pane) return state;
      const trimmed = rawTitle.trim().slice(0, 120);
      if (trimmed.length > 0) {
        return {
          panes: {
            ...state.panes,
            [paneId]: {
              ...pane,
              title: trimmed,
              customTitle: true,
              launchSpec: pane.launchSpec ? { ...pane.launchSpec, title: trimmed } : null,
            },
          },
        };
      }
      const preset = pane.presetId
        ? state.cachedPresets.find((item) => item.id === pane.presetId)
        : undefined;
      const fallback =
        preset?.shortLabel ||
        preset?.name ||
        pane.launchSpec?.sshHostName ||
        translate()('terminal.newPaneTitle');
      return {
        panes: {
          ...state.panes,
          [paneId]: {
            ...pane,
            title: fallback,
            customTitle: false,
            promptTitled: false,
            launchSpec: pane.launchSpec ? { ...pane.launchSpec, title: fallback } : null,
          },
        },
      };
    }),

  setPanePromptTitle: (paneId, rawTitle) =>
    set((state) => {
      const pane = state.panes[paneId];
      if (!pane || pane.customTitle) return state;
      const clean = rawTitle.trim().slice(0, 80);
      if (!clean) return state;
      const preset = pane.presetId
        ? state.cachedPresets.find((item) => item.id === pane.presetId)
        : undefined;
      const isDefaultTitle =
        !pane.promptTitled &&
        !pane.aiSessionId &&
        (pane.title === pane.launchSpec?.title ||
          pane.title === preset?.shortLabel ||
          pane.title === preset?.name ||
          pane.title === translate()('terminal.newPaneTitle'));
      if (!isDefaultTitle) {
        if (pane.pendingPromptHint === clean) return state;
        return {
          panes: {
            ...state.panes,
            [paneId]: { ...pane, pendingPromptHint: clean },
          },
        };
      }
      return {
        panes: {
          ...state.panes,
          [paneId]: {
            ...pane,
            title: clean,
            promptTitled: true,
            pendingPromptHint: clean,
          },
        },
      };
    }),

  syncPresetDefaultTitle: (presetId, nextTitle, prevTitles) =>
    set((state) => {
      const cleanNext = nextTitle.trim();
      if (!cleanNext) return state;
      const prevSet = new Set(prevTitles.map((item) => item.trim()).filter(Boolean));
      let changed = false;
      const nextPanes: Record<string, PaneModel> = { ...state.panes };
      for (const [id, pane] of Object.entries(state.panes)) {
        if (pane.presetId !== presetId || pane.customTitle) continue;
        if (!prevSet.has(pane.title.trim())) continue;
        changed = true;
        nextPanes[id] = {
          ...pane,
          title: cleanNext,
          launchSpec: pane.launchSpec ? { ...pane.launchSpec, title: cleanNext } : null,
        };
      }
      const nextPresets = state.cachedPresets.map((item) =>
        item.id === presetId ? { ...item, shortLabel: cleanNext } : item,
      );
      return changed
        ? { panes: nextPanes, cachedPresets: nextPresets }
        : { cachedPresets: nextPresets };
    }),

  reorderTab: (fromTabId, toTabId) =>
    set((state) => {
      if (fromTabId === toTabId) return state;
      const fromIdx = state.tabs.findIndex((t) => t.id === fromTabId);
      const toIdx = state.tabs.findIndex((t) => t.id === toTabId);
      if (fromIdx === -1 || toIdx === -1) return state;
      const nextTabs = [...state.tabs];
      const [moved] = nextTabs.splice(fromIdx, 1);
      if (!moved) return state;
      nextTabs.splice(toIdx, 0, moved);
      return { tabs: nextTabs };
    }),

  toggleZoomPane: (paneId) =>
    set((state) => {
      const targetTab = paneId
        ? state.tabs.find((t) => containsPane(t.root, paneId))
        : state.tabs.find((t) => t.id === state.activeTabId);
      if (!targetTab) return state;
      const leafIds = collectLeafPaneIds(targetTab.root);
      const targetPaneId = paneId && leafIds.includes(paneId) ? paneId : targetTab.focusedPaneId;
      const nextZoom =
        leafIds.length <= 1 ? null : targetTab.zoomedPaneId === targetPaneId ? null : targetPaneId;
      return {
        tabs: state.tabs.map((tab) =>
          tab.id === targetTab.id
            ? { ...tab, focusedPaneId: targetPaneId, zoomedPaneId: nextZoom }
            : tab,
        ),
      };
    }),

  focusPane: (paneId) =>
    set((state) => {
      const next = computeFocusPaneUpdate(state.tabs, state.panes, paneId);
      return next ?? state;
    }),

  focusPaneByIndex: (oneBased) => {
    const { tabs, activeTabId } = get();
    const activeTab = tabs.find((t) => t.id === activeTabId);
    if (!activeTab) return;
    const paneId = collectLeafPaneIds(activeTab.root)[oneBased - 1];
    if (paneId) {
      get().focusPane(paneId);
      focusPaneDomSync(paneId);
    }
  },

  splitPane: (paneId, direction) => {
    const state = get();
    const next = computeSplitPaneUpdate(
      state.tabs,
      state.panes,
      state.viewportSize,
      paneId,
      direction,
    );
    if (!next) return false;
    set(next);
    return true;
  },

  insertWorkbenchPane: (targetPaneId, side, initialTitle) => {
    const state = get();
    const next = computeInsertWorkbenchUpdate(
      state.tabs,
      state.panes,
      state.viewportSize,
      targetPaneId,
      side,
      initialTitle,
    );
    if (!next) return null;
    set({ panes: next.panes, tabs: next.tabs });
    return next.newPaneId;
  },

  updateRatio: (tabId, splitId, ratio, bounds) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.id === tabId
          ? { ...tab, root: updateSplitRatio(tab.root, splitId, ratio, bounds) }
          : tab,
      ),
    })),

  launchPanePreset: (paneId, preset, resume, detectResult, aiSessionId, forkSession, worktree) =>
    set((state) =>
      applyPresetLaunchToState(
        state,
        paneId,
        preset,
        Boolean(resume),
        detectResult,
        aiSessionId,
        Boolean(forkSession),
        worktree,
      ),
    ),

  launchExactAiSession: (preset, sessionId, cwd, options) => {
    const state = get();
    const activeTab = state.tabs.find((t) => t.id === state.activeTabId);
    const activePaneId = activeTab?.focusedPaneId ?? null;
    const activePane = activePaneId ? state.panes[activePaneId] : undefined;
    let targetPaneId: string | null = null;

    if (options?.split && activePaneId) {
      if (get().splitPane(activePaneId, 'horizontal')) {
        const afterSplit = get();
        const tabAfter = afterSplit.tabs.find((t) => t.id === afterSplit.activeTabId);
        targetPaneId = tabAfter?.focusedPaneId ?? null;
      } else {
        get().createTab(null);
        const afterTab = get();
        const tabAfter = afterTab.tabs.find((t) => t.id === afterTab.activeTabId);
        targetPaneId = tabAfter?.focusedPaneId ?? null;
      }
    } else if (
      activePane &&
      (activePane.mode === 'launcher' || activePane.mode === 'resume-skeleton')
    ) {
      targetPaneId = activePane.id;
    } else {
      get().createTab(null);
      const afterTab = get();
      const tabAfter = afterTab.tabs.find((t) => t.id === afterTab.activeTabId);
      targetPaneId = tabAfter?.focusedPaneId ?? null;
    }

    if (!targetPaneId) return false;
    const finalPaneId = targetPaneId;
    if (cwd) {
      set((curr) => {
        const p = curr.panes[finalPaneId];
        if (!p) return curr;
        return {
          panes: {
            ...curr.panes,
            [finalPaneId]: { ...p, initialCwd: cwd, liveCwd: cwd, aiSessionId: sessionId },
          },
        };
      });
    } else {
      get().setPaneAiSessionId(finalPaneId, sessionId);
    }
    get().launchPanePreset(
      finalPaneId,
      preset,
      true,
      options?.detectResult,
      sessionId,
      Boolean(options?.fork),
    );
    if (options?.title?.trim()) {
      get().setPaneAiSessionId(finalPaneId, options?.fork ? null : sessionId, options.title);
    }
    return true;
  },

  setPaneAiSessionId: (paneId, sessionId, sessionTitle) =>
    set((state) => {
      const pane = state.panes[paneId];
      if (!pane) return state;
      if (sessionId === null) {
        if (pane.aiSessionId === null && !pane.promptTitled) return state;
        return {
          panes: {
            ...state.panes,
            [paneId]: { ...pane, aiSessionId: null, promptTitled: false },
          },
          tabs: state.tabs,
        };
      }
      const cleanTitle = sessionTitle?.trim() ? sessionTitle.trim() : null;
      const sessionSwitched = Boolean(pane.aiSessionId && pane.aiSessionId !== sessionId);
      const allowAutoTitle =
        !pane.customTitle && cleanTitle !== null && (sessionSwitched || !pane.promptTitled);
      const nextTitle = allowAutoTitle ? cleanTitle : pane.title;
      const nextPromptTitled = sessionSwitched ? false : Boolean(pane.promptTitled);
      if (
        pane.aiSessionId === sessionId &&
        nextTitle === pane.title &&
        nextPromptTitled === Boolean(pane.promptTitled)
      ) {
        return state;
      }
      return {
        panes: {
          ...state.panes,
          [paneId]: {
            ...pane,
            aiSessionId: sessionId,
            title: nextTitle,
            promptTitled: nextPromptTitled,
          },
        },
        tabs: state.tabs,
      };
    }),

  launchInstallCommand: (paneId, preset, recipeCommand, autoRegisterPath) =>
    set((state) => {
      const existing = state.panes[paneId];
      if (!existing) return state;
      if (existing.ptyId) void ptyKill(existing.ptyId);
      const title = translate()('installModal.installPaneTitle', {
        name: preset.shortLabel || preset.name,
      });
      const spec: PaneLaunchSpec = {
        presetId: null,
        command: 'eval',
        args: [recipeCommand],
        env: { AITER_NOTIFY_INITIAL_CMD: '1' },
        title,
        fileRefTemplate: preset.fileRefTemplate,
        lineRefTemplate: preset.lineRefTemplate,
        newlineSequence: preset.newlineSequence,
        imagePasteMode: preset.imagePasteMode,
        triggers: [],
        installTarget: {
          presetId: preset.id,
          presetName: preset.name,
          autoRegisterPath,
        },
      };
      return {
        panes: {
          ...state.panes,
          [paneId]: {
            ...existing,
            mode: 'terminal',
            ptyId: null,
            presetId: null,
            resumeFallbackReason: null,
            title,
            launchSpec: spec,
            status: 'running',
            activePorts: [],
            exitInfo: null,
            ptySpawnedAtMs: null,
            unreadAttention: false,
            lastNotice: null,
          },
        },
        tabs: state.tabs,
      };
    }),

  launchInstallInAvailablePane: (preset, recipeCommand, autoRegisterPath) => {
    const state = get();
    const activeTab = state.tabs.find((t) => t.id === state.activeTabId);
    const focusedPane = activeTab ? state.panes[activeTab.focusedPaneId] : undefined;
    if (focusedPane && focusedPane.mode === 'launcher' && !focusedPane.ptyId) {
      get().launchInstallCommand(focusedPane.id, preset, recipeCommand, autoRegisterPath);
      return;
    }
    get().createTab(null);
    const next = get();
    const nextTab = next.tabs.find((t) => t.id === next.activeTabId);
    const targetPaneId = nextTab?.focusedPaneId;
    if (targetPaneId) {
      get().launchInstallCommand(targetPaneId, preset, recipeCommand, autoRegisterPath);
    }
  },

  resumePane: (paneId, preset, detectResult) =>
    set((state) => {
      if (!preset.resumeArgs || preset.resumeArgs.length === 0) return state;
      return applyPresetLaunchToState(state, paneId, preset, true, detectResult);
    }),

  showPaneLauncher: (paneId) =>
    set((state) => {
      const existing = state.panes[paneId];
      if (!existing) return state;
      return {
        panes: {
          ...state.panes,
          [paneId]: {
            ...existing,
            mode: 'launcher',
            resumePresetId: null,
            resumeFallbackReason: null,
            ptySpawnedAtMs: null,
          },
        },
      };
    }),

  fallbackPaneToResumeSkeleton: (paneId, reason) =>
    set((state) => {
      const existing = state.panes[paneId];
      if (!existing) return state;
      if (existing.ptyId) void ptyKill(existing.ptyId);
      return {
        panes: {
          ...state.panes,
          [paneId]: {
            ...existing,
            mode: 'resume-skeleton',
            ptyId: null,
            launchSpec: null,
            status: 'idle',
            exitInfo: null,
            ptySpawnedAtMs: null,
            resumeFallbackReason: reason,
          },
        },
      };
    }),

  restartPane: (paneId) =>
    set((state) => {
      const existing = state.panes[paneId];
      if (!existing?.launchSpec) return state;
      if (existing.ptyId) void ptyKill(existing.ptyId);
      return {
        panes: {
          ...state.panes,
          [paneId]: {
            ...existing,
            ptyId: null,
            resumeFallbackReason: null,
            launchSpec: { ...existing.launchSpec },
            exitInfo: null,
            ptySpawnedAtMs: null,
            activePorts: [],
            unreadAttention: false,
            lastNotice: null,
            status: existing.launchSpec.command ? 'running' : 'idle',
          },
        },
      };
    }),

  setPanePty: (paneId, ptyId, title, resolvedCwd, assignedSessionId) => {
    set((state) => {
      const pane = state.panes[paneId];
      if (!pane) return state;
      const resolvedTitle =
        pane.customTitle || pane.promptTitled ? pane.title : pane.launchSpec?.title || title;
      return {
        panes: {
          ...state.panes,
          [paneId]: {
            ...pane,
            ptyId,
            assignedSessionId: assignedSessionId ?? pane.assignedSessionId ?? null,
            resumeFallbackReason: null,
            exitInfo: null,
            ptySpawnedAtMs: Date.now(),
            title: resolvedTitle,
            status: pane.launchSpec?.command ? 'running' : 'idle',
            liveCwd: pane.liveCwd ?? resolvedCwd ?? pane.initialCwd,
          },
        },
      };
    });
    const after = get();
    const spawnedPane = after.panes[paneId];
    if (spawnedPane && !spawnedPane.latestCheckpointId) {
      maybeScheduleAutoCheckpoint(
        after.workspaceProjectRoot,
        spawnedPane,
        after.setPaneCheckpoint,
        true,
      );
    }
  },

  setPaneLiveCwd: (paneId, cwd) =>
    set((state) => {
      const pane = state.panes[paneId];
      if (!pane || pane.liveCwd === cwd) return state;
      return {
        panes: {
          ...state.panes,
          [paneId]: { ...pane, liveCwd: cwd },
        },
      };
    }),

  setPaneOscTitle: (paneId, rawTitle) =>
    set((state) => {
      const pane = state.panes[paneId];
      if (!pane) return state;
      const clean = rawTitle.trim().slice(0, 120) || null;
      let nextOscTitle = clean;
      let nextPaneTitle = pane.title;
      if (clean) {
        const stripped = clean.replace(/^[^\p{L}\p{N}/~"'([{（【《「『]+/u, '').trim();
        const lower = stripped.toLowerCase();
        const preset = pane.presetId
          ? state.cachedPresets.find((item) => item.id === pane.presetId)
          : undefined;
        const cmdBase = preset?.command.trim().split('/').pop()?.toLowerCase() ?? '';
        const isShellOrCmdBoilerplate =
          !stripped ||
          stripped.startsWith('~/') ||
          stripped.startsWith('/') ||
          /^[a-z0-9._-]+@[a-z0-9._-]+[:\s]/i.test(stripped) ||
          lower === 'zsh' ||
          lower === '-zsh' ||
          lower === 'bash' ||
          lower === 'fish' ||
          lower === 'agy' ||
          lower.startsWith('agy ') ||
          lower.startsWith('claude ') ||
          lower.startsWith('codex ') ||
          lower.startsWith('aider ') ||
          lower.startsWith('opencode ') ||
          lower.startsWith('antigravity cli') ||
          lower.startsWith('claude code') ||
          lower.startsWith('codex cli') ||
          (cmdBase.length > 0 && (lower === cmdBase || lower.startsWith(`${cmdBase} `))) ||
          lower === pane.presetId?.toLowerCase() ||
          lower === preset?.name.toLowerCase() ||
          lower === preset?.shortLabel.toLowerCase();

        if (isShellOrCmdBoilerplate) {
          nextOscTitle = null;
        } else if (
          !pane.customTitle &&
          !pane.aiSessionId &&
          !pane.promptTitled &&
          pane.presetId &&
          pane.presetId !== 'shell'
        ) {
          nextPaneTitle = stripped;
        }
      }
      if (pane.oscTitle === nextOscTitle && nextPaneTitle === pane.title) return state;
      return {
        panes: {
          ...state.panes,
          [paneId]: { ...pane, oscTitle: nextOscTitle, title: nextPaneTitle },
        },
      };
    }),

  setPaneCheckpoint: (paneId, latestCheckpointId) =>
    set((state) => {
      const pane = state.panes[paneId];
      if (!pane || pane.latestCheckpointId === latestCheckpointId) return state;
      return {
        panes: {
          ...state.panes,
          [paneId]: { ...pane, latestCheckpointId },
        },
      };
    }),

  clearPaneWorktree: (paneId) =>
    set((state) => {
      const pane = state.panes[paneId];
      if (!pane || (!pane.worktreeRoot && !pane.worktreeBranch)) return state;
      return {
        panes: {
          ...state.panes,
          [paneId]: {
            ...pane,
            worktreeRoot: null,
            worktreeBranch: null,
            launchSpec: pane.launchSpec
              ? { ...pane.launchSpec, cwdOverride: null, worktreeBranch: null }
              : null,
          },
        },
      };
    }),

  jumpNextAttention: () => {
    const state = get();
    const queue = listAttentionPanes(state.tabs, state.panes);
    if (queue.length === 0) return false;
    const activeTab = state.tabs.find((t) => t.id === state.activeTabId);
    const currentFocusedId = activeTab?.focusedPaneId;
    const currentIdx = queue.findIndex((item) => item.paneId === currentFocusedId);
    const target = queue[currentIdx >= 0 ? (currentIdx + 1) % queue.length : 0];
    if (!target) return false;
    set((curr) => ({
      activeTabId: target.tabId,
      tabs: curr.tabs.map((tab) =>
        tab.id === target.tabId
          ? {
              ...tab,
              focusedPaneId: target.paneId,
              zoomedPaneId:
                tab.zoomedPaneId && tab.zoomedPaneId !== target.paneId ? null : tab.zoomedPaneId,
            }
          : tab,
      ),
    }));
    focusPaneDomSync(target.paneId);
    return true;
  },

  applyOscCwdEvent: (event) => {
    const entry = Object.values(get().panes).find((p) => p.ptyId === event.ptyId);
    if (entry) get().setPaneLiveCwd(entry.id, event.cwd);
  },

  clearPanePty: (paneId, ptyId) =>
    set((state) => {
      const pane = state.panes[paneId];
      if (!pane || pane.ptyId !== ptyId) return state;
      return { panes: { ...state.panes, [paneId]: { ...pane, ptyId: null } } };
    }),

  applyStatusEvent: (event) => {
    const prev = get();
    const entry = Object.values(prev.panes).find((p) => p.ptyId === event.ptyId);
    if (!entry) return;

    const activeTab = prev.tabs.find((t) => t.id === prev.activeTabId);
    const winFocused = typeof document !== 'undefined' ? document.hasFocus() : true;
    const isCurrentlyViewed = winFocused && activeTab?.focusedPaneId === entry.id;
    const hasAlert = event.state === 'attention' || event.bell || Boolean(event.notice);
    const unreadAttention = isCurrentlyViewed ? false : entry.unreadAttention || hasAlert;

    const shouldNotify =
      !winFocused &&
      (hasAlert ||
        (event.state === 'waiting' &&
          entry.status === 'running' &&
          Boolean(entry.launchSpec?.command)));
    if (shouldNotify) {
      const now = Date.now();
      const last = LAST_NOTIFY_MS.get(event.ptyId) ?? 0;
      if (now - last >= NOTIFY_COOLDOWN_MS) {
        LAST_NOTIFY_MS.set(event.ptyId, now);
        const t = translate();
        const title = hasAlert
          ? t('notify.attentionTitle', { name: entry.title })
          : t('notify.waitingTitle', { name: entry.title });
        const body = event.notice?.trim() || t('notify.defaultBody');
        void windowNotify(title, body).catch(() => {});
      }
    }

    set((state) => {
      const current = state.panes[entry.id];
      if (!current) return state;
      const incomingProgress = event.progress ?? null;
      const nextProgress = incomingProgress
        ? incomingProgress.state === 'clear'
          ? null
          : incomingProgress
        : event.state === 'idle' || event.state === 'exited'
          ? null
          : current.progress;
      const nextAttention = event.state === 'attention' || unreadAttention;
      const nextAttentionKind = nextAttention
        ? (event.attentionKind ?? current.attentionKind ?? (hasAlert ? 'generic' : null))
        : null;
      const nextAttentionSinceMs = nextAttention ? (current.attentionSinceMs ?? Date.now()) : null;
      const nextLastNotice = event.notice ?? event.statusDetail ?? current.lastNotice;
      const portsSame =
        current.activePorts.length === event.detectedPorts.length &&
        current.activePorts.every((port, idx) => port === event.detectedPorts[idx]);
      const progressSame =
        current.progress === nextProgress ||
        (current.progress !== null &&
          nextProgress !== null &&
          current.progress.state === nextProgress.state &&
          current.progress.percent === nextProgress.percent);
      if (
        current.status === event.state &&
        portsSame &&
        current.lastNotice === nextLastNotice &&
        current.unreadAttention === unreadAttention &&
        progressSame &&
        current.attentionKind === nextAttentionKind &&
        current.attentionSinceMs === nextAttentionSinceMs
      ) {
        return state;
      }
      return {
        panes: {
          ...state.panes,
          [entry.id]: {
            ...current,
            status: event.state,
            activePorts: portsSame ? current.activePorts : event.detectedPorts,
            lastNotice: nextLastNotice,
            unreadAttention,
            progress: nextProgress,
            attentionKind: nextAttentionKind,
            attentionSinceMs: nextAttentionSinceMs,
          },
        },
      };
    });
  },

  markPaneUserInput: (paneId, submitted = false) => {
    const prev = get();
    const paneBefore = prev.panes[paneId];
    if (
      paneBefore &&
      submitted &&
      paneBefore.attentionKind !== 'permission' &&
      (paneBefore.status !== 'running' || !paneBefore.latestCheckpointId)
    ) {
      maybeScheduleAutoCheckpoint(prev.workspaceProjectRoot, paneBefore, prev.setPaneCheckpoint);
    }
    set((state) => {
      const pane = state.panes[paneId];
      if (!pane) return state;
      const nextStatus =
        pane.status === 'waiting' || pane.status === 'attention'
          ? pane.launchSpec?.command
            ? 'running'
            : 'idle'
          : pane.status;
      if (
        !pane.unreadAttention &&
        nextStatus === pane.status &&
        pane.attentionSinceMs === null &&
        pane.attentionKind === null
      ) {
        return state;
      }
      return {
        panes: {
          ...state.panes,
          [paneId]: {
            ...pane,
            unreadAttention: false,
            attentionKind: null,
            attentionSinceMs: null,
            status: nextStatus,
          },
        },
      };
    });
  },

  clearActivePane: () =>
    set((state) => {
      const activeTab = state.tabs.find((t) => t.id === state.activeTabId);
      const pane = activeTab ? state.panes[activeTab.focusedPaneId] : undefined;
      if (!pane) return state;
      return {
        panes: {
          ...state.panes,
          [pane.id]: { ...pane, clearNonce: pane.clearNonce + 1 },
        },
      };
    }),

  setPaneSearchOpen: (paneId, searchOpen) =>
    set((state) => {
      const pane = state.panes[paneId];
      if (!pane) return state;
      if (!searchOpen && !pane.searchOpen) return state;
      return {
        panes: {
          ...state.panes,
          [paneId]: {
            ...pane,
            searchOpen,
            searchFocusNonce: searchOpen ? pane.searchFocusNonce + 1 : pane.searchFocusNonce,
          },
        },
      };
    }),

  applyExitEvent: (event) =>
    set((state) => {
      const entry = Object.values(state.panes).find((p) => p.ptyId === event.ptyId);
      if (!entry) return state;
      const isEarlyAutoResumeFailure =
        Boolean(entry.launchSpec?.autoResumed) &&
        event.exitCode !== null &&
        event.exitCode !== 0 &&
        entry.ptySpawnedAtMs !== null &&
        Date.now() - entry.ptySpawnedAtMs < 8_000;
      if (isEarlyAutoResumeFailure) {
        return {
          panes: {
            ...state.panes,
            [entry.id]: {
              ...entry,
              mode: 'resume-skeleton',
              ptyId: null,
              launchSpec: null,
              status: 'idle',
              exitInfo: null,
              ptySpawnedAtMs: null,
              resumeFallbackReason: 'resume-failed',
            },
          },
        };
      }
      return {
        panes: {
          ...state.panes,
          [entry.id]: {
            ...entry,
            ptyId: null,
            status: 'exited',
            exitInfo: { exitCode: event.exitCode, signal: event.signal },
            ptySpawnedAtMs: null,
            progress: null,
          },
        },
      };
    }),

  handleLayoutCommand: (event) => {
    const { tabs, activeTabId } = get();
    const activeTab = tabs.find((t) => t.id === activeTabId);
    if (!activeTab) return;
    if (event.kind === 'split') {
      get().splitPane(
        event.targetPaneId ?? activeTab.focusedPaneId,
        event.direction ?? 'horizontal',
      );
    } else if (event.kind === 'focus' && event.targetPaneId) {
      get().focusPane(event.targetPaneId);
    } else if (event.kind === 'close' && event.targetPaneId) {
      get().closePaneForce(event.targetPaneId);
    }
  },

  closePaneForce: (paneId) => {
    const { tabs, activeTabId, panes, closedStack } = get();
    if (!canClosePaneInWorkspace(tabs, panes, paneId)) return;
    const target = panes[paneId];
    const ownerTab = tabs.find((t) => collectLeafPaneIds(t.root).includes(paneId));
    let nextClosedStack = closedStack;
    if (target && target.mode !== 'launcher' && target.mode !== 'workbench' && ownerTab) {
      const syncTail = target.mode === 'terminal' ? readPaneTailSync(paneId, 200) : [];
      const closedEntry: ClosedItem = {
        kind: 'pane',
        tabId: ownerTab.id,
        title: target.title,
        presetId: target.presetId ?? target.resumePresetId,
        liveCwd: target.liveCwd,
        worktreeRoot: target.worktreeRoot,
        worktreeBranch: target.worktreeBranch,
        aiSessionId: target.aiSessionId,
        ghostTailLines: syncTail.length > 0 ? syncTail : target.ghostTailLines,
      };
      nextClosedStack = [...closedStack, closedEntry].slice(-MAX_CLOSED_STACK);
      pushClosedHistory({ source: 'terminal', restore: () => get().reopenLastClosed() });
    }
    if (target?.mode === 'workbench') {
      getWorkbenchBridge()?.removePanes([paneId]);
    }
    if (target?.ptyId) void ptyKill(target.ptyId);
    const nextPanes = { ...panes };
    delete nextPanes[paneId];

    const updatedTabs: TerminalTab[] = [];
    for (const tab of tabs) {
      const ids = collectLeafPaneIds(tab.root);
      if (!ids.includes(paneId)) {
        updatedTabs.push(tab);
        continue;
      }
      const nextRoot = removeLeaf(tab.root, paneId);
      if (nextRoot) {
        const remaining = collectLeafPaneIds(nextRoot);
        const nextZoom =
          remaining.length <= 1 || tab.zoomedPaneId === paneId ? null : tab.zoomedPaneId;
        updatedTabs.push({
          ...tab,
          root: nextRoot,
          focusedPaneId: remaining.includes(tab.focusedPaneId)
            ? tab.focusedPaneId
            : (remaining[0] ?? tab.focusedPaneId),
          zoomedPaneId: nextZoom,
        });
      }
    }

    if (updatedTabs.length === 0) {
      if (useWorkspaceStore.getState().workspaceKind === 'ssh-workbench') {
        set({
          tabs: [],
          activeTabId: null,
          panes: nextPanes,
          closedStack: nextClosedStack,
        });
        return;
      }
      const fallback = makeEmptyPane();
      nextPanes[fallback.id] = fallback;
      const freshTab: TerminalTab = {
        id: nextUid('tab'),
        title: nextDefaultViewTitle([]),
        root: { type: 'leaf', paneId: fallback.id },
        focusedPaneId: fallback.id,
        zoomedPaneId: null,
        customTitle: false,
      };
      set({
        tabs: [freshTab],
        activeTabId: freshTab.id,
        panes: nextPanes,
        closedStack: nextClosedStack,
      });
      return;
    }

    const nextActive = updatedTabs.some((t) => t.id === activeTabId)
      ? activeTabId
      : (updatedTabs[0]?.id ?? null);
    set({
      tabs: updatedTabs,
      activeTabId: nextActive,
      panes: nextPanes,
      closedStack: nextClosedStack,
    });
  },

  closeTabForce: (tabId) => {
    const { tabs, panes, closedStack } = get();
    if (!canCloseTabInWorkspace(tabs, panes, tabId)) return;
    const tabIndex = tabs.findIndex((t) => t.id === tabId);
    const tab = tabIndex >= 0 ? tabs[tabIndex] : undefined;
    if (!tab) return;
    const ids = collectLeafPaneIds(tab.root);
    const hasMeaningfulPane = ids.some((id) => panes[id] && panes[id]?.mode !== 'launcher');
    let nextClosedStack = closedStack;
    if (hasMeaningfulPane) {
      const captured = captureLayoutSyncWithGhostTails([tab], tab.id, panes);
      const savedTab = captured.tabs[0];
      if (savedTab) {
        nextClosedStack = [...closedStack, { kind: 'tab' as const, tabIndex, savedTab }].slice(
          -MAX_CLOSED_STACK,
        );
        pushClosedHistory({ source: 'terminal', restore: () => get().reopenLastClosed() });
      }
    }

    const workbenchIds: string[] = [];
    const nextPanes = { ...get().panes };
    for (const id of ids) {
      const p = nextPanes[id];
      if (p?.ptyId) void ptyKill(p.ptyId);
      if (p?.mode === 'workbench') workbenchIds.push(id);
      delete nextPanes[id];
    }
    if (workbenchIds.length > 0) {
      getWorkbenchBridge()?.removePanes(workbenchIds);
    }
    const remaining = get().tabs.filter((t) => t.id !== tabId);
    if (remaining.length === 0) {
      if (useWorkspaceStore.getState().workspaceKind === 'ssh-workbench') {
        set({
          tabs: [],
          activeTabId: null,
          panes: nextPanes,
          closedStack: nextClosedStack,
        });
        return;
      }
      const fallback = makeEmptyPane();
      nextPanes[fallback.id] = fallback;
      const freshTab: TerminalTab = {
        id: nextUid('tab'),
        title: nextDefaultViewTitle([]),
        root: { type: 'leaf', paneId: fallback.id },
        focusedPaneId: fallback.id,
        zoomedPaneId: null,
        customTitle: false,
      };
      set({
        tabs: [freshTab],
        activeTabId: freshTab.id,
        panes: nextPanes,
        closedStack: nextClosedStack,
      });
      return;
    }
    const nextActive = get().activeTabId === tabId ? (remaining[0]?.id ?? null) : get().activeTabId;
    set({
      tabs: remaining,
      activeTabId: nextActive,
      panes: nextPanes,
      closedStack: nextClosedStack,
    });
  },

  closeOtherTabsForce: (keepTabId) => {
    const { tabs, panes, closedStack } = get();
    const keep = tabs.find((t) => t.id === keepTabId);
    if (!keep) return;
    let nextClosedStack = closedStack;
    const workbenchIds: string[] = [];
    const nextPanes = { ...panes };
    for (let idx = 0; idx < tabs.length; idx += 1) {
      const tab = tabs[idx];
      if (!tab || tab.id === keepTabId) continue;
      const ids = collectLeafPaneIds(tab.root);
      const hasMeaningfulPane = ids.some((id) => panes[id] && panes[id]?.mode !== 'launcher');
      if (hasMeaningfulPane) {
        const captured = captureLayoutSyncWithGhostTails([tab], tab.id, panes);
        const savedTab = captured.tabs[0];
        if (savedTab) {
          nextClosedStack = [
            ...nextClosedStack,
            { kind: 'tab' as const, tabIndex: idx, savedTab },
          ].slice(-MAX_CLOSED_STACK);
          pushClosedHistory({ source: 'terminal', restore: () => get().reopenLastClosed() });
        }
      }
      for (const id of ids) {
        const p = nextPanes[id];
        if (p?.ptyId) void ptyKill(p.ptyId);
        if (p?.mode === 'workbench') workbenchIds.push(id);
        delete nextPanes[id];
      }
    }
    if (workbenchIds.length > 0) {
      getWorkbenchBridge()?.removePanes(workbenchIds);
    }
    set({
      tabs: [keep],
      activeTabId: keepTabId,
      panes: nextPanes,
      closedStack: nextClosedStack,
    });
  },

  countBusyInPane: (paneId) => (isPaneBusy(get().panes[paneId]) ? 1 : 0),
  countBusyInTab: (tabId) => {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab) return 0;
    return collectLeafPaneIds(tab.root).filter((id) => isPaneBusy(get().panes[id])).length;
  },
  countBusyTotal: () => Object.values(get().panes).filter((p) => isPaneBusy(p)).length,

  injectPathToPane: (paneId, relPath, absPath) => {
    const pane = get().panes[paneId];
    if (!pane?.ptyId || pane.mode !== 'terminal') return false;
    const template = pane.launchSpec?.fileRefTemplate ?? '{{relPath}} ';
    const formatted = formatFileRef(template, relPath, absPath);
    void ptyWrite(pane.ptyId, encoder.encode(formatted));
    return true;
  },

  injectPathToActivePane: (relPath, absPath) => {
    const activeTab = get().tabs.find((t) => t.id === get().activeTabId);
    const activePane = activeTab ? get().panes[activeTab.focusedPaneId] : undefined;
    if (useDraftStore.getState().open) {
      const template = activePane?.launchSpec?.fileRefTemplate ?? '@{{relPath}} ';
      const formatted = formatFileRef(template, relPath, absPath);
      useDraftStore.getState().insertIntoDraft(formatted);
      return true;
    }
    if (!activeTab) return false;
    return get().injectPathToPane(activeTab.focusedPaneId, relPath, absPath);
  },

  injectLineRefToTarget: (
    target,
    relPath,
    absPath,
    startLine,
    endLine,
    includeRemoteSsh = false,
  ) => {
    const activeTab = get().tabs.find((t) => t.id === get().activeTabId);
    const panesMap = get().panes;
    if (target === 'active' && useDraftStore.getState().open) {
      const activePane = activeTab ? panesMap[activeTab.focusedPaneId] : undefined;
      const tpl =
        activePane?.launchSpec?.lineRefTemplate ?? '@{{relPath}}:{{startLine}}-{{endLine}} ';
      useDraftStore
        .getState()
        .insertIntoDraft(formatLineRef(tpl, relPath, absPath, startLine, endLine));
      return 1;
    }
    if (!activeTab) return 0;
    const candidateIds =
      target === 'all'
        ? collectLeafPaneIds(activeTab.root)
        : target === 'active'
          ? [activeTab.focusedPaneId]
          : [target];
    const targetPanes = candidateIds
      .map((id) => panesMap[id])
      .filter(
        (p): p is PaneModel =>
          Boolean(p && p.mode === 'terminal' && p.ptyId) &&
          (target !== 'all' || includeRemoteSsh || !isRemoteSshPane(p)),
      );
    if (targetPanes.length === 0) return 0;

    const byPayload = new Map<string, string[]>();
    for (const p of targetPanes) {
      const tpl = p.launchSpec?.lineRefTemplate ?? '{{relPath}}:{{startLine}}-{{endLine}} ';
      const text = formatLineRef(tpl, relPath, absPath, startLine, endLine);
      const bucket = byPayload.get(text) ?? [];
      if (p.ptyId) bucket.push(p.ptyId);
      byPayload.set(text, bucket);
      get().markPaneUserInput(p.id);
    }
    for (const [text, ptyIds] of byPayload.entries()) {
      const bytes = encoder.encode(text);
      if (ptyIds.length === 1 && ptyIds[0]) {
        void ptyWrite(ptyIds[0], bytes);
      } else if (ptyIds.length > 1) {
        void ptyWriteBatch(ptyIds, bytes);
      }
    }
    if (target !== 'all' && target !== 'active' && targetPanes[0]) {
      get().focusPane(targetPanes[0].id);
    }
    return targetPanes.length;
  },

  injectSnippetToTarget: (target, relPath, startLine, endLine, code, includeRemoteSsh = false) => {
    const formatted = formatCodeSnippet(relPath, startLine, endLine, code);
    if (target === 'active' && useDraftStore.getState().open) {
      useDraftStore.getState().insertIntoDraft(formatted);
      return 1;
    }
    const activeTab = get().tabs.find((t) => t.id === get().activeTabId);
    if (!activeTab) return 0;
    const panesMap = get().panes;
    const candidateIds =
      target === 'all'
        ? collectLeafPaneIds(activeTab.root)
        : target === 'active'
          ? [activeTab.focusedPaneId]
          : [target];
    const targetPanes = candidateIds
      .map((id) => panesMap[id])
      .filter(
        (p): p is PaneModel =>
          Boolean(p && p.mode === 'terminal' && p.ptyId) &&
          (target !== 'all' || includeRemoteSsh || !isRemoteSshPane(p)),
      );
    if (targetPanes.length === 0) return 0;

    const bytes = encoder.encode(wrapBracketedPaste(formatted));
    const ptyIds = targetPanes.map((p) => p.ptyId).filter((id): id is string => Boolean(id));
    for (const p of targetPanes) get().markPaneUserInput(p.id);
    if (ptyIds.length === 1 && ptyIds[0]) {
      void ptyWrite(ptyIds[0], bytes);
    } else if (ptyIds.length > 1) {
      void ptyWriteBatch(ptyIds, bytes);
    }
    if (target !== 'all' && target !== 'active' && targetPanes[0]) {
      get().focusPane(targetPanes[0].id);
    }
    return targetPanes.length;
  },

  countActiveTabBroadcastTargets: () => {
    const activeTab = get().tabs.find((t) => t.id === get().activeTabId);
    if (!activeTab) return { localRunning: 0, remoteSshRunning: 0 };
    const panes = get().panes;
    let localRunning = 0;
    let remoteSshRunning = 0;
    for (const id of collectLeafPaneIds(activeTab.root)) {
      const p = panes[id];
      if (p?.mode === 'terminal' && p.ptyId) {
        if (isRemoteSshPane(p)) remoteSshRunning += 1;
        else localRunning += 1;
      }
    }
    return { localRunning, remoteSshRunning };
  },

  sendBracketedTextToActivePane: (text) => {
    const activeTab = get().tabs.find((t) => t.id === get().activeTabId);
    const pane = activeTab ? get().panes[activeTab.focusedPaneId] : undefined;
    if (!pane?.ptyId || pane.mode !== 'terminal') return false;
    void ptyWrite(pane.ptyId, encoder.encode(wrapBracketedPaste(text)));
    const cleanHint = text.replace(/\s+/g, ' ').trim().slice(0, 80);
    if (cleanHint) {
      set((s) => {
        const cur = s.panes[pane.id];
        return cur
          ? { panes: { ...s.panes, [pane.id]: { ...cur, pendingPromptHint: cleanHint } } }
          : s;
      });
    }
    get().markPaneUserInput(pane.id);
    return true;
  },

  writeRawToActivePane: (text) => {
    const activeTab = get().tabs.find((t) => t.id === get().activeTabId);
    const pane = activeTab ? get().panes[activeTab.focusedPaneId] : undefined;
    if (!pane?.ptyId || pane.mode !== 'terminal') return false;
    get().markPaneUserInput(pane.id, text.includes('\r') || text.includes('\n'));
    void ptyWrite(pane.ptyId, encoder.encode(text));
    return true;
  },

  cdActivePaneToDir: (dirPath) => {
    const clean = dirPath.trim();
    if (!clean || /[\r\n\0]/.test(clean)) return false;
    const activeTab = get().tabs.find((t) => t.id === get().activeTabId);
    const pane = activeTab ? get().panes[activeTab.focusedPaneId] : undefined;
    if (!pane?.ptyId || pane.mode !== 'terminal') return false;
    const quoted = `'${clean.replace(/'/g, `'\\''`)}'`;
    get().markPaneUserInput(pane.id, true);
    void ptyWrite(pane.ptyId, encoder.encode(`cd ${quoted}\r`));
    focusPaneDomSync(pane.id);
    return true;
  },

  broadcastBracketedTextToActiveTab: (text, includeRemoteSsh = false) => {
    const activeTab = get().tabs.find((t) => t.id === get().activeTabId);
    if (!activeTab) return 0;
    const panes = get().panes;
    const ptyIds: string[] = [];
    const hitPaneIds: string[] = [];
    for (const id of collectLeafPaneIds(activeTab.root)) {
      const p = panes[id];
      if (p?.mode === 'terminal' && p.ptyId && (includeRemoteSsh || !isRemoteSshPane(p))) {
        ptyIds.push(p.ptyId);
        hitPaneIds.push(p.id);
        get().markPaneUserInput(p.id);
      }
    }
    if (ptyIds.length === 0) return 0;
    const cleanHint = text.replace(/\s+/g, ' ').trim().slice(0, 80);
    if (cleanHint) {
      set((s) => {
        const nextPanes = { ...s.panes };
        for (const pid of hitPaneIds) {
          const cur = nextPanes[pid];
          if (cur) nextPanes[pid] = { ...cur, pendingPromptHint: cleanHint };
        }
        return { panes: nextPanes };
      });
    }
    void ptyWriteBatch(ptyIds, encoder.encode(wrapBracketedPaste(text)));
    return ptyIds.length;
  },

  injectDraftToTarget: (target, text, includeRemoteSsh = false) => {
    if (target === 'all') {
      return get().broadcastBracketedTextToActiveTab(text, includeRemoteSsh);
    }
    if (target === 'active') {
      return get().sendBracketedTextToActivePane(text) ? 1 : 0;
    }
    const pane = get().panes[target];
    if (pane?.mode === 'terminal' && pane.ptyId) {
      void ptyWrite(pane.ptyId, encoder.encode(wrapBracketedPaste(text)));
      const cleanHint = text.replace(/\s+/g, ' ').trim().slice(0, 80);
      if (cleanHint) {
        set((s) => {
          const cur = s.panes[target];
          return cur
            ? { panes: { ...s.panes, [target]: { ...cur, pendingPromptHint: cleanHint } } }
            : s;
        });
      }
      get().markPaneUserInput(pane.id);
      return 1;
    }
    return 0;
  },

  diagnoseFailedCommand: (sourcePaneId, command, exitCode, output, cwd) => {
    const { tabs, activeTabId, panes } = get();
    const prompt = formatFailedCommandDiagnostic({
      command,
      exitCode,
      cwd,
      output,
      locale: useI18nStore.getState().resolvedLocale,
    });
    const isLiveAiAgent = (pane: PaneModel | undefined): pane is PaneModel =>
      Boolean(
        pane &&
          pane.id !== sourcePaneId &&
          pane.mode === 'terminal' &&
          pane.ptyId &&
          pane.status !== 'exited' &&
          pane.launchSpec?.command,
      );

    const activeTab = tabs.find((t) => t.id === activeTabId);
    const orderedTabs = activeTab
      ? [activeTab, ...tabs.filter((t) => t.id !== activeTab.id)]
      : tabs;

    for (const tab of orderedTabs) {
      for (const id of collectLeafPaneIds(tab.root)) {
        const candidate = panes[id];
        if (isLiveAiAgent(candidate) && candidate.ptyId) {
          void ptyWrite(candidate.ptyId, encoder.encode(wrapBracketedPaste(prompt)));
          get().markPaneUserInput(candidate.id);
          if (tab.id !== activeTabId) get().selectTab(tab.id);
          get().focusPane(candidate.id);
          showToast(translate()('toast.diagnosticFed', { target: candidate.title }), 'info');
          return 'sent';
        }
      }
    }

    useDraftStore.getState().openDraft(prompt);
    showToast(translate()('toast.diagnosticToDraft'), 'info');
    return 'draft';
  },
}));
