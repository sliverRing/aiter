import { create } from 'zustand';

import type {
  DbEnvTag,
  DbFilterCondition,
  DbSortSpec,
  FileReadResult,
  GitDiffResult,
  GitDiffScope,
  GitHunkAction,
  HotExitState,
  PeekDetachedClosedEvent,
  PeekViewMode,
} from '@/core/contracts/generated';
import { formatAppError, translate } from '@/core/i18n';
import {
  fsFormatFile,
  fsReadFileChunk,
  fsWriteFile,
  gitApplyHunk,
  gitCommitDiff,
  gitDiscardFile,
  historyHotExitLoad,
  normalizeIpcError,
  windowDetachPeek,
} from '@/core/ipc';
import { showToast } from '@/core/toast';
import { useTreeStore } from '@/features/sidebar';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import {
  type DetachedPeekSnapshot,
  type FloatingRect,
  type PeekDockSide,
  type PeekPresentation,
  resolveReattachPlan,
} from './detachHelpers';
import { lspClient } from './lspClient';
import { LARGE_FILE_CHUNK_BYTES, loadPeekPayload, toLargeFileChunkState } from './peekLoader';
import { isBinaryImagePath } from './previewHelpers';
import {
  type ClosedGlassTab,
  type DbGlassTabKind,
  type DbGlassTabMeta,
  EMPTY_ACTIVE_MIRROR,
  type GlassTabState,
  type LargeFileChunkState,
  type PeekDiffLayout,
  basenameOfPath,
  buildHotExitSnapshot,
  forwardDbMetaToWorkbench,
  syncActiveTabMirror,
  updateTabById,
} from './tabHelpers';

export interface OpenDbTabRequest {
  kind: DbGlassTabKind;
  title: string;
  connectionId: string;
  schemaName?: string | null | undefined;
  tableName?: string | null | undefined;
  draftSql?: string | undefined;
  initialFilters?: DbFilterCondition[] | undefined;
  initialSort?: DbSortSpec | null | undefined;
  envTag?: DbEnvTag | undefined;
  forceNew?: boolean | undefined;
}

export type { FloatingRect, GlassTabKind, PeekDockSide, PeekPresentation } from './detachHelpers';
export type { GlassTabState, PeekDiffLayout };

export interface PeekSelection {
  startLine: number;
  endLine: number;
  text: string;
  top: number;
  left: number;
}

export interface OpenPeekOptions {
  mode?: PeekViewMode | undefined;
  diffScope?: GitDiffScope | undefined;
  line?: number | null | undefined;
  force?: boolean | undefined;
  projectRoot?: string | undefined;
}

let tabSeq = 0;
let resetGeneration = 0;
const tabLoadSeqs = new Map<string, number>();

function nextLoadSeq(tabId: string): number {
  const next = (tabLoadSeqs.get(tabId) ?? 0) + 1;
  tabLoadSeqs.set(tabId, next);
  return next;
}

interface PeekState {
  projectRoot: string | null;
  isOpen: boolean;
  detachedWindowLabel: string | null;
  detachedSnapshot: DetachedPeekSnapshot | null;
  presentation: PeekPresentation;
  lastCompactPresentation: 'overlay' | 'pinned';
  dockSide: PeekDockSide;
  pinnedWidth: number;
  pinnedHeight: number;
  floatingRect: FloatingRect | null;
  wordWrap: boolean;
  formatting: boolean;
  tabs: GlassTabState[];
  activeTabId: string | null;
  secondaryTabId: string | null;
  markdownSplit: boolean;
  closedTabs: ClosedGlassTab[];
  relPath: string | null;
  viewMode: PeekViewMode;
  diffLayout: PeekDiffLayout;
  diffScope: GitDiffScope;
  commitHash: string | null;
  commitShortHash: string | null;
  targetLine: number | null;
  jumpNonce: number;
  loading: boolean;
  saving: boolean;
  error: string | null;
  fileData: FileReadResult | null;
  diffData: GitDiffResult | null;
  draftContent: string;
  savedContent: string;
  isDirty: boolean;
  diskChangedWhileDirty: boolean;
  chunkState: LargeFileChunkState | null;
  activeSelection: PeekSelection | null;
  openFile: (relPath: string, opts?: OpenPeekOptions) => Promise<void>;
  openCommitDiff: (commitHash: string, shortHash: string, relPath: string) => Promise<void>;
  openDbTab: (req: OpenDbTabRequest) => string;
  updateDbTabMeta: (tabId: string, patch: Partial<DbGlassTabMeta>) => void;
  selectTab: (tabId: string) => void;
  selectTabByIndex: (oneBased: number) => void;
  reorderTab: (fromTabId: string, toTabId: string) => void;
  closeTab: (tabId: string, force?: boolean) => void;
  reopenLastClosedTab: () => Promise<boolean>;
  setViewMode: (mode: PeekViewMode, tabId?: string) => Promise<void>;
  setDiffLayout: (layout: PeekDiffLayout, tabId?: string) => void;
  setDiffScope: (scope: GitDiffScope, tabId?: string) => Promise<void>;
  applyDiffHunk: (patch: string, action: GitHunkAction, tabId?: string) => Promise<void>;
  togglePinned: () => void;
  setDockSide: (side: PeekDockSide) => void;
  setFloatingMode: () => void;
  toggleExpanded: () => void;
  collapseExpandedOrClose: () => void;
  toggleSplitCompare: () => void;
  setSecondaryTab: (tabId: string | null) => void;
  swapSplitTabs: () => void;
  toggleMarkdownSplit: () => void;
  setPinnedWidth: (width: number) => void;
  setPinnedHeight: (height: number) => void;
  setFloatingRect: (rect: FloatingRect | null) => void;
  takeAllTabsForSplit: () => {
    projectRoot: string;
    tabs: GlassTabState[];
    activeTabId: string | null;
  } | null;
  takeSingleTabForSplit: (tabId: string) => {
    projectRoot: string;
    tab: GlassTabState;
  } | null;
  adoptTabsFromSplit: (
    projectRoot: string,
    tabs: GlassTabState[],
    activeTabId: string | null,
  ) => void;
  toggleWordWrap: () => void;
  formatActiveFile: (tabId?: string) => Promise<void>;
  updateDraft: (content: string) => void;
  updateTabDraft: (tabId: string, content: string) => void;
  saveFile: () => Promise<boolean>;
  saveTabById: (tabId: string) => Promise<boolean>;
  loadFileChunk: (tabId: string, direction: 'head' | 'prev' | 'next' | 'tail') => Promise<void>;
  toggleTailFollow: (tabId: string) => Promise<void>;
  refreshTailTab: (tabId: string) => Promise<void>;
  discardCurrentFile: (tabId?: string) => Promise<void>;
  reloadFromDisk: (tabId?: string) => Promise<void>;
  dismissDiskConflict: (tabId?: string) => void;
  handleFsChanged: (modified: readonly string[], removed: readonly string[]) => Promise<void>;
  handleFileDiscarded: (relPath: string) => Promise<void>;
  setActiveSelection: (selection: PeekSelection | null) => void;
  detachToWindow: (force?: boolean) => Promise<void>;
  handleDetachedClosed: (event: PeekDetachedClosedEvent) => Promise<void>;
  buildHotExitState: () => HotExitState;
  hydrateFromHotExitState: (
    projectRoot: string,
    saved: HotExitState,
    opts?: { open?: boolean; forcePresentation?: PeekPresentation },
  ) => Promise<void>;
  restoreHotExit: (projectRoot: string) => Promise<void>;
  close: (force?: boolean) => void;
  reset: () => void;
}

