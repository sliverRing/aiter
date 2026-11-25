import { create } from 'zustand';

import type {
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
import {
  type DetachedPeekSnapshot,
  type PeekPresentation,
  resolveReattachPlan,
} from './detachHelpers';
import { loadPeekPayload } from './peekLoader';
import { isBinaryImagePath } from './previewHelpers';
import {
  type ClosedGlassTab,
  EMPTY_ACTIVE_MIRROR,
  type GlassTabState,
  type PeekDiffLayout,
  basenameOfPath,
  buildHotExitSnapshot,
  syncActiveTabMirror,
  updateTabById,
} from './tabHelpers';

export type { GlassTabKind, PeekPresentation } from './detachHelpers';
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
  pinnedWidth: number;
  wordWrap: boolean;
  formatting: boolean;
  tabs: GlassTabState[];
  activeTabId: string | null;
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
  activeSelection: PeekSelection | null;
  openFile: (relPath: string, opts?: OpenPeekOptions) => Promise<void>;
  openCommitDiff: (commitHash: string, shortHash: string, relPath: string) => Promise<void>;
  selectTab: (tabId: string) => void;
  selectTabByIndex: (oneBased: number) => void;
  reorderTab: (fromTabId: string, toTabId: string) => void;
  closeTab: (tabId: string, force?: boolean) => void;
  reopenLastClosedTab: () => Promise<boolean>;
  setViewMode: (mode: PeekViewMode) => Promise<void>;
  setDiffLayout: (layout: PeekDiffLayout) => void;
  setDiffScope: (scope: GitDiffScope) => Promise<void>;
  applyDiffHunk: (patch: string, action: GitHunkAction) => Promise<void>;
  togglePinned: () => void;
  toggleExpanded: () => void;
  collapseExpandedOrClose: () => void;
  setPinnedWidth: (width: number) => void;
  toggleWordWrap: () => void;
  formatActiveFile: () => Promise<void>;
  updateDraft: (content: string) => void;
  saveFile: () => Promise<boolean>;
  discardCurrentFile: () => Promise<void>;
  reloadFromDisk: () => Promise<void>;
  dismissDiskConflict: () => void;
  handleFsChanged: (modified: readonly string[], removed: readonly string[]) => Promise<void>;
  handleFileDiscarded: (relPath: string) => Promise<void>;
  setActiveSelection: (selection: PeekSelection | null) => void;
  detachToWindow: (force?: boolean) => Promise<void>;
  handleDetachedClosed: (event: PeekDetachedClosedEvent) => Promise<void>;
  buildHotExitState: () => HotExitState;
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
  pinnedWidth: 520,
  wordWrap: false,
  formatting: false,
  tabs: [],
  activeTabId: null,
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

  selectTab: (tabId) =>
    set((s) => {
      if (!s.tabs.some((t) => t.id === tabId) || s.activeTabId === tabId) return s;
      return {
        activeTabId: tabId,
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
    if (remaining.length === 0) {
      set({
        isOpen: false,
        tabs: [],
        activeTabId: null,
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
    set({
      tabs: remaining,
      activeTabId: nextActiveId,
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

  setViewMode: async (mode) => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    const tab = state.tabs.find((t) => t.id === state.activeTabId);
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

  setDiffLayout: (diffLayout) =>
    set((s) => {
      if (!s.activeTabId) return { diffLayout };
      const updated = updateTabById(s.tabs, s.activeTabId, { diffLayout });
      return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
    }),

  setDiffScope: async (scope) => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    const tab = state.tabs.find((t) => t.id === state.activeTabId);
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

  applyDiffHunk: async (patch, action) => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    const tab = state.tabs.find((t) => t.id === state.activeTabId);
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
    await get().reloadFromDisk();
  },

  togglePinned: () =>
    set((s) => {
      const next = s.presentation === 'pinned' ? 'overlay' : 'pinned';
      return { presentation: next, lastCompactPresentation: next };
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
      set({ presentation: 'pinned' });
    } else {
      set({ presentation: 'overlay' });
      get().close();
    }
  },

  setPinnedWidth: (width) => set({ pinnedWidth: Math.min(900, Math.max(320, Math.round(width))) }),

  toggleWordWrap: () => set((s) => ({ wordWrap: !s.wordWrap })),

  formatActiveFile: async () => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    const tab = state.tabs.find((t) => t.id === state.activeTabId);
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
      if (get().activeTabId === tab.id) {
        if (res.changed) {
          get().updateDraft(res.formatted);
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

  updateDraft: (content) =>
    set((s) => {
      if (!s.activeTabId) return s;
      const updated = updateTabById(s.tabs, s.activeTabId, (t) => ({
        ...t,
        draftContent: content,
        isDirty: content !== t.savedContent,
      }));
      return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
    }),

  saveFile: async () => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    const tab = state.tabs.find((t) => t.id === state.activeTabId);
    if (!root || !tab || tab.fileData?.isBinary || tab.fileData?.truncated) {
      return false;
    }
    set((s) => {
      const updated = updateTabById(s.tabs, tab.id, { saving: true });
      return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
    });
    try {
      await fsWriteFile(root, tab.relPath, tab.draftContent);
      set((s) => {
        const updated = updateTabById(s.tabs, tab.id, (curr) => ({
          ...curr,
          saving: false,
          savedContent: curr.draftContent,
          isDirty: false,
          diskChangedWhileDirty: false,
          fileData: curr.fileData ? { ...curr.fileData, content: curr.draftContent } : null,
        }));
        return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
      });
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

  discardCurrentFile: async () => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    if (!root || !state.relPath) return;
    const targetPath = state.relPath;
    await gitDiscardFile(root, targetPath);
    showToast(translate()('peek.discardSuccess', { path: targetPath }), 'info');
    void useTreeStore.getState().refreshGitStatus();
    void useTreeStore.getState().refreshAllExpanded();
    await get().handleFileDiscarded(targetPath);
  },

  reloadFromDisk: async () => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    const tab = state.tabs.find((t) => t.id === state.activeTabId);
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

  dismissDiskConflict: () =>
    set((s) => {
      if (!s.activeTabId) return s;
      const updated = updateTabById(s.tabs, s.activeTabId, { diskChangedWhileDirty: false });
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
        });
        return { tabs: updated, ...syncActiveTabMirror(updated, s.activeTabId) };
      });
    } catch {
      get().closeTab(tab.id, true);
    }
  },

  setActiveSelection: (activeSelection) => set({ activeSelection }),

  detachToWindow: async (force = false) => {
    const state = get();
    const root = state.projectRoot ?? useWorkspaceStore.getState().projectRoot;
    const tab = state.tabs.find((t) => t.id === state.activeTabId);
    if (!root || !tab) return;
    if (tab.isDirty && !force) {
      const t = translate();
      useWorkspaceStore.getState().requestConfirm({
        title: t('peek.unsavedTitle'),
        body: t('peek.unsavedCloseBody', { path: tab.relPath }),
        confirmLabel: t('confirm.dontSaveAction'),
        onConfirm: () => {
          void get().detachToWindow(true);
        },
      });
      return;
    }
    const sourceWindowLabel = useWorkspaceStore.getState().windowLabel;
    const compactPres =
      state.presentation === 'expanded' ? state.lastCompactPresentation : state.presentation;
    const snapshot: DetachedPeekSnapshot = {
      projectRoot: root,
      relPath: tab.relPath,
      viewMode: tab.viewMode,
      targetLine: tab.targetLine,
      presentation: compactPres,
    };
    const label = await windowDetachPeek(
      root,
      tab.relPath,
      tab.viewMode,
      tab.targetLine,
      sourceWindowLabel,
    );
    const remaining = state.tabs.filter((t) => t.id !== tab.id);
    const nextActiveId = remaining[0]?.id ?? null;
    set({
      detachedWindowLabel: label,
      detachedSnapshot: snapshot,
      tabs: remaining,
      activeTabId: nextActiveId,
      isOpen: remaining.length > 0,
      activeSelection: null,
      ...syncActiveTabMirror(remaining, nextActiveId),
    });
  },

  handleDetachedClosed: async (event) => {
    const state = get();
    if (state.detachedWindowLabel !== event.windowLabel) return;
    const plan = resolveReattachPlan(
      state.detachedWindowLabel,
      state.detachedSnapshot,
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
    return buildHotExitSnapshot(state.tabs, state.activeTabId, state.presentation, state.isOpen);
  },

  restoreHotExit: async (projectRoot) => {
    const gen = resetGeneration;
    const saved = await historyHotExitLoad(projectRoot).catch(() => null);
    if (resetGeneration !== gen || !saved || saved.tabs.length === 0) return;

    const hydrated: GlassTabState[] = saved.tabs.map((entry) => ({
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
      loading: !entry.isDirty,
      saving: false,
      error: null,
      fileData: null,
      diffData: null,
      draftContent: entry.draftContent,
      savedContent: entry.savedContent,
      isDirty: entry.isDirty,
      diskChangedWhileDirty: false,
    }));

    const activeTab =
      hydrated.find((t) => t.relPath === saved.activeRelPath) ?? hydrated[0] ?? null;
    const pres: PeekPresentation =
      saved.presentation === 'expanded' || saved.presentation === 'pinned'
        ? saved.presentation
        : 'overlay';
    const compact: 'overlay' | 'pinned' = pres === 'pinned' ? 'pinned' : 'overlay';

    set({
      projectRoot,
      isOpen: saved.isOpen || hydrated.some((t) => t.isDirty),
      presentation: pres,
      lastCompactPresentation: compact,
      tabs: hydrated,
      activeTabId: activeTab?.id ?? null,
      ...syncActiveTabMirror(hydrated, activeTab?.id ?? null),
    });

    await Promise.all(
      hydrated.map(async (tab, index) => {
        const entry = saved.tabs[index];
        if (!entry) return;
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
    set({
      isOpen: false,
      tabs: [],
      activeTabId: null,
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
      formatting: false,
      tabs: [],
      activeTabId: null,
      closedTabs: [],
      ...EMPTY_ACTIVE_MIRROR,
      activeSelection: null,
    });
  },
}));
