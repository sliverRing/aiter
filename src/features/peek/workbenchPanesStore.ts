import { create } from 'zustand';

import type {
  DbFilterCondition,
  DbSortSpec,
  GitDiffScope,
  GitHunkAction,
  HotExitState,
  PeekViewMode,
} from '@/core/contracts/generated';
import { formatAppError, translate } from '@/core/i18n';
import {
  fsFormatFile,
  fsReadFileChunk,
  fsWriteFile,
  gitApplyHunk,
  gitDiscardFile,
  normalizeIpcError,
  windowDetachPeek,
} from '@/core/ipc';
import { showToast } from '@/core/toast';
import { useTreeStore } from '@/features/sidebar';
import { registerWorkbenchBridge, useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { lspClient } from './lspClient';
import { LARGE_FILE_CHUNK_BYTES, loadPeekPayload, toLargeFileChunkState } from './peekLoader';
import { isBinaryImagePath } from './previewHelpers';
import type { PeekSelection } from './store';
import { usePeekStore } from './store';
import {
  type DbGlassTabKind,
  type DbGlassTabMeta,
  type GlassTabState,
  type PeekDiffLayout,
  basenameOfPath,
  buildHotExitSnapshot,
  registerWorkbenchDbMetaForwarder,
  updateTabById,
} from './tabHelpers';

export interface EmbeddedWorkbenchState {
  paneId: string;
  projectRoot: string;
  tabs: GlassTabState[];
  activeTabId: string | null;
  wordWrap: boolean;
  markdownSplit: boolean;
  formatting: boolean;
  activeSelection: PeekSelection | null;
}

interface WorkbenchPanesState {
  panes: Record<string, EmbeddedWorkbenchState>;
  mountPane: (
    paneId: string,
    projectRoot: string,
    tabs: GlassTabState[],
    activeTabId: string | null,
  ) => void;
  hydratePaneFromHotExit: (paneId: string, projectRoot: string, saved: HotExitState) => void;
  removePane: (paneId: string) => void;
  removePanes: (paneIds: readonly string[]) => void;
  reset: () => void;
  selectTab: (paneId: string, tabId: string) => void;
  closeTab: (paneId: string, tabId: string, force?: boolean) => void;
  reorderTab: (paneId: string, fromTabId: string, toTabId: string) => void;
  updateTabDraft: (paneId: string, tabId: string, content: string) => void;
  saveTabById: (paneId: string, tabId: string) => Promise<boolean>;
  setViewMode: (paneId: string, tabId: string, mode: PeekViewMode) => Promise<void>;
  setDiffLayout: (paneId: string, tabId: string, layout: PeekDiffLayout) => void;
  setDiffScope: (paneId: string, tabId: string, scope: GitDiffScope) => Promise<void>;
  applyDiffHunk: (
    paneId: string,
    tabId: string,
    patch: string,
    action: GitHunkAction,
  ) => Promise<void>;
  loadFileChunk: (
    paneId: string,
    tabId: string,
    direction: 'head' | 'prev' | 'next' | 'tail',
  ) => Promise<void>;
  toggleTailFollow: (paneId: string, tabId: string) => Promise<void>;
  refreshTailTab: (paneId: string, tabId: string) => Promise<void>;
  discardFile: (paneId: string, tabId: string) => Promise<void>;
  reloadFromDisk: (paneId: string, tabId: string) => Promise<void>;
  dismissDiskConflict: (paneId: string, tabId: string) => void;
  toggleWordWrap: (paneId: string) => void;
  toggleMarkdownSplit: (paneId: string) => void;
  formatFile: (paneId: string, tabId: string) => Promise<void>;
  updateDbTabMetaByTabId: (tabId: string, patch: Partial<DbGlassTabMeta>) => void;
  setActiveSelection: (paneId: string, selection: PeekSelection | null) => void;
  handleFsChanged: (modified: readonly string[], removed: readonly string[]) => Promise<void>;
  buildPaneHotExitState: (paneId: string) => HotExitState | null;
  hasDirtyTabs: (paneId: string) => boolean;
  floatBackToGlass: (paneId: string) => void;
  detachPaneToWindow: (paneId: string) => Promise<void>;
}

let wbTabSeq = 0;
let wbResetGeneration = 0;
const wbLoadSeqs = new Map<string, number>();

function nextWbLoadSeq(tabId: string): number {
  const next = (wbLoadSeqs.get(tabId) ?? 0) + 1;
  wbLoadSeqs.set(tabId, next);
  return next;
}

function updateWorkbenchPane(
  panes: Record<string, EmbeddedWorkbenchState>,
  paneId: string,
  updater: (pane: EmbeddedWorkbenchState) => EmbeddedWorkbenchState,
): Record<string, EmbeddedWorkbenchState> {
  const curr = panes[paneId];
  if (!curr) return panes;
  return { ...panes, [paneId]: updater(curr) };
}

export const useWorkbenchPanesStore = create<WorkbenchPanesState>((set, get) => ({
  panes: {},

  mountPane: (paneId, projectRoot, tabs, activeTabId) => {
    const resolvedActive =
      (activeTabId && tabs.some((t) => t.id === activeTabId) ? activeTabId : null) ??
      tabs[0]?.id ??
      null;
    set((s) => ({
      panes: {
        ...s.panes,
        [paneId]: {
          paneId,
          projectRoot,
          tabs,
          activeTabId: resolvedActive,
          wordWrap: false,
          markdownSplit: false,
          formatting: false,
          activeSelection: null,
        },
      },
    }));
  },

  hydratePaneFromHotExit: (paneId, projectRoot, saved) => {
    const gen = wbResetGeneration;
    const savedDbTabs = saved.dbTabs ?? [];
    if (saved.tabs.length === 0 && savedDbTabs.length === 0) return;

    const hydratedFiles: GlassTabState[] = saved.tabs.map((entry) => ({
      id: `wb-tab-${++wbTabSeq}`,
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
        // Ignore malformed saved filter JSON
      }
      return {
        id: `wb-tab-${++wbTabSeq}`,
        kind,
        title: entry.title,
        relPath: `db:${entry.connectionId}:${kind}:${entry.schemaName ?? ''}:${entry.tableName ?? wbTabSeq}`,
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

    get().mountPane(paneId, projectRoot, hydrated, activeTab?.id ?? null);

    void Promise.all(
      hydratedFiles.map(async (tab, idx) => {
        const entry = saved.tabs[idx];
        if (!entry || !projectRoot) return;
        const seq = nextWbLoadSeq(tab.id);
        try {
          const loaded = await loadPeekPayload(projectRoot, tab.relPath, tab.viewMode);
          if (wbResetGeneration !== gen || wbLoadSeqs.get(tab.id) !== seq) return;
          set((s) => ({
            panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
              ...curr,
              tabs: updateTabById(curr.tabs, tab.id, (item) =>
                item.isDirty
                  ? {
                      ...item,
                      loading: false,
                      fileData: loaded.fileData,
                      diffData: loaded.diffData,
                      diskChangedWhileDirty: loaded.content !== entry.savedContent,
                    }
                  : {
                      ...item,
                      loading: false,
                      fileData: loaded.fileData,
                      diffData: loaded.diffData,
                      draftContent: loaded.content,
                      savedContent: loaded.content,
                      chunkState: loaded.chunkState,
                    },
              ),
            })),
          }));
        } catch {
          if (wbResetGeneration !== gen || wbLoadSeqs.get(tab.id) !== seq) return;
          set((s) => ({
            panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
              ...curr,
              tabs: updateTabById(curr.tabs, tab.id, { loading: false }),
            })),
          }));
        }
      }),
    );
  },

  removePane: (paneId) => get().removePanes([paneId]),

  removePanes: (paneIds) => {
    if (paneIds.length === 0) return;
    set((s) => {
      const next = { ...s.panes };
      let changed = false;
      for (const paneId of paneIds) {
        const entry = next[paneId];
        if (!entry) continue;
        changed = true;
        if (entry.projectRoot) {
          for (const tab of entry.tabs) {
            if (!tab.kind.startsWith('db-') && tab.commitHash === null) {
              lspClient.closeDocument(entry.projectRoot, tab.relPath);
            }
          }
        }
        delete next[paneId];
      }
      return changed ? { panes: next } : s;
    });
  },

  reset: () => {
    wbResetGeneration += 1;
    wbLoadSeqs.clear();
    const existing = get().panes;
    for (const entry of Object.values(existing)) {
      if (entry.projectRoot) {
        for (const tab of entry.tabs) {
          if (!tab.kind.startsWith('db-') && tab.commitHash === null) {
            lspClient.closeDocument(entry.projectRoot, tab.relPath);
          }
        }
      }
    }
    set({ panes: {} });
  },

  selectTab: (paneId, tabId) =>
    set((s) => ({
      panes: updateWorkbenchPane(s.panes, paneId, (pane) => {
        if (!pane.tabs.some((t) => t.id === tabId) || pane.activeTabId === tabId) return pane;
        return { ...pane, activeTabId: tabId, activeSelection: null };
      }),
    })),

  closeTab: (paneId, tabId, force = false) => {
    const pane = get().panes[paneId];
    if (!pane) return;
    const idx = pane.tabs.findIndex((t) => t.id === tabId);
    const target = idx >= 0 ? pane.tabs[idx] : undefined;
    if (!target) return;
    if (target.isDirty && !force) {
      const t = translate();
      useWorkspaceStore.getState().requestConfirm({
        title: t('peek.unsavedTitle'),
        body: t('peek.unsavedCloseBody', { path: target.relPath }),
        confirmLabel: t('confirm.dontSaveAction'),
        onConfirm: () => get().closeTab(paneId, tabId, true),
      });
      return;
    }
    if (pane.projectRoot && !target.kind.startsWith('db-') && target.commitHash === null) {
      lspClient.closeDocument(pane.projectRoot, target.relPath);
    }
    const remaining = pane.tabs.filter((t) => t.id !== tabId);
    if (remaining.length === 0) {
      get().removePane(paneId);
      useTerminalStore.getState().closePaneForce(paneId);
      return;
    }
    const nextActiveId =
      pane.activeTabId === tabId
        ? (remaining[Math.min(idx, remaining.length - 1)]?.id ?? remaining[0]?.id ?? null)
        : pane.activeTabId;
    set((s) => ({
      panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
        ...curr,
        tabs: remaining,
        activeTabId: nextActiveId,
        activeSelection: null,
      })),
    }));
  },

  reorderTab: (paneId, fromTabId, toTabId) =>
    set((s) => ({
      panes: updateWorkbenchPane(s.panes, paneId, (pane) => {
        if (fromTabId === toTabId) return pane;
        const fromIdx = pane.tabs.findIndex((t) => t.id === fromTabId);
        const toIdx = pane.tabs.findIndex((t) => t.id === toTabId);
        if (fromIdx === -1 || toIdx === -1) return pane;
        const nextTabs = [...pane.tabs];
        const [moved] = nextTabs.splice(fromIdx, 1);
        if (!moved) return pane;
        nextTabs.splice(toIdx, 0, moved);
        return { ...pane, tabs: nextTabs };
      }),
    })),

  updateTabDraft: (paneId, tabId, content) =>
    set((s) => ({
      panes: updateWorkbenchPane(s.panes, paneId, (pane) => ({
        ...pane,
        tabs: updateTabById(pane.tabs, tabId, (t) => ({
          ...t,
          draftContent: content,
          isDirty: content !== t.savedContent,
        })),
      })),
    })),

  saveTabById: async (paneId, tabId) => {
    const pane = get().panes[paneId];
    const root = pane?.projectRoot || useWorkspaceStore.getState().projectRoot;
    const tab = pane?.tabs.find((t) => t.id === tabId);
    if (!pane || !root || !tab || tab.fileData?.isBinary || tab.fileData?.truncated) {
      return false;
    }
    set((s) => ({
      panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
        ...curr,
        tabs: updateTabById(curr.tabs, tabId, { saving: true }),
      })),
    }));

    let contentToSave = tab.draftContent;
    if (useSkinStore.getState().formatOnSave && !isBinaryImagePath(tab.relPath)) {
      try {
        const formatted = await fsFormatFile(root, tab.relPath, contentToSave);
        if (formatted.changed) contentToSave = formatted.formatted;
      } catch {
        // Ignore missing formatter
      }
    }

    try {
      await fsWriteFile(root, tab.relPath, contentToSave);
      set((s) => ({
        panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
          ...curr,
          tabs: updateTabById(curr.tabs, tabId, (item) => ({
            ...item,
            saving: false,
            draftContent: contentToSave,
            savedContent: contentToSave,
            isDirty: false,
            diskChangedWhileDirty: false,
            fileData: item.fileData ? { ...item.fileData, content: contentToSave } : null,
          })),
        })),
      }));
      lspClient.saveDocument(root, tab.relPath);
      showToast(translate()('peek.savedToast', { path: tab.relPath }), 'info');
      void useTreeStore.getState().refreshGitStatus();
      return true;
    } catch (err: unknown) {
      set((s) => ({
        panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
          ...curr,
          tabs: updateTabById(curr.tabs, tabId, { saving: false }),
        })),
      }));
      showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
      return false;
    }
  },

  setViewMode: async (paneId, tabId, mode) => {
    const pane = get().panes[paneId];
    const root = pane?.projectRoot || useWorkspaceStore.getState().projectRoot;
    const tab = pane?.tabs.find((t) => t.id === tabId);
    if (!pane || !root || !tab) return;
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

    const seq = nextWbLoadSeq(tab.id);
    const gen = wbResetGeneration;
    set((s) => ({
      panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
        ...curr,
        activeSelection: null,
        tabs: updateTabById(curr.tabs, tabId, {
          viewMode: mode,
          kind: mode === 'diff' ? 'diff' : mode === 'preview' ? 'preview' : 'code',
          loading: true,
          error: null,
        }),
      })),
    }));
    try {
      const loaded = await loadPeekPayload(root, tab.relPath, mode, tab.diffScope);
      if (wbResetGeneration !== gen || wbLoadSeqs.get(tab.id) !== seq) return;
      set((s) => ({
        panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
          ...curr,
          tabs: updateTabById(curr.tabs, tabId, (item) => ({
            ...item,
            loading: false,
            fileData: loaded.fileData ?? item.fileData,
            diffData: loaded.diffData ?? item.diffData,
            draftContent: item.isDirty ? item.draftContent : loaded.content,
            savedContent: item.isDirty ? item.savedContent : loaded.content,
            chunkState: mode === 'code' ? loaded.chunkState : null,
          })),
        })),
      }));
    } catch (err: unknown) {
      if (wbResetGeneration !== gen || wbLoadSeqs.get(tab.id) !== seq) return;
      const errMsg = formatAppError(normalizeIpcError(err), translate());
      set((s) => ({
        panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
          ...curr,
          tabs: updateTabById(curr.tabs, tabId, { loading: false, error: errMsg }),
        })),
      }));
    }
  },

  setDiffLayout: (paneId, tabId, diffLayout) =>
    set((s) => ({
      panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
        ...curr,
        tabs: updateTabById(curr.tabs, tabId, { diffLayout }),
      })),
    })),

  setDiffScope: async (paneId, tabId, scope) => {
    const pane = get().panes[paneId];
    const root = pane?.projectRoot || useWorkspaceStore.getState().projectRoot;
    const tab = pane?.tabs.find((t) => t.id === tabId);
    if (!pane || !root || !tab || tab.commitHash !== null) return;
    const seq = nextWbLoadSeq(tab.id);
    const gen = wbResetGeneration;
    set((s) => ({
      panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
        ...curr,
        activeSelection: null,
        tabs: updateTabById(curr.tabs, tabId, {
          viewMode: 'diff',
          kind: 'diff',
          diffScope: scope,
          loading: true,
          error: null,
        }),
      })),
    }));
    try {
      const loaded = await loadPeekPayload(root, tab.relPath, 'diff', scope);
      if (wbResetGeneration !== gen || wbLoadSeqs.get(tab.id) !== seq) return;
      set((s) => ({
        panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
          ...curr,
          tabs: updateTabById(curr.tabs, tabId, {
            loading: false,
            diffData: loaded.diffData,
            draftContent: loaded.content,
            savedContent: loaded.content,
          }),
        })),
      }));
    } catch (err: unknown) {
      if (wbResetGeneration !== gen || wbLoadSeqs.get(tab.id) !== seq) return;
      const errMsg = formatAppError(normalizeIpcError(err), translate());
      set((s) => ({
        panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
          ...curr,
          tabs: updateTabById(curr.tabs, tabId, { loading: false, error: errMsg }),
        })),
      }));
    }
  },

  applyDiffHunk: async (paneId, tabId, patch, action) => {
    const pane = get().panes[paneId];
    const root = pane?.projectRoot || useWorkspaceStore.getState().projectRoot;
    const tab = pane?.tabs.find((t) => t.id === tabId);
    if (!pane || !root || !tab || tab.commitHash !== null) return;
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
    if (action === 'discard') void useTreeStore.getState().refreshAllExpanded();
    await get().reloadFromDisk(paneId, tabId);
  },

  loadFileChunk: async (paneId, tabId, direction) => {
    const pane = get().panes[paneId];
    const root = pane?.projectRoot || useWorkspaceStore.getState().projectRoot;
    const tab = pane?.tabs.find((t) => t.id === tabId);
    if (!pane || !root || !tab?.chunkState) return;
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
    const seq = nextWbLoadSeq(tab.id);
    const gen = wbResetGeneration;
    try {
      const chunk = await fsReadFileChunk(root, tab.relPath, {
        ...(offset !== undefined ? { offset } : {}),
        maxBytes: LARGE_FILE_CHUNK_BYTES,
        fromEnd,
      });
      if (wbResetGeneration !== gen || wbLoadSeqs.get(tab.id) !== seq) return;
      const tailLineCount = fromEnd ? Math.max(1, chunk.content.split('\n').length) : null;
      set((s) => ({
        panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
          ...curr,
          tabs: updateTabById(curr.tabs, tabId, (item) => ({
            ...item,
            draftContent: chunk.content,
            savedContent: chunk.content,
            isDirty: false,
            chunkState: toLargeFileChunkState(
              chunk,
              fromEnd && (item.chunkState?.tailFollow ?? false),
            ),
            targetLine: tailLineCount ?? 1,
            jumpNonce: item.jumpNonce + 1,
          })),
        })),
      }));
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
    }
  },

  toggleTailFollow: async (paneId, tabId) => {
    const tab = get().panes[paneId]?.tabs.find((t) => t.id === tabId);
    if (!tab?.chunkState) return;
    const nextFollow = !tab.chunkState.tailFollow;
    set((s) => ({
      panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
        ...curr,
        tabs: updateTabById(curr.tabs, tabId, (item) =>
          item.chunkState
            ? { ...item, chunkState: { ...item.chunkState, tailFollow: nextFollow } }
            : item,
        ),
      })),
    }));
    if (nextFollow) await get().loadFileChunk(paneId, tabId, 'tail');
  },

  refreshTailTab: async (paneId, tabId) => {
    const pane = get().panes[paneId];
    const root = pane?.projectRoot || useWorkspaceStore.getState().projectRoot;
    const tab = pane?.tabs.find((t) => t.id === tabId);
    if (!pane || !root || !tab?.chunkState?.tailFollow) return;
    try {
      const chunk = await fsReadFileChunk(root, tab.relPath, {
        maxBytes: LARGE_FILE_CHUNK_BYTES,
        fromEnd: true,
      });
      if (chunk.byteSize === tab.chunkState.byteSize && chunk.content === tab.draftContent) return;
      const lineCount = Math.max(1, chunk.content.split('\n').length);
      set((s) => ({
        panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
          ...curr,
          tabs: updateTabById(curr.tabs, tabId, (item) => ({
            ...item,
            draftContent: chunk.content,
            savedContent: chunk.content,
            isDirty: false,
            chunkState: toLargeFileChunkState(chunk, item.chunkState?.tailFollow ?? true),
            targetLine: lineCount,
            jumpNonce: item.jumpNonce + 1,
          })),
        })),
      }));
    } catch {
      // Ignore transient log rotation / truncation reads
    }
  },

  discardFile: async (paneId, tabId) => {
    const pane = get().panes[paneId];
    const root = pane?.projectRoot || useWorkspaceStore.getState().projectRoot;
    const tab = pane?.tabs.find((t) => t.id === tabId);
    if (!pane || !root || !tab) return;
    await gitDiscardFile(root, tab.relPath);
    showToast(translate()('peek.discardSuccess', { path: tab.relPath }), 'info');
    void useTreeStore.getState().refreshGitStatus();
    void useTreeStore.getState().refreshAllExpanded();
    await get().reloadFromDisk(paneId, tabId);
  },

  reloadFromDisk: async (paneId, tabId) => {
    const pane = get().panes[paneId];
    const root = pane?.projectRoot || useWorkspaceStore.getState().projectRoot;
    const tab = pane?.tabs.find((t) => t.id === tabId);
    if (!pane || !root || !tab || tab.commitHash !== null) return;
    const seq = nextWbLoadSeq(tab.id);
    const gen = wbResetGeneration;
    const silent = tab.fileData !== null || tab.diffData !== null;
    set((s) => ({
      panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
        ...curr,
        tabs: updateTabById(curr.tabs, tabId, {
          loading: silent ? tab.loading : true,
          error: null,
        }),
      })),
    }));
    try {
      const loaded = await loadPeekPayload(root, tab.relPath, tab.viewMode, tab.diffScope);
      if (wbResetGeneration !== gen || wbLoadSeqs.get(tab.id) !== seq) return;
      set((s) => ({
        panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
          ...curr,
          tabs: updateTabById(curr.tabs, tabId, {
            loading: false,
            fileData: loaded.fileData,
            diffData: loaded.diffData,
            draftContent: loaded.content,
            savedContent: loaded.content,
            isDirty: false,
            diskChangedWhileDirty: false,
            chunkState: loaded.chunkState,
          }),
        })),
      }));
    } catch (err: unknown) {
      if (wbResetGeneration !== gen || wbLoadSeqs.get(tab.id) !== seq) return;
      const errMsg = formatAppError(normalizeIpcError(err), translate());
      set((s) => ({
        panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
          ...curr,
          tabs: updateTabById(curr.tabs, tabId, { loading: false, error: errMsg }),
        })),
      }));
    }
  },

  dismissDiskConflict: (paneId, tabId) =>
    set((s) => ({
      panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
        ...curr,
        tabs: updateTabById(curr.tabs, tabId, { diskChangedWhileDirty: false }),
      })),
    })),

  toggleWordWrap: (paneId) =>
    set((s) => ({
      panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
        ...curr,
        wordWrap: !curr.wordWrap,
      })),
    })),

  toggleMarkdownSplit: (paneId) =>
    set((s) => ({
      panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
        ...curr,
        markdownSplit: !curr.markdownSplit,
      })),
    })),

  formatFile: async (paneId, tabId) => {
    const pane = get().panes[paneId];
    const root = pane?.projectRoot || useWorkspaceStore.getState().projectRoot;
    const tab = pane?.tabs.find((t) => t.id === tabId);
    if (
      !pane ||
      !root ||
      !tab ||
      tab.loading ||
      pane.formatting ||
      tab.fileData?.isBinary ||
      tab.fileData?.truncated ||
      isBinaryImagePath(tab.relPath)
    ) {
      return;
    }
    set((s) => ({
      panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({ ...curr, formatting: true })),
    }));
    try {
      const res = await fsFormatFile(root, tab.relPath, tab.draftContent);
      if (get().panes[paneId]?.tabs.some((t) => t.id === tab.id)) {
        if (res.changed) {
          get().updateTabDraft(paneId, tab.id, res.formatted);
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
      set((s) => ({
        panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({ ...curr, formatting: false })),
      }));
    }
  },

  updateDbTabMetaByTabId: (tabId, patch) =>
    set((s) => {
      const next = { ...s.panes };
      let changed = false;
      for (const [paneId, pane] of Object.entries(s.panes)) {
        if (!pane.tabs.some((t) => t.id === tabId)) continue;
        changed = true;
        next[paneId] = {
          ...pane,
          tabs: updateTabById(pane.tabs, tabId, (t) =>
            t.dbMeta ? { ...t, dbMeta: { ...t.dbMeta, ...patch } } : t,
          ),
        };
      }
      return changed ? { panes: next } : s;
    }),

  setActiveSelection: (paneId, activeSelection) =>
    set((s) => ({
      panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({ ...curr, activeSelection })),
    })),

  handleFsChanged: async (modified, removed) => {
    const entries = Object.values(get().panes);
    if (entries.length === 0) return;
    const removedSet = new Set(removed);
    const touchedSet = new Set([...modified, ...removed]);
    const tasks: Array<Promise<void>> = [];

    for (const pane of entries) {
      const root = pane.projectRoot;
      if (!root) continue;
      for (const tab of pane.tabs) {
        if (tab.kind.startsWith('db-') || tab.commitHash !== null) continue;
        if (removedSet.has(tab.relPath) && !tab.isDirty) {
          get().closeTab(pane.paneId, tab.id, true);
          continue;
        }
        if (!touchedSet.has(tab.relPath) && tab.viewMode !== 'diff') continue;
        if (tab.isDirty) {
          if (modified.includes(tab.relPath) || removedSet.has(tab.relPath)) {
            set((s) => ({
              panes: updateWorkbenchPane(s.panes, pane.paneId, (curr) => ({
                ...curr,
                tabs: updateTabById(curr.tabs, tab.id, { diskChangedWhileDirty: true }),
              })),
            }));
          }
          continue;
        }
        const seq = nextWbLoadSeq(tab.id);
        const gen = wbResetGeneration;
        tasks.push(
          loadPeekPayload(root, tab.relPath, tab.viewMode, tab.diffScope)
            .then((loaded) => {
              if (wbResetGeneration !== gen || wbLoadSeqs.get(tab.id) !== seq) return;
              set((s) => ({
                panes: updateWorkbenchPane(s.panes, pane.paneId, (curr) => ({
                  ...curr,
                  tabs: updateTabById(curr.tabs, tab.id, {
                    fileData: loaded.fileData,
                    diffData: loaded.diffData,
                    draftContent: loaded.content,
                    savedContent: loaded.content,
                    chunkState: loaded.chunkState,
                  }),
                })),
              }));
            })
            .catch(() => {}),
        );
      }
    }
    await Promise.all(tasks);
  },

  buildPaneHotExitState: (paneId) => {
    const pane = get().panes[paneId];
    if (!pane) return null;
    return buildHotExitSnapshot(pane.tabs, pane.activeTabId, 'expanded', true, 'right');
  },

  hasDirtyTabs: (paneId) => Boolean(get().panes[paneId]?.tabs.some((t) => t.isDirty)),

  floatBackToGlass: (paneId) => {
    const pane = get().panes[paneId];
    if (!pane) return;
    usePeekStore.getState().adoptTabsFromSplit(pane.projectRoot, pane.tabs, pane.activeTabId);
    set((s) => {
      const next = { ...s.panes };
      delete next[paneId];
      return { panes: next };
    });
    useTerminalStore.getState().closePaneForce(paneId);
  },

  detachPaneToWindow: async (paneId) => {
    const pane = get().panes[paneId];
    if (!pane || pane.tabs.length === 0) return;
    const activeTab = pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0];
    if (!activeTab) return;
    const fullState = buildHotExitSnapshot(pane.tabs, pane.activeTabId, 'expanded', true, 'right');
    const sourceWindowLabel = useWorkspaceStore.getState().windowLabel;
    await windowDetachPeek(
      pane.projectRoot,
      activeTab.relPath,
      activeTab.viewMode,
      activeTab.targetLine,
      sourceWindowLabel,
      fullState,
    );
    get().removePane(paneId);
    useTerminalStore.getState().closePaneForce(paneId);
  },
}));

registerWorkbenchBridge({
  serializePane: (paneId) => useWorkbenchPanesStore.getState().buildPaneHotExitState(paneId),
  hydratePane: (paneId, projectRoot, saved) =>
    useWorkbenchPanesStore.getState().hydratePaneFromHotExit(paneId, projectRoot, saved),
  removePanes: (paneIds) => useWorkbenchPanesStore.getState().removePanes(paneIds),
  hasDirtyTabs: (paneId) => useWorkbenchPanesStore.getState().hasDirtyTabs(paneId),
  resetAll: () => useWorkbenchPanesStore.getState().reset(),
});

registerWorkbenchDbMetaForwarder((tabId, patch) => {
  useWorkbenchPanesStore.getState().updateDbTabMetaByTabId(tabId, patch);
});