export const usePeekStore = create<PeekState>((set, get) => ({
  projectRoot: null,
  isOpen: false,
  detachedWindowLabel: null,
  detachedSnapshot: null,
  presentation: 'overlay',
  lastCompactPresentation: 'overlay',
  dockSide: 'right',
  pinnedWidth: 520,
  pinnedHeight: 340,
  floatingRect: null,
  wordWrap: false,
  formatting: false,
  tabs: [],
  activeTabId: null,
  secondaryTabId: null,
  markdownSplit: false,
  closedTabs: [],
  ...EMPTY_ACTIVE_MIRROR,
  activeSelection: null,

  openFile: async (relPath, opts) => {
    const state = get();
    const root = opts?.projectRoot ?? state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    if (!root) return;

    const existingSameProject =
      state.projectRoot === root
        ? state.tabs.find((t) => t.relPath === relPath && t.commitHash === null)
        : undefined;
    const requestedMode =
      opts?.mode ??
      (existingSameProject
        ? existingSameProject.viewMode
        : state.detachedWindowLabel && state.detachedSnapshot?.relPath === relPath
          ? state.detachedSnapshot.viewMode
          : isBinaryImagePath(relPath)
            ? 'preview'
            : 'code');
    const requestedScope: GitDiffScope =
      opts?.diffScope ?? existingSameProject?.diffScope ?? 'head';
    const requestedLine = opts?.line ?? null;

    if (state.detachedWindowLabel && !opts?.force) {
      const sourceWindowLabel = useWorkspaceStore.getState().windowLabel;
      const nextLabel = await windowDetachPeek(
        root,
        relPath,
        requestedMode,
        requestedLine,
        sourceWindowLabel,
        null,
      );
      set((s) => ({
        isOpen: false,
        detachedWindowLabel: nextLabel,
        detachedSnapshot: {
          projectRoot: root,
          relPath,
          viewMode: requestedMode,
          targetLine: requestedLine,
          presentation: s.detachedSnapshot?.presentation ?? s.lastCompactPresentation,
        },
      }));
      return;
    }

    if (existingSameProject) {
      const scopeChanged =
        requestedMode === 'diff' && requestedScope !== existingSameProject.diffScope;
      const nextTabs =
        requestedLine !== null || scopeChanged
          ? updateTabById(state.tabs, existingSameProject.id, (t) => ({
              ...t,
              diffScope: scopeChanged ? requestedScope : t.diffScope,
              targetLine: requestedLine ?? t.targetLine,
              jumpNonce: requestedLine !== null ? t.jumpNonce + 1 : t.jumpNonce,
            }))
          : state.tabs;
      set({
        projectRoot: root,
        isOpen: true,
        tabs: nextTabs,
        activeTabId: existingSameProject.id,
        activeSelection: null,
        ...syncActiveTabMirror(nextTabs, existingSameProject.id),
      });
      if (requestedMode !== existingSameProject.viewMode) {
        await get().setViewMode(requestedMode);
      } else if (scopeChanged) {
        await get().setDiffScope(requestedScope);
      }
      return;
    }

    const baseTabs = state.projectRoot === root ? state.tabs : [];
    const newId = `glass-tab-${++tabSeq}`;
    const newTab: GlassTabState = {
      id: newId,
      kind: requestedMode === 'diff' ? 'diff' : requestedMode === 'preview' ? 'preview' : 'code',
      title: basenameOfPath(relPath),
      relPath,
      viewMode: requestedMode,
      diffLayout: 'unified',
      diffScope: requestedScope,
      commitHash: null,
      commitShortHash: null,
      targetLine: requestedLine,
      jumpNonce: requestedLine !== null ? 1 : 0,
      loading: true,
      saving: false,
      error: null,
      fileData: null,
      diffData: null,
      draftContent: '',
      savedContent: '',
      isDirty: false,
      diskChangedWhileDirty: false,
      chunkState: null,
    };
    const nextTabs = [...baseTabs, newTab];
    const seq = nextLoadSeq(newId);
    const gen = resetGeneration;
    set({
      projectRoot: root,
      isOpen: true,
      tabs: nextTabs,
      activeTabId: newId,
      activeSelection: null,
      ...syncActiveTabMirror(nextTabs, newId),
    });

    try {
      const loaded = await loadPeekPayload(root, relPath, requestedMode, requestedScope);
      if (resetGeneration !== gen || tabLoadSeqs.get(newId) !== seq) return;
      set((s) => {
        if (!s.tabs.some((t) => t.id === newId)) return s;
        const updated = updateTabById(s.tabs, newId, {
          loading: false,
          error: null,
          fileData: loaded.fileData,
          diffData: loaded.diffData,
          draftContent: loaded.content,
          savedContent: loaded.content,
          isDirty: false,
          diskChangedWhileDirty: false,
          chunkState: loaded.chunkState,
        });
        return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
      });
    } catch (err: unknown) {
      if (resetGeneration !== gen || tabLoadSeqs.get(newId) !== seq) return;
      const errMsg = formatAppError(normalizeIpcError(err), translate());
      set((s) => {
        if (!s.tabs.some((t) => t.id === newId)) return s;
        const updated = updateTabById(s.tabs, newId, { loading: false, error: errMsg });
        return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
      });
    }
  },

  openCommitDiff: async (commitHash, shortHash, relPath) => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    if (!root) return;

    const existing =
      state.projectRoot === root
        ? state.tabs.find((t) => t.relPath === relPath && t.commitHash === commitHash)
        : undefined;
    if (existing) {
      set({
        projectRoot: root,
        isOpen: true,
        activeTabId: existing.id,
        activeSelection: null,
        ...syncActiveTabMirror(state.tabs, existing.id),
      });
      return;
    }

    const baseTabs = state.projectRoot === root ? state.tabs : [];
    const newId = `glass-tab-${++tabSeq}`;
    const newTab: GlassTabState = {
      id: newId,
      kind: 'diff',
      title: `${basenameOfPath(relPath)} (${shortHash})`,
      relPath,
      viewMode: 'diff',
      diffLayout: 'unified',
      diffScope: 'head',
      commitHash,
      commitShortHash: shortHash,
      targetLine: null,
      jumpNonce: 0,
      loading: true,
      saving: false,
      error: null,
      fileData: null,
      diffData: null,
      draftContent: '',
      savedContent: '',
      isDirty: false,
      diskChangedWhileDirty: false,
      chunkState: null,
    };
    const nextTabs = [...baseTabs, newTab];
    const seq = nextLoadSeq(newId);
    const gen = resetGeneration;
    set({
      projectRoot: root,
      isOpen: true,
      tabs: nextTabs,
      activeTabId: newId,
      activeSelection: null,
      ...syncActiveTabMirror(nextTabs, newId),
    });

    try {
      const diffData = await gitCommitDiff(root, commitHash, relPath);
      if (resetGeneration !== gen || tabLoadSeqs.get(newId) !== seq) return;
      set((s) => {
        if (!s.tabs.some((t) => t.id === newId)) return s;
        const updated = updateTabById(s.tabs, newId, {
          loading: false,
          error: null,
          diffData,
          draftContent: diffData.modifiedContent,
          savedContent: diffData.modifiedContent,
        });
        return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
      });
    } catch (err: unknown) {
      if (resetGeneration !== gen || tabLoadSeqs.get(newId) !== seq) return;
      const errMsg = formatAppError(normalizeIpcError(err), translate());
      set((s) => {
        if (!s.tabs.some((t) => t.id === newId)) return s;
        const updated = updateTabById(s.tabs, newId, { loading: false, error: errMsg });
        return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
      });
    }
  },

  openDbTab: (req) => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot ?? 'scratch';
    const key =
      req.kind === 'db-console' && req.forceNew
        ? `db:${req.connectionId}:${req.kind}:${++tabSeq}`
        : `db:${req.connectionId}:${req.kind}:${req.schemaName ?? ''}:${req.tableName ?? 'default'}`;

    const existing =
      !req.forceNew && state.projectRoot === root
        ? state.tabs.find((t) => t.relPath === key)
        : undefined;

    if (existing) {
      const nextTabs =
        req.initialFilters !== undefined ||
        req.initialSort !== undefined ||
        req.draftSql !== undefined
          ? updateTabById(state.tabs, existing.id, (t) => ({
              ...t,
              dbMeta: {
                connectionId: req.connectionId,
                schemaName: req.schemaName ?? t.dbMeta?.schemaName ?? null,
                tableName: req.tableName ?? t.dbMeta?.tableName ?? null,
                draftSql: req.draftSql ?? t.dbMeta?.draftSql ?? '',
                initialFilters: req.initialFilters ?? t.dbMeta?.initialFilters,
                initialSort:
                  req.initialSort !== undefined ? req.initialSort : t.dbMeta?.initialSort,
                envTag: req.envTag ?? t.dbMeta?.envTag,
              },
            }))
          : state.tabs;
      const pres: PeekPresentation = state.presentation === 'pinned' ? 'pinned' : 'expanded';
      set({
        projectRoot: root,
        isOpen: true,
        presentation: pres,
        tabs: nextTabs,
        activeTabId: existing.id,
        activeSelection: null,
        ...syncActiveTabMirror(nextTabs, existing.id),
      });
      return existing.id;
    }

    const baseTabs = state.projectRoot === root ? state.tabs : [];
    const newId = `glass-tab-${++tabSeq}`;
    const newTab: GlassTabState = {
      id: newId,
      kind: req.kind,
      title: req.title,
      relPath: key,
      viewMode: 'code',
      diffLayout: 'unified',
      diffScope: 'head',
      commitHash: null,
      commitShortHash: null,
      targetLine: null,
      jumpNonce: 0,
      loading: false,
      saving: false,
      error: null,
      fileData: null,
      diffData: null,
      draftContent: '',
      savedContent: '',
      isDirty: false,
      diskChangedWhileDirty: false,
      chunkState: null,
      dbMeta: {
        connectionId: req.connectionId,
        schemaName: req.schemaName ?? null,
        tableName: req.tableName ?? null,
        draftSql: req.draftSql ?? '',
        initialFilters: req.initialFilters,
        initialSort: req.initialSort,
        envTag: req.envTag,
      },
    };
    const nextTabs = [...baseTabs, newTab];
    const pres: PeekPresentation = state.presentation === 'pinned' ? 'pinned' : 'expanded';
    set({
      projectRoot: root,
      isOpen: true,
      presentation: pres,
      lastCompactPresentation: state.presentation === 'pinned' ? 'pinned' : 'overlay',
      tabs: nextTabs,
      activeTabId: newId,
      activeSelection: null,
      ...syncActiveTabMirror(nextTabs, newId),
    });
    return newId;
  },

  updateDbTabMeta: (tabId, patch) => {
    if (!get().tabs.some((t) => t.id === tabId)) {
      forwardDbMetaToWorkbench(tabId, patch);
      return;
    }
    set((s) => {
      const updated = updateTabById(s.tabs, tabId, (t) =>
        t.dbMeta ? { ...t, dbMeta: { ...t.dbMeta, ...patch } } : t,
      );
      return { tabs: updated };
    });
  },

  selectTab: (tabId) =>
    set((s) => {
      if (!s.tabs.some((t) => t.id === tabId) || s.activeTabId === tabId) return s;
      const nextSecondary = s.secondaryTabId === tabId ? s.activeTabId : s.secondaryTabId;
      return {
        activeTabId: tabId,
        secondaryTabId: nextSecondary,
        activeSelection: null,
        ...syncActiveTabMirror(s.tabs, tabId),
      };
    }),

  selectTabByIndex: (oneBased) => {
    const target = get().tabs[oneBased - 1];
    if (target) get().selectTab(target.id);
  },

  reorderTab: (fromTabId, toTabId) =>
    set((s) => {
      if (fromTabId === toTabId) return s;
      const fromIdx = s.tabs.findIndex((t) => t.id === fromTabId);
      const toIdx = s.tabs.findIndex((t) => t.id === toTabId);
      if (fromIdx === -1 || toIdx === -1) return s;
      const next = [...s.tabs];
      const [moved] = next.splice(fromIdx, 1);
      if (!moved) return s;
      next.splice(toIdx, 0, moved);
      return { tabs: next };
    }),

  closeTab: (tabId, force = false) => {
    const state = get();
    const idx = state.tabs.findIndex((t) => t.id === tabId);
    const target = idx >= 0 ? state.tabs[idx] : undefined;
    if (!target) return;
    if (target.isDirty && !force) {
      const t = translate();
      useWorkspaceStore.getState().requestConfirm({
        title: t('peek.unsavedTitle'),
        body: t('peek.unsavedCloseBody', { path: target.relPath }),
        confirmLabel: t('confirm.dontSaveAction'),
        onConfirm: () => get().closeTab(tabId, true),
      });
      return;
    }
    const nextClosed = [
      ...state.closedTabs,
      { relPath: target.relPath, viewMode: target.viewMode, targetLine: target.targetLine },
    ].slice(-15);
    const remaining = state.tabs.filter((t) => t.id !== tabId);
    if (state.projectRoot && target.commitHash === null) {
      lspClient.closeDocument(state.projectRoot, target.relPath);
    }
    if (remaining.length === 0) {
      set({
        isOpen: false,
        tabs: [],
        activeTabId: null,
        secondaryTabId: null,
        closedTabs: nextClosed,
        activeSelection: null,
        ...EMPTY_ACTIVE_MIRROR,
      });
      return;
    }
    const nextActiveId =
      state.activeTabId === tabId
        ? (remaining[Math.min(idx, remaining.length - 1)]?.id ?? remaining[0]?.id ?? null)
        : state.activeTabId;
    const nextSecondaryId =
      state.secondaryTabId === tabId || state.secondaryTabId === nextActiveId
        ? null
        : state.secondaryTabId;
    set({
      tabs: remaining,
      activeTabId: nextActiveId,
      secondaryTabId: nextSecondaryId,
      closedTabs: nextClosed,
      activeSelection: null,
      ...syncActiveTabMirror(remaining, nextActiveId),
    });
  },

  reopenLastClosedTab: async () => {
    const { closedTabs } = get();
    const last = closedTabs[closedTabs.length - 1];
    if (!last) return false;
    set({ closedTabs: closedTabs.slice(0, -1) });
    await get().openFile(last.relPath, { mode: last.viewMode, line: last.targetLine });
    return true;
  },

  setViewMode: async (mode, tabId) => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    const targetId = tabId ?? state.activeTabId;
    const tab = state.tabs.find((t) => t.id === targetId);
    if (!root || !tab) return;
    if (
      mode === tab.viewMode &&
      (mode === 'preview'
        ? isBinaryImagePath(tab.relPath) || tab.fileData !== null
        : mode === 'code'
          ? tab.fileData !== null
          : tab.diffData !== null)
    ) {
      return;
    }

    const seq = nextLoadSeq(tab.id);
    const gen = resetGeneration;
    set((s) => {
      const updated = updateTabById(s.tabs, tab.id, {
        viewMode: mode,
        kind: mode === 'diff' ? 'diff' : mode === 'preview' ? 'preview' : 'code',
        loading: true,
        error: null,
      });
      return {
        tabs: updated,
        activeSelection: null,
        ...syncActiveTabMirror(updated, s.activeTabId),
      };
    });
    try {
      const loaded = await loadPeekPayload(root, tab.relPath, mode, tab.diffScope);
      if (resetGeneration !== gen || tabLoadSeqs.get(tab.id) !== seq) return;
      set((s) => {
        if (!s.tabs.some((t) => t.id === tab.id)) return s;
        const updated = updateTabById(s.tabs, tab.id, (curr) => ({
          ...curr,
          loading: false,
          fileData: loaded.fileData ?? curr.fileData,
          diffData: loaded.diffData ?? curr.diffData,
          draftContent: curr.isDirty ? curr.draftContent : loaded.content,
          savedContent: curr.isDirty ? curr.savedContent : loaded.content,
          chunkState: mode === 'code' ? loaded.chunkState : null,
        }));
        return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
      });
    } catch (err: unknown) {
      if (resetGeneration !== gen || tabLoadSeqs.get(tab.id) !== seq) return;
      const errMsg = formatAppError(normalizeIpcError(err), translate());
      set((s) => {
        const updated = updateTabById(s.tabs, tab.id, { loading: false, error: errMsg });
        return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
      });
    }
  },

  setDiffLayout: (diffLayout, tabId) =>
    set((s) => {
      const targetId = tabId ?? s.activeTabId;
      if (!targetId) return { diffLayout };
      const updated = updateTabById(s.tabs, targetId, { diffLayout });
      return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
    }),

  setDiffScope: async (scope, tabId) => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    const targetId = tabId ?? state.activeTabId;
    const tab = state.tabs.find((t) => t.id === targetId);
    if (!root || !tab || tab.commitHash !== null) return;
    const seq = nextLoadSeq(tab.id);
    const gen = resetGeneration;
    set((s) => {
      const updated = updateTabById(s.tabs, tab.id, {
        viewMode: 'diff',
        kind: 'diff',
        diffScope: scope,
        loading: true,
        error: null,
      });
      return {
        tabs: updated,
        activeSelection: null,
        ...syncActiveTabMirror(updated, s.activeTabId),
      };
    });
    try {
      const loaded = await loadPeekPayload(root, tab.relPath, 'diff', scope);
      if (resetGeneration !== gen || tabLoadSeqs.get(tab.id) !== seq) return;
      set((s) => {
        if (!s.tabs.some((t) => t.id === tab.id)) return s;
        const updated = updateTabById(s.tabs, tab.id, {
          loading: false,
          diffData: loaded.diffData,
          draftContent: loaded.content,
          savedContent: loaded.content,
        });
        return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
      });
    } catch (err: unknown) {
      if (resetGeneration !== gen || tabLoadSeqs.get(tab.id) !== seq) return;
      const errMsg = formatAppError(normalizeIpcError(err), translate());
      set((s) => {
        const updated = updateTabById(s.tabs, tab.id, { loading: false, error: errMsg });
        return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
      });
    }
  },

  applyDiffHunk: async (patch, action, tabId) => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    const targetId = tabId ?? state.activeTabId;
    const tab = state.tabs.find((t) => t.id === targetId);
    if (!root || !tab || tab.commitHash !== null) return;
    await gitApplyHunk(root, tab.relPath, patch, action);
    const t = translate();
    const msgKey =
      action === 'stage'
        ? 'peek.hunkStagedToast'
        : action === 'unstage'
          ? 'peek.hunkUnstagedToast'
          : 'peek.hunkDiscardedToast';
    showToast(t(msgKey), 'info');
    void useTreeStore.getState().refreshGitStatus();
    if (action === 'discard') {
      void useTreeStore.getState().refreshAllExpanded();
    }
    await get().reloadFromDisk(tab.id);
  },

  togglePinned: () =>
    set((s) => {
      const next = s.presentation === 'pinned' ? 'overlay' : 'pinned';
      return {
        presentation: next,
        lastCompactPresentation: next,
        ...(next === 'pinned' ? { floatingRect: null } : {}),
      };
    }),

  setDockSide: (dockSide) =>
    set({
      dockSide,
      presentation: 'pinned',
      lastCompactPresentation: 'pinned',
      floatingRect: null,
    }),

  setFloatingMode: () =>
    set({
      presentation: 'overlay',
      lastCompactPresentation: 'overlay',
    }),

  toggleExpanded: () =>
    set((s) => {
      if (s.presentation === 'expanded') {
        return { presentation: s.lastCompactPresentation };
      }
      const compact = s.presentation === 'pinned' ? 'pinned' : 'overlay';
      return { presentation: 'expanded', lastCompactPresentation: compact };
    }),

  collapseExpandedOrClose: () => {
    const state = get();
    if (state.presentation !== 'expanded') {
      state.close();
      return;
    }
    if (state.lastCompactPresentation === 'pinned') {
      set({ presentation: 'pinned', secondaryTabId: null });
    } else {
      set({ presentation: 'overlay', secondaryTabId: null });
      get().close();
    }
  },

  toggleSplitCompare: () => {
    const state = get();
    if (state.secondaryTabId && state.presentation === 'expanded') {
      set({ secondaryTabId: null });
      return;
    }
    const candidate = state.tabs.find((t) => t.id !== state.activeTabId);
    if (!candidate) {
      showToast(translate()('peek.splitCompareNeedTwoTabs'), 'info');
      return;
    }
    const compact =
      state.presentation === 'expanded'
        ? state.lastCompactPresentation
        : state.presentation === 'pinned'
          ? 'pinned'
          : 'overlay';
    set({
      presentation: 'expanded',
      lastCompactPresentation: compact,
      secondaryTabId: candidate.id,
    });
  },

  setSecondaryTab: (tabId) =>
    set((s) => {
      if (!tabId) return { secondaryTabId: null };
      if (!s.tabs.some((t) => t.id === tabId)) return s;
      if (tabId === s.activeTabId) {
        if (!s.secondaryTabId || !s.tabs.some((t) => t.id === s.secondaryTabId)) return s;
        const nextActive = s.secondaryTabId;
        return {
          activeTabId: nextActive,
          secondaryTabId: s.activeTabId,
          ...syncActiveTabMirror(s.tabs, nextActive),
        };
      }
      return { secondaryTabId: tabId };
    }),

  swapSplitTabs: () =>
    set((s) => {
      if (!s.activeTabId || !s.secondaryTabId) return s;
      if (!s.tabs.some((t) => t.id === s.secondaryTabId)) return s;
      const nextActive = s.secondaryTabId;
      return {
        activeTabId: nextActive,
        secondaryTabId: s.activeTabId,
        activeSelection: null,
        ...syncActiveTabMirror(s.tabs, nextActive),
      };
    }),

  toggleMarkdownSplit: () => set((s) => ({ markdownSplit: !s.markdownSplit })),

  setPinnedWidth: (width) => set({ pinnedWidth: Math.min(900, Math.max(320, Math.round(width))) }),

  setPinnedHeight: (height) =>
    set({ pinnedHeight: Math.min(720, Math.max(200, Math.round(height))) }),

  setFloatingRect: (floatingRect) => set({ floatingRect }),

  takeAllTabsForSplit: () => {
    const state = get();
    if (state.tabs.length === 0) return null;
    const projectRoot = state.projectRoot ?? useWorkspaceStore.getState().projectRoot ?? '';
    const tabs = state.tabs;
    const activeTabId = state.activeTabId;
    set({
      isOpen: false,
      tabs: [],
      activeTabId: null,
      secondaryTabId: null,
      floatingRect: null,
      activeSelection: null,
      ...EMPTY_ACTIVE_MIRROR,
    });
    return { projectRoot, tabs, activeTabId };
  },

  takeSingleTabForSplit: (tabId) => {
    const state = get();
    const target = state.tabs.find((t) => t.id === tabId);
    if (!target) return null;
    const projectRoot = state.projectRoot ?? useWorkspaceStore.getState().projectRoot ?? '';
    const idx = state.tabs.findIndex((t) => t.id === tabId);
    const remaining = state.tabs.filter((t) => t.id !== tabId);
    if (remaining.length === 0) {
      set({
        isOpen: false,
        tabs: [],
        activeTabId: null,
        secondaryTabId: null,
        floatingRect: null,
        activeSelection: null,
        ...EMPTY_ACTIVE_MIRROR,
      });
    } else {
      const nextActiveId =
        state.activeTabId === tabId
          ? (remaining[Math.min(idx, remaining.length - 1)]?.id ?? remaining[0]?.id ?? null)
          : state.activeTabId;
      const nextSecondaryId =
        state.secondaryTabId === tabId || state.secondaryTabId === nextActiveId
          ? null
          : state.secondaryTabId;
      set({
        tabs: remaining,
        activeTabId: nextActiveId,
        secondaryTabId: nextSecondaryId,
        activeSelection: null,
        ...syncActiveTabMirror(remaining, nextActiveId),
      });
    }
    return { projectRoot, tab: target };
  },

  adoptTabsFromSplit: (projectRoot, incomingTabs, incomingActiveTabId) => {
    if (incomingTabs.length === 0) return;
    set((s) => {
      const baseTabs = s.projectRoot === projectRoot || !s.projectRoot ? s.tabs : [];
      const merged = [...baseTabs];
      for (const tab of incomingTabs) {
        if (
          !merged.some((existing) => existing.id === tab.id || existing.relPath === tab.relPath)
        ) {
          merged.push(tab);
        }
      }
      const nextActive =
        (incomingActiveTabId && merged.some((t) => t.id === incomingActiveTabId)
          ? incomingActiveTabId
          : null) ??
        incomingTabs[0]?.id ??
        merged[0]?.id ??
        null;
      return {
        projectRoot: projectRoot || s.projectRoot,
        isOpen: true,
        presentation: 'overlay',
        lastCompactPresentation: 'overlay',
        tabs: merged,
        activeTabId: nextActive,
        secondaryTabId: null,
        activeSelection: null,
        ...syncActiveTabMirror(merged, nextActive),
      };
    });
  },

  toggleWordWrap: () => set((s) => ({ wordWrap: !s.wordWrap })),

  formatActiveFile: async (tabId) => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    const targetId = tabId ?? state.activeTabId;
    const tab = state.tabs.find((t) => t.id === targetId);
    if (
      !root ||
      !tab ||
      tab.loading ||
      state.formatting ||
      tab.fileData?.isBinary ||
      tab.fileData?.truncated ||
      isBinaryImagePath(tab.relPath)
    ) {
      return;
    }
    set({ formatting: true });
    try {
      const res = await fsFormatFile(root, tab.relPath, tab.draftContent);
      if (get().tabs.some((t) => t.id === tab.id)) {
        if (res.changed) {
          get().updateTabDraft(tab.id, res.formatted);
          showToast(translate()('peek.formattedToast', { formatter: res.formatter }), 'info');
        } else {
          showToast(
            translate()('peek.alreadyFormattedToast', { formatter: res.formatter }),
            'info',
          );
        }
      }
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
    } finally {
      set({ formatting: false });
    }
  },

  updateDraft: (content) => {
    const activeId = get().activeTabId;
    if (activeId) get().updateTabDraft(activeId, content);
  },

  updateTabDraft: (tabId, content) =>
    set((s) => {
      const updated = updateTabById(s.tabs, tabId, (t) => ({
        ...t,
        draftContent: content,
        isDirty: content !== t.savedContent,
      }));
      return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
    }),

  saveFile: async () => {
    const activeId = get().activeTabId;
    if (!activeId) return false;
    return get().saveTabById(activeId);
  },

  saveTabById: async (tabId) => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    const tab = state.tabs.find((t) => t.id === tabId);
    if (!root || !tab || tab.fileData?.isBinary || tab.fileData?.truncated) {
      return false;
    }
    set((s) => {
      const updated = updateTabById(s.tabs, tab.id, { saving: true });
      return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
    });

    let contentToSave = tab.draftContent;
    if (useSkinStore.getState().formatOnSave && !isBinaryImagePath(tab.relPath)) {
      try {
        const formatted = await fsFormatFile(root, tab.relPath, contentToSave);
        if (formatted.changed) {
          contentToSave = formatted.formatted;
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes('No local formatter found')) {
          showToast(
            translate()('peek.formatOnSaveFailedToast', {
              detail: formatAppError(normalizeIpcError(err), translate()),
            }),
            'error',
          );
        }
      }
    }

    try {
      await fsWriteFile(root, tab.relPath, contentToSave);
      set((s) => {
        const updated = updateTabById(s.tabs, tab.id, (curr) => ({
          ...curr,
          saving: false,
          draftContent: contentToSave,
          savedContent: contentToSave,
          isDirty: false,
          diskChangedWhileDirty: false,
          fileData: curr.fileData ? { ...curr.fileData, content: contentToSave } : null,
        }));
        return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
      });
      lspClient.saveDocument(root, tab.relPath);
      showToast(translate()('peek.savedToast', { path: tab.relPath }), 'info');
      void useTreeStore.getState().refreshGitStatus();
      return true;
    } catch (err: unknown) {
      set((s) => {
        const updated = updateTabById(s.tabs, tab.id, { saving: false });
        return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
      });
      showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
      return false;
    }
  },

  loadFileChunk: async (tabId, direction) => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    const tab = state.tabs.find((t) => t.id === tabId);
    if (!root || !tab?.chunkState) return;

    const current = tab.chunkState;
    const fromEnd = direction === 'tail';
    const offset =
      direction === 'head'
        ? 0
        : direction === 'prev'
          ? Math.max(0, current.startOffset - LARGE_FILE_CHUNK_BYTES)
          : direction === 'next'
            ? current.endOffset
            : undefined;
    const seq = nextLoadSeq(tab.id);
    const gen = resetGeneration;
    try {
      const chunk = await fsReadFileChunk(root, tab.relPath, {
        ...(offset !== undefined ? { offset } : {}),
        maxBytes: LARGE_FILE_CHUNK_BYTES,
        fromEnd,
      });
      if (resetGeneration !== gen || tabLoadSeqs.get(tab.id) !== seq) return;
      const tailLineCount = fromEnd ? Math.max(1, chunk.content.split('\n').length) : null;
      set((s) => {
        if (!s.tabs.some((t) => t.id === tab.id)) return s;
        const updated = updateTabById(s.tabs, tab.id, (curr) => ({
          ...curr,
          draftContent: chunk.content,
          savedContent: chunk.content,
          isDirty: false,
          chunkState: toLargeFileChunkState(
            chunk,
            fromEnd && (curr.chunkState?.tailFollow ?? false),
          ),
          targetLine: tailLineCount ?? 1,
          jumpNonce: curr.jumpNonce + 1,
        }));
        return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
      });
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
    }
  },

  toggleTailFollow: async (tabId) => {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab?.chunkState) return;
    const nextFollow = !tab.chunkState.tailFollow;
    set((s) => {
      const updated = updateTabById(s.tabs, tabId, (curr) =>
        curr.chunkState
          ? { ...curr, chunkState: { ...curr.chunkState, tailFollow: nextFollow } }
          : curr,
      );
      return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
    });
    if (nextFollow) {
      await get().loadFileChunk(tabId, 'tail');
    }
  },

  refreshTailTab: async (tabId) => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    const tab = state.tabs.find((t) => t.id === tabId);
    if (!root || !tab?.chunkState?.tailFollow) return;
    try {
      const chunk = await fsReadFileChunk(root, tab.relPath, {
        maxBytes: LARGE_FILE_CHUNK_BYTES,
        fromEnd: true,
      });
      if (chunk.byteSize === tab.chunkState.byteSize && chunk.content === tab.draftContent) {
        return;
      }
      const lineCount = Math.max(1, chunk.content.split('\n').length);
      set((s) => {
        if (!s.tabs.some((t) => t.id === tabId)) return s;
        const updated = updateTabById(s.tabs, tabId, (curr) => ({
          ...curr,
          draftContent: chunk.content,
          savedContent: chunk.content,
          isDirty: false,
          chunkState: toLargeFileChunkState(chunk, curr.chunkState?.tailFollow ?? true),
          targetLine: lineCount,
          jumpNonce: curr.jumpNonce + 1,
        }));
        return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
      });
    } catch {
      // Ignore transient log rotation / truncation reads while tailing
    }
  },

  discardCurrentFile: async (tabId) => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    const targetId = tabId ?? state.activeTabId;
    const tab = state.tabs.find((t) => t.id === targetId);
    const targetPath = tab?.relPath ?? state.relPath;
    if (!root || !targetPath) return;
    await gitDiscardFile(root, targetPath);
    showToast(translate()('peek.discardSuccess', { path: targetPath }), 'info');
    void useTreeStore.getState().refreshGitStatus();
    void useTreeStore.getState().refreshAllExpanded();
    await get().handleFileDiscarded(targetPath);
  },

  reloadFromDisk: async (tabId) => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    const targetId = tabId ?? state.activeTabId;
    const tab = state.tabs.find((t) => t.id === targetId);
    if (!root || !tab || tab.commitHash !== null) return;
    const seq = nextLoadSeq(tab.id);
    const gen = resetGeneration;
    const silent = tab.fileData !== null || tab.diffData !== null;
    set((s) => {
      const updated = updateTabById(s.tabs, tab.id, {
        loading: silent ? tab.loading : true,
        error: null,
      });
      return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
    });
    try {
      const loaded = await loadPeekPayload(root, tab.relPath, tab.viewMode, tab.diffScope);
      if (resetGeneration !== gen || tabLoadSeqs.get(tab.id) !== seq) return;
      set((s) => {
        const updated = updateTabById(s.tabs, tab.id, {
          loading: false,
          fileData: loaded.fileData,
          diffData: loaded.diffData,
          draftContent: loaded.content,
          savedContent: loaded.content,
          isDirty: false,
          diskChangedWhileDirty: false,
          chunkState: loaded.chunkState,
        });
        return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
      });
    } catch (err: unknown) {
      if (resetGeneration !== gen || tabLoadSeqs.get(tab.id) !== seq) return;
      const errMsg = formatAppError(normalizeIpcError(err), translate());
      set((s) => {
        const updated = updateTabById(s.tabs, tab.id, { loading: false, error: errMsg });
        return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
      });
    }
  },

  dismissDiskConflict: (tabId) =>
    set((s) => {
      const targetId = tabId ?? s.activeTabId;
      if (!targetId) return s;
      const updated = updateTabById(s.tabs, targetId, { diskChangedWhileDirty: false });
      return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
    }),

  handleFsChanged: async (modified, removed) => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    if (!root || state.tabs.length === 0) return;

    for (const tab of [...state.tabs]) {
      if (tab.commitHash !== null) continue;
      const isRemoved = removed.includes(tab.relPath);
      const isModified = modified.includes(tab.relPath);
      if (!isRemoved && !isModified) continue;
      if (isRemoved && !tab.isDirty && tab.viewMode !== 'diff') {
        get().closeTab(tab.id, true);
        continue;
      }
      if (tab.isDirty) {
        set((s) => {
          const updated = updateTabById(s.tabs, tab.id, { diskChangedWhileDirty: true });
          return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
        });
        continue;
      }
      if (tab.chunkState && tab.viewMode === 'code') {
        if (tab.chunkState.tailFollow) {
          await get().refreshTailTab(tab.id);
        } else {
          try {
            const chunk = await fsReadFileChunk(root, tab.relPath, {
              offset: tab.chunkState.startOffset,
              maxBytes: LARGE_FILE_CHUNK_BYTES,
              fromEnd: false,
            });
            set((s) => {
              if (!s.tabs.some((t) => t.id === tab.id)) return s;
              const updated = updateTabById(s.tabs, tab.id, (curr) => ({
                ...curr,
                draftContent: chunk.content,
                savedContent: chunk.content,
                chunkState: toLargeFileChunkState(chunk, false),
              }));
              return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
            });
          } catch {
            // Ignore transient FS errors on background tabs
          }
        }
        continue;
      }
      const seq = nextLoadSeq(tab.id);
      const gen = resetGeneration;
      try {
        const loaded = await loadPeekPayload(root, tab.relPath, tab.viewMode, tab.diffScope);
        if (resetGeneration !== gen || tabLoadSeqs.get(tab.id) !== seq) continue;
        set((s) => {
          if (!s.tabs.some((t) => t.id === tab.id)) return s;
          const updated = updateTabById(s.tabs, tab.id, (curr) =>
            curr.isDirty
              ? { ...curr, diskChangedWhileDirty: true }
              : {
                  ...curr,
                  fileData: loaded.fileData,
                  diffData: loaded.diffData,
                  draftContent: loaded.content,
                  savedContent: loaded.content,
                  isDirty: false,
                  diskChangedWhileDirty: false,
                },
          );
          return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
        });
      } catch {
        // Ignore transient FS errors on background tabs
      }
    }
  },

  handleFileDiscarded: async (relPath) => {
    const state = get();
    const tab = state.tabs.find((t) => t.relPath === relPath);
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    if (!tab || !root) return;
    try {
      const loaded = await loadPeekPayload(root, relPath, tab.viewMode, tab.diffScope);
      set((s) => {
        const updated = updateTabById(s.tabs, tab.id, {
          fileData: loaded.fileData,
          diffData: loaded.diffData,
          draftContent: loaded.content,
          savedContent: loaded.content,
          isDirty: false,
          diskChangedWhileDirty: false,
          chunkState: loaded.chunkState,
        });
        return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
      });
    } catch {
      get().closeTab(tab.id, true);
    }
  },

  setActiveSelection: (activeSelection) => set({ activeSelection }),

  detachToWindow: async () => {
    const state = get();
    if (state.tabs.length === 0) return;
    const activeTab = state.tabs.find((t) => t.id === state.activeTabId) ?? state.tabs[0];
    if (!activeTab) return;
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot ?? '';
    const sourceWindowLabel = useWorkspaceStore.getState().windowLabel;
    const compactPres =
      state.presentation === 'expanded' ? state.lastCompactPresentation : state.presentation;
    const snapshot: DetachedPeekSnapshot = {
      projectRoot: root,
      relPath: activeTab.relPath,
      viewMode: activeTab.viewMode,
      targetLine: activeTab.targetLine,
      presentation: compactPres,
    };
    const fullState = buildHotExitSnapshot(
      state.tabs,
      state.activeTabId,
      state.presentation,
      true,
      state.dockSide,
    );
    const label = await windowDetachPeek(
      root,
      activeTab.relPath,
      activeTab.viewMode,
      activeTab.targetLine,
      sourceWindowLabel,
      fullState,
    );
    if (root) {
      for (const tab of state.tabs) {
        if (!tab.kind.startsWith('db-') && tab.commitHash === null) {
          lspClient.closeDocument(root, tab.relPath);
        }
      }
    }
    set({
      detachedWindowLabel: label,
      detachedSnapshot: snapshot,
      tabs: [],
      activeTabId: null,
      secondaryTabId: null,
      isOpen: false,
      activeSelection: null,
      ...EMPTY_ACTIVE_MIRROR,
    });
  },

  handleDetachedClosed: async (event) => {
    const state = get();
    if (state.detachedWindowLabel !== event.windowLabel) return;
    const snapshot = state.detachedSnapshot;
    if (event.state) {
      set({ detachedWindowLabel: null, detachedSnapshot: null });
      const hasTabs = event.state.tabs.length > 0 || (event.state.dbTabs?.length ?? 0) > 0;
      if (!hasTabs) return;
      const currentRoot = useWorkspaceStore.getState().projectRoot ?? '';
      if (!snapshot || (snapshot.projectRoot && snapshot.projectRoot !== currentRoot)) return;
      await get().hydrateFromHotExitState(snapshot.projectRoot, event.state, {
        open: true,
        forcePresentation: snapshot.presentation,
      });
      return;
    }
    const plan = resolveReattachPlan(
      state.detachedWindowLabel,
      snapshot,
      event,
      useWorkspaceStore.getState().projectRoot,
    );
    set({ detachedWindowLabel: null, detachedSnapshot: null });
    if (!plan) return;
    set({ presentation: plan.presentation });
    await get().openFile(plan.relPath, {
      projectRoot: plan.projectRoot,
      mode: plan.viewMode,
      line: plan.targetLine,
      force: true,
    });
  },

  buildHotExitState: () => {
    const state = get();
    return buildHotExitSnapshot(
      state.tabs,
      state.activeTabId,
      state.presentation,
      state.isOpen,
      state.dockSide,
    );
  },

  hydrateFromHotExitState: async (projectRoot, saved, opts) => {
    const gen = resetGeneration;
    const savedDbTabs = saved.dbTabs ?? [];
    if (saved.tabs.length === 0 && savedDbTabs.length === 0) return;

    const hydratedFiles: GlassTabState[] = saved.tabs.map((entry) => ({
      id: `glass-tab-${++tabSeq}`,
      kind: entry.viewMode === 'diff' ? 'diff' : entry.viewMode === 'preview' ? 'preview' : 'code',
      title: basenameOfPath(entry.relPath),
      relPath: entry.relPath,
      viewMode: entry.viewMode,
      diffLayout: 'unified',
      diffScope: 'head',
      commitHash: null,
      commitShortHash: null,
      targetLine: entry.targetLine,
      jumpNonce: entry.targetLine !== null ? 1 : 0,
      loading: true,
      saving: false,
      error: null,
      fileData: null,
      diffData: null,
      draftContent: entry.draftContent,
      savedContent: entry.savedContent,
      isDirty: entry.isDirty,
      diskChangedWhileDirty: false,
      chunkState: null,
    }));

    const hydratedDb: GlassTabState[] = savedDbTabs.map((entry) => {
      const kind = (
        ['db-table', 'db-console', 'db-redis', 'db-designer', 'db-er'].includes(entry.kind)
          ? entry.kind
          : 'db-console'
      ) as DbGlassTabKind;
      let parsedFilters: DbFilterCondition[] | undefined;
      let parsedSort: DbSortSpec | null | undefined;
      try {
        if (entry.filtersJson) parsedFilters = JSON.parse(entry.filtersJson) as DbFilterCondition[];
        if (entry.sortJson) parsedSort = JSON.parse(entry.sortJson) as DbSortSpec;
      } catch {
        // ignore malformed saved filter json
      }
      return {
        id: `glass-tab-${++tabSeq}`,
        kind,
        title: entry.title,
        relPath: `db:${entry.connectionId}:${kind}:${entry.schemaName ?? ''}:${entry.tableName ?? tabSeq}`,
        viewMode: 'code',
        diffLayout: 'unified',
        diffScope: 'head',
        commitHash: null,
        commitShortHash: null,
        targetLine: null,
        jumpNonce: 0,
        loading: false,
        saving: false,
        error: null,
        fileData: null,
        diffData: null,
        draftContent: '',
        savedContent: '',
        isDirty: false,
        diskChangedWhileDirty: false,
        chunkState: null,
        dbMeta: {
          connectionId: entry.connectionId,
          schemaName: entry.schemaName,
          tableName: entry.tableName,
          draftSql: entry.draftSql,
          initialFilters: parsedFilters,
          initialSort: parsedSort,
        },
      };
    });

    const hydrated = [...hydratedFiles, ...hydratedDb];
    const dbActiveIdx = saved.activeRelPath?.startsWith('db-idx:')
      ? Number.parseInt(saved.activeRelPath.slice('db-idx:'.length), 10)
      : -1;
    const activeTab =
      (dbActiveIdx >= 0 ? hydratedDb[dbActiveIdx] : undefined) ??
      hydratedFiles.find((t) => t.relPath === saved.activeRelPath) ??
      hydrated[0] ??
      null;
    const pres: PeekPresentation =
      opts?.forcePresentation ??
      (saved.presentation === 'expanded' || saved.presentation === 'pinned'
        ? saved.presentation
        : 'overlay');
    const compact: 'overlay' | 'pinned' = pres === 'pinned' ? 'pinned' : 'overlay';
    const nextDockSide: PeekDockSide =
      saved.dockSide === 'left' || saved.dockSide === 'right' || saved.dockSide === 'bottom'
        ? saved.dockSide
        : 'right';

    set({
      projectRoot,
      isOpen:
        opts?.open ??
        (saved.isOpen || hydratedFiles.some((t) => t.isDirty) || hydratedDb.length > 0),
      presentation: pres,
      lastCompactPresentation: compact,
      dockSide: nextDockSide,
      tabs: hydrated,
      activeTabId: activeTab?.id ?? null,
      secondaryTabId: null,
      ...syncActiveTabMirror(hydrated, activeTab?.id ?? null),
    });

    await Promise.all(
      hydratedFiles.map(async (tab, index) => {
        const entry = saved.tabs[index];
        if (!entry || !projectRoot) return;
        const seq = nextLoadSeq(tab.id);
        try {
          const loaded = await loadPeekPayload(projectRoot, tab.relPath, tab.viewMode);
          if (resetGeneration !== gen || tabLoadSeqs.get(tab.id) !== seq) return;
          set((s) => {
            const updated = updateTabById(s.tabs, tab.id, (curr) => {
              if (!curr.isDirty) {
                return {
                  ...curr,
                  loading: false,
                  fileData: loaded.fileData,
                  diffData: loaded.diffData,
                  draftContent: loaded.content,
                  savedContent: loaded.content,
                  chunkState: loaded.chunkState,
                };
              }
              return {
                ...curr,
                loading: false,
                fileData: loaded.fileData,
                diffData: loaded.diffData,
                diskChangedWhileDirty: loaded.content !== entry.savedContent,
              };
            });
            return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
          });
        } catch {
          if (resetGeneration !== gen || tabLoadSeqs.get(tab.id) !== seq) return;
          set((s) => {
            const updated = updateTabById(s.tabs, tab.id, { loading: false });
            return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
          });
        }
      }),
    );
  },

  restoreHotExit: async (projectRoot) => {
    const gen = resetGeneration;
    const saved = await historyHotExitLoad(projectRoot).catch(() => null);
    if (resetGeneration !== gen || !saved) return;
    await get().hydrateFromHotExitState(projectRoot, saved);
  },

  close: (force = false) => {
    const state = get();
    const dirtyTabs = state.tabs.filter((t) => t.isDirty);
    if (dirtyTabs.length > 0 && !force) {
      const t = translate();
      useWorkspaceStore.getState().requestConfirm({
        title: t('peek.unsavedTitle'),
        body: t('peek.unsavedCloseBody', { path: dirtyTabs[0]?.relPath ?? state.relPath ?? '' }),
        confirmLabel: t('confirm.dontSaveAction'),
        onConfirm: () => get().close(true),
      });
      return;
    }
    if (state.projectRoot) {
      for (const t of state.tabs) {
        if (t.commitHash === null) lspClient.closeDocument(state.projectRoot, t.relPath);
      }
    }
    set({
      isOpen: false,
      tabs: [],
      activeTabId: null,
      secondaryTabId: null,
      activeSelection: null,
      ...EMPTY_ACTIVE_MIRROR,
    });
  },

  reset: () => {
    resetGeneration += 1;
    tabLoadSeqs.clear();
    set({
      projectRoot: null,
      isOpen: false,
      detachedWindowLabel: null,
      detachedSnapshot: null,
      presentation: 'overlay',
      lastCompactPresentation: 'overlay',
      dockSide: 'right',
      floatingRect: null,
      formatting: false,
      tabs: [],
      activeTabId: null,
      secondaryTabId: null,
      markdownSplit: false,
      closedTabs: [],
      ...EMPTY_ACTIVE_MIRROR,
      activeSelection: null,
    });
  },
}));
