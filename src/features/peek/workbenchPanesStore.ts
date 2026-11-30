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
import { normalizeIpcError, windowDetachPeek } from '@/core/ipc';
import { parseSftpVirtualRoot } from '@/core/sftpVirtualRoot';
import { pushClosedHistory } from '@/core/shortcuts/closedItemsHistory';
import { useRemoteStore } from '@/features/remote';
import { registerWorkbenchBridge, useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { lspClient } from './lspClient';
import { loadPeekPayload } from './peekLoader';
import { isBinaryImagePath } from './previewHelpers';
import type { OpenDbTabRequest, PeekSelection } from './store';
import { usePeekStore } from './store';
import {
  type TabControllerAdapter,
  applyTabDiffHunk,
  discardTabChanges,
  formatTabDocument,
  loadTabFileChunk,
  refreshTabTail,
  reloadTabFromDisk,
  saveTabDocument,
  setTabDiffScope,
  setTabViewMode,
  toggleTabTailFollow,
} from './tabDocumentController';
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
  openFileInPane: (
    paneId: string,
    relPath: string,
    opts?: { mode?: PeekViewMode; line?: number | null },
  ) => Promise<void>;
  openDbTabInPane: (paneId: string, req: OpenDbTabRequest) => string;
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
  setTabProdUnlocked: (paneId: string, tabId: string, unlocked: boolean) => void;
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

function makeWorkbenchAdapter(
  paneId: string,
  setState: (
    fn: (s: WorkbenchPanesState) => Partial<WorkbenchPanesState> | WorkbenchPanesState,
  ) => void,
  getState: () => WorkbenchPanesState,
): TabControllerAdapter {
  const trackedGen = new Map<string, number>();
  return {
    getTab: (tabId) => getState().panes[paneId]?.tabs.find((t) => t.id === tabId),
    getRoot: () =>
      getState().panes[paneId]?.projectRoot || useWorkspaceStore.getState().projectRoot,
    isBusyFormatting: () => Boolean(getState().panes[paneId]?.formatting),
    setFormatting: (formatting) =>
      setState((s) => ({
        panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({ ...curr, formatting })),
      })),
    patchTab: (tabId, updater, clearSelection) =>
      setState((s) => ({
        panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
          ...curr,
          ...(clearSelection ? { activeSelection: null } : {}),
          tabs: updateTabById(curr.tabs, tabId, updater),
        })),
      })),
    nextLoadSeq: (tabId) => {
      trackedGen.set(tabId, wbResetGeneration);
      return nextWbLoadSeq(tabId);
    },
    isCurrentLoadSeq: (tabId, seq) =>
      trackedGen.get(tabId) === wbResetGeneration && wbLoadSeqs.get(tabId) === seq,
    onDraftUpdated: (tabId, content) => getState().updateTabDraft(paneId, tabId, content),
  };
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
      lifetime: {},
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
        lifetime: {},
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

  openDbTabInPane: (paneId, req) => {
    const key =
      req.kind === 'db-table' || req.kind === 'db-designer'
        ? `db:${req.connectionId}:${req.kind}:${req.schemaName ?? ''}:${req.tableName ?? ''}`
        : `db:${req.connectionId}:${req.kind}:${req.forceNew ? Date.now() : 'singleton'}`;
    const currPane = get().panes[paneId];
    if (!currPane) {
      return usePeekStore.getState().openDbTab(req);
    }
    const existing = !req.forceNew ? currPane.tabs.find((t) => t.relPath === key) : undefined;
    if (existing) {
      set((s) => ({
        panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
          ...curr,
          activeTabId: existing.id,
          activeSelection: null,
          tabs: curr.tabs.map((t) =>
            t.id !== existing.id
              ? t
              : {
                  ...t,
                  title: req.title,
                  dbMeta: {
                    connectionId: req.connectionId,
                    schemaName: req.schemaName ?? t.dbMeta?.schemaName ?? null,
                    tableName: req.tableName ?? t.dbMeta?.tableName ?? null,
                    draftSql: req.draftSql ?? t.dbMeta?.draftSql ?? '',
                    initialFilters: req.initialFilters ?? t.dbMeta?.initialFilters,
                    initialSort:
                      req.initialSort !== undefined ? req.initialSort : t.dbMeta?.initialSort,
                    initialViewMode: req.initialViewMode ?? t.dbMeta?.initialViewMode,
                    queryNonce:
                      req.initialFilters !== undefined || req.initialSort !== undefined
                        ? (t.dbMeta?.queryNonce ?? 0) + 1
                        : t.dbMeta?.queryNonce,
                    viewModeNonce:
                      req.initialViewMode !== undefined
                        ? (t.dbMeta?.viewModeNonce ?? 0) + 1
                        : t.dbMeta?.viewModeNonce,
                    envTag: req.envTag ?? t.dbMeta?.envTag,
                  },
                },
          ),
        })),
      }));
      return existing.id;
    }
    const newId = `wb-tab-${++wbTabSeq}`;
    const newTab: GlassTabState = {
      lifetime: {},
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
        initialViewMode: req.initialViewMode,
        viewModeNonce: req.initialViewMode ? 1 : 0,
        envTag: req.envTag,
      },
    };
    set((s) => ({
      panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
        ...curr,
        tabs: [...curr.tabs, newTab],
        activeTabId: newId,
        activeSelection: null,
      })),
    }));
    return newId;
  },

  selectTab: (paneId, tabId) =>
    set((s) => ({
      panes: updateWorkbenchPane(s.panes, paneId, (pane) => {
        if (!pane.tabs.some((t) => t.id === tabId) || pane.activeTabId === tabId) return pane;
        return { ...pane, activeTabId: tabId, activeSelection: null };
      }),
    })),

  openFileInPane: async (paneId, relPath, opts) => {
    const pane = get().panes[paneId];
    if (!pane) return;
    const root = pane.projectRoot || useWorkspaceStore.getState().projectRoot;
    if (!root) return;
    const existing = pane.tabs.find((t) => t.relPath === relPath && t.commitHash === null);
    const requestedMode =
      opts?.mode ??
      (existing ? existing.viewMode : isBinaryImagePath(relPath) ? 'preview' : 'code');
    const requestedLine = opts?.line ?? null;
    if (existing) {
      set((s) => ({
        panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
          ...curr,
          activeTabId: existing.id,
          activeSelection: null,
          tabs:
            requestedLine !== null || requestedMode !== existing.viewMode
              ? updateTabById(curr.tabs, existing.id, (t) => ({
                  ...t,
                  viewMode: requestedMode,
                  kind:
                    requestedMode === 'diff'
                      ? 'diff'
                      : requestedMode === 'preview'
                        ? 'preview'
                        : 'code',
                  targetLine: requestedLine ?? t.targetLine,
                  jumpNonce: requestedLine !== null ? t.jumpNonce + 1 : t.jumpNonce,
                }))
              : curr.tabs,
        })),
      }));
      if (requestedMode !== existing.viewMode) {
        await get().setViewMode(paneId, existing.id, requestedMode);
      }
      return;
    }
    const ws = useWorkspaceStore.getState();
    const parsedSftp = parseSftpVirtualRoot(root);
    const remoteState = parsedSftp ? useRemoteStore.getState() : null;
    const matchedHost =
      parsedSftp && remoteState
        ? (remoteState.globalHosts.find((h) => h.id === parsedSftp.hostId) ??
          remoteState.hosts.find((h) => h.id === parsedSftp.hostId) ??
          null)
        : null;
    const sftpEnvTag =
      ws.workspaceKind === 'remote-sftp' ? ws.remoteEnvTag : (matchedHost?.envTag ?? null);
    const sftpHostLabel =
      ws.workspaceKind === 'remote-sftp' ? ws.remoteHostName : (matchedHost?.name ?? null);
    const newId = `wb-tab-${++wbTabSeq}`;
    const newTab: GlassTabState = {
      lifetime: {},
      id: newId,
      kind: requestedMode === 'diff' ? 'diff' : requestedMode === 'preview' ? 'preview' : 'code',
      title: basenameOfPath(relPath),
      relPath,
      viewMode: requestedMode,
      diffLayout: 'unified',
      diffScope: 'head',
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
      projectRoot: root,
      sftpEnvTag,
      sftpHostLabel,
      prodUnlocked: false,
    };
    const seq = nextWbLoadSeq(newId);
    const gen = wbResetGeneration;
    set((s) => ({
      panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
        ...curr,
        tabs: [...curr.tabs, newTab],
        activeTabId: newId,
        activeSelection: null,
      })),
    }));
    try {
      const loaded = await loadPeekPayload(root, relPath, requestedMode, 'head');
      if (wbResetGeneration !== gen || wbLoadSeqs.get(newId) !== seq) return;
      set((s) => ({
        panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
          ...curr,
          tabs: updateTabById(curr.tabs, newId, {
            loading: false,
            fileData: loaded.fileData,
            diffData: loaded.diffData,
            draftContent: loaded.content,
            savedContent: loaded.content,
            chunkState: loaded.chunkState,
          }),
        })),
      }));
    } catch (err: unknown) {
      if (wbResetGeneration !== gen || wbLoadSeqs.get(newId) !== seq) return;
      const errMsg = formatAppError(normalizeIpcError(err), translate());
      set((s) => ({
        panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
          ...curr,
          tabs: updateTabById(curr.tabs, newId, { loading: false, error: errMsg }),
        })),
      }));
    }
  },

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
    const { relPath, viewMode, targetLine, sftpEnvTag, sftpHostLabel } = target;
    const closedProjectRoot = target.projectRoot ?? pane.projectRoot;
    const closedDbTab = target.dbMeta ? { ...target, lifetime: {} } : null;
    pushClosedHistory({
      source: 'workbench',
      restore: async () => {
        if (get().panes[paneId]) {
          if (closedDbTab?.dbMeta) {
            const restoredId = `wb-tab-${++wbTabSeq}`;
            set((s) => ({
              panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
                ...curr,
                tabs: [...curr.tabs, { ...closedDbTab, id: restoredId, isDirty: false }],
                activeTabId: restoredId,
                activeSelection: null,
              })),
            }));
          } else {
            await get().openFileInPane(paneId, relPath, {
              mode: viewMode,
              line: targetLine,
            });
          }
          return true;
        }
        if (closedDbTab?.dbMeta) {
          usePeekStore.getState().openDbTab({
            kind: closedDbTab.kind as DbGlassTabKind,
            title: closedDbTab.title,
            connectionId: closedDbTab.dbMeta.connectionId,
            schemaName: closedDbTab.dbMeta.schemaName,
            tableName: closedDbTab.dbMeta.tableName,
            draftSql: closedDbTab.dbMeta.draftSql,
            initialFilters: closedDbTab.dbMeta.initialFilters,
            initialSort: closedDbTab.dbMeta.initialSort,
            envTag: closedDbTab.dbMeta.envTag,
          });
          return true;
        }
        await usePeekStore.getState().openFile(relPath, {
          projectRoot: closedProjectRoot,
          mode: viewMode,
          line: targetLine,
          ...(sftpEnvTag !== undefined ? { sftpEnvTag } : {}),
          ...(sftpHostLabel !== undefined ? { sftpHostLabel } : {}),
        });
        return true;
      },
    });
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

  saveTabById: async (paneId, tabId) =>
    saveTabDocument(makeWorkbenchAdapter(paneId, set, get), tabId),

  setViewMode: async (paneId, tabId, mode) =>
    setTabViewMode(makeWorkbenchAdapter(paneId, set, get), tabId, mode),

  setDiffLayout: (paneId, tabId, diffLayout) =>
    set((s) => ({
      panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
        ...curr,
        tabs: updateTabById(curr.tabs, tabId, { diffLayout }),
      })),
    })),

  setDiffScope: async (paneId, tabId, scope) =>
    setTabDiffScope(makeWorkbenchAdapter(paneId, set, get), tabId, scope),

  applyDiffHunk: async (paneId, tabId, patch, action) =>
    applyTabDiffHunk(makeWorkbenchAdapter(paneId, set, get), tabId, patch, action),

  loadFileChunk: async (paneId, tabId, direction) =>
    loadTabFileChunk(makeWorkbenchAdapter(paneId, set, get), tabId, direction),

  toggleTailFollow: async (paneId, tabId) =>
    toggleTabTailFollow(makeWorkbenchAdapter(paneId, set, get), tabId),

  refreshTailTab: async (paneId, tabId) =>
    refreshTabTail(makeWorkbenchAdapter(paneId, set, get), tabId),

  discardFile: async (paneId, tabId) =>
    discardTabChanges(makeWorkbenchAdapter(paneId, set, get), tabId),

  reloadFromDisk: async (paneId, tabId) =>
    reloadTabFromDisk(makeWorkbenchAdapter(paneId, set, get), tabId),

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

  setTabProdUnlocked: (paneId, tabId, unlocked) =>
    set((s) => ({
      panes: updateWorkbenchPane(s.panes, paneId, (curr) => ({
        ...curr,
        tabs: updateTabById(curr.tabs, tabId, { prodUnlocked: unlocked }),
      })),
    })),

  formatFile: async (paneId, tabId) =>
    formatTabDocument(makeWorkbenchAdapter(paneId, set, get), tabId),

  updateDbTabMetaByTabId: (tabId, patch) =>
    set((s) => {
      const next = { ...s.panes };
      let changed = false;
      for (const [paneId, pane] of Object.entries(s.panes)) {
        const target = pane.tabs.find((t) => t.id === tabId);
        if (!target?.dbMeta) continue;
        const unchanged = (Object.keys(patch) as Array<keyof DbGlassTabMeta>).every(
          (k) => target.dbMeta?.[k] === patch[k],
        );
        if (unchanged) continue;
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
    const label = await windowDetachPeek(
      pane.projectRoot,
      activeTab.relPath,
      activeTab.viewMode,
      activeTab.targetLine,
      sourceWindowLabel,
      fullState,
    );
    usePeekStore.getState().registerDetachedSession(label, {
      projectRoot: pane.projectRoot,
      relPath: activeTab.relPath,
      viewMode: activeTab.viewMode,
      targetLine: activeTab.targetLine,
      presentation: 'overlay',
    });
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
