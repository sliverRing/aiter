import { create } from 'zustand';

import type {
  DirEntryNode,
  FsChangedEvent,
  FsEntryKind,
  GitFileStatus,
  GitStatusSnapshot,
} from '@/core/contracts/generated';
import {
  fsCreateEntry,
  fsReadDir,
  fsRenameEntry,
  fsRevealInOs,
  fsTrashEntry,
  gitStatus,
} from '@/core/ipc';
import { collectAffectedParentDirs, collectAncestorPaths } from './gitTreeHelpers';

export interface FlatTreeRow {
  node: DirEntryNode;
  depth: number;
  expanded: boolean;
}

export type InlineTreeAction =
  | { kind: 'create'; entryKind: FsEntryKind; parentDir: string }
  | { kind: 'rename'; node: DirEntryNode; parentDir: string };

export type SidebarViewMode = 'tree' | 'changes' | 'search' | 'database';

const PULSE_TTL_MS = 30_000;

const SIDEBAR_UI_KEY_PREFIX = 'aiter.sidebarUi:';
const VALID_SIDEBAR_VIEWS: ReadonlySet<string> = new Set(['tree', 'changes', 'search']);

function readSavedSidebarUi(projectRoot: string): {
  activeView: SidebarViewMode;
  expandedDirs: string[];
} | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(`${SIDEBAR_UI_KEY_PREFIX}${projectRoot}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { activeView?: unknown; expandedDirs?: unknown };
    const activeView: SidebarViewMode =
      typeof parsed.activeView === 'string' && VALID_SIDEBAR_VIEWS.has(parsed.activeView)
        ? (parsed.activeView as SidebarViewMode)
        : 'tree';
    const expandedDirs = Array.isArray(parsed.expandedDirs)
      ? parsed.expandedDirs.filter((d): d is string => typeof d === 'string' && d.length > 0)
      : [];
    return { activeView, expandedDirs: expandedDirs.slice(0, 40) };
  } catch {
    return null;
  }
}

function writeSavedSidebarUi(
  projectRoot: string | null,
  isRemoteMode: boolean,
  activeView: SidebarViewMode,
  expandedDirs: Record<string, boolean>,
): void {
  if (!projectRoot || isRemoteMode) return;
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const openList = Object.entries(expandedDirs)
      .filter(([dir, open]) => Boolean(dir) && open)
      .map(([dir]) => dir)
      .slice(0, 40);
    window.localStorage.setItem(
      `${SIDEBAR_UI_KEY_PREFIX}${projectRoot}`,
      JSON.stringify({ activeView, expandedDirs: openList }),
    );
  } catch {
    // ignore storage quota or sandboxed test environment errors
  }
}

interface TreeState {
  projectRoot: string | null;
  isRemoteMode: boolean;
  activeView: SidebarViewMode;
  childrenByDir: Record<string, DirEntryNode[]>;
  expandedDirs: Record<string, boolean>;
  showIgnored: boolean;
  filterQuery: string;
  selectedPath: string | null;
  inlineAction: InlineTreeAction | null;
  isGitRepo: boolean;
  gitBranch: string | null;
  gitEntries: Record<string, GitFileStatus>;
  gitStagedEntries: Record<string, GitFileStatus>;
  gitUnstagedEntries: Record<string, GitFileStatus>;
  gitAhead: number;
  gitBehind: number;
  gitUpstream: string | null;
  recentPulseByPath: Record<string, number>;
  initProject: (projectRoot: string, options?: { remote?: boolean }) => Promise<void>;
  reset: () => void;
  setActiveView: (view: SidebarViewMode) => void;
  refreshGitStatus: () => Promise<void>;
  applyGitStatusSnapshot: (snapshot: GitStatusSnapshot) => void;
  applyFsChanged: (event: FsChangedEvent) => void;
  loadDir: (relDir: string) => Promise<void>;
  toggleDir: (relDir: string) => Promise<void>;
  toggleShowIgnored: () => Promise<void>;
  setFilterQuery: (query: string) => void;
  setSelectedPath: (relPath: string | null) => void;
  revealPathInTree: (relPath: string) => Promise<void>;
  startInlineAction: (action: InlineTreeAction | null) => void;
  refreshDir: (relDir: string) => Promise<void>;
  refreshAllExpanded: () => Promise<void>;
  createEntry: (parentDir: string, name: string, kind: FsEntryKind) => Promise<void>;
  renameEntry: (oldRelPath: string, parentDir: string, newName: string) => Promise<void>;
  trashEntry: (relPath: string) => Promise<void>;
  revealEntry: (relPath: string) => Promise<void>;
}

function parentOf(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx === -1 ? '' : relPath.slice(0, idx);
}

export function flattenTreeRows(
  childrenByDir: Record<string, DirEntryNode[]>,
  expandedDirs: Record<string, boolean>,
  filterQuery: string,
): FlatTreeRow[] {
  const q = filterQuery.trim().toLowerCase();
  const rows: FlatTreeRow[] = [];

  const visit = (dir: string, depth: number) => {
    const list = childrenByDir[dir] ?? [];
    for (const node of list) {
      const expanded = Boolean(expandedDirs[node.relPath]);
      if (!q || node.name.toLowerCase().includes(q) || node.relPath.toLowerCase().includes(q)) {
        rows.push({ node, depth, expanded });
      }
      if (node.isDir && (expanded || q.length > 0) && childrenByDir[node.relPath]) {
        visit(node.relPath, depth + 1);
      }
    }
  };
  visit('', 0);
  return rows;
}

export function createTreeStore() {
  let pulsePruneTimer: ReturnType<typeof setTimeout> | null = null;
  let gitRefresh: { pending: boolean; done: Promise<void> } | null = null;
  const dirLoadSeqMap = new Map<string, number>();

  const schedulePulsePrune = (
    get: () => TreeState,
    set: (partial: Partial<TreeState>) => void,
  ): void => {
    if (pulsePruneTimer !== null) {
      clearTimeout(pulsePruneTimer);
      pulsePruneTimer = null;
    }
    const entries = Object.entries(get().recentPulseByPath);
    if (entries.length === 0) return;
    const now = Date.now();
    let earliest = Number.POSITIVE_INFINITY;
    for (const [, expiresAt] of entries) {
      if (expiresAt < earliest) earliest = expiresAt;
    }
    const delayMs = Math.max(120, earliest - now + 30);
    pulsePruneTimer = setTimeout(() => {
      pulsePruneTimer = null;
      const cutoff = Date.now();
      const next: Record<string, number> = {};
      for (const [pathKey, expiresAt] of Object.entries(get().recentPulseByPath)) {
        if (expiresAt > cutoff) next[pathKey] = expiresAt;
      }
      set({ recentPulseByPath: next });
      if (Object.keys(next).length > 0) {
        schedulePulsePrune(get, set);
      }
    }, delayMs);
  };

  return create<TreeState>((set, get) => ({
    projectRoot: null,
    isRemoteMode: false,
    activeView: 'tree',
    childrenByDir: {},
    expandedDirs: {},
    showIgnored: true,
    filterQuery: '',
    selectedPath: null,
    inlineAction: null,
    isGitRepo: false,
    gitBranch: null,
    gitEntries: {},
    gitStagedEntries: {},
    gitUnstagedEntries: {},
    gitAhead: 0,
    gitBehind: 0,
    gitUpstream: null,
    recentPulseByPath: {},

    initProject: async (projectRoot, options) => {
      gitRefresh = null;
      const remote = Boolean(options?.remote);
      if (pulsePruneTimer !== null) {
        clearTimeout(pulsePruneTimer);
        pulsePruneTimer = null;
      }
      const savedUi = remote ? null : readSavedSidebarUi(projectRoot);
      const restoredExpanded: Record<string, boolean> = {};
      if (savedUi) {
        for (const dir of savedUi.expandedDirs) restoredExpanded[dir] = true;
      }
      set({
        projectRoot,
        isRemoteMode: remote,
        activeView: savedUi?.activeView ?? 'tree',
        childrenByDir: {},
        expandedDirs: restoredExpanded,
        selectedPath: null,
        inlineAction: null,
        isGitRepo: false,
        gitBranch: null,
        gitEntries: {},
        gitStagedEntries: {},
        gitUnstagedEntries: {},
        gitAhead: 0,
        gitBehind: 0,
        gitUpstream: null,
        recentPulseByPath: {},
      });
      await get().loadDir('');
      if (get().projectRoot !== projectRoot || get().isRemoteMode !== remote) return;
      if (!remote && savedUi && savedUi.expandedDirs.length > 0) {
        await Promise.all(
          savedUi.expandedDirs.map((dir) =>
            get()
              .loadDir(dir)
              .catch(() => {}),
          ),
        );
      } else {
        const top = get().childrenByDir[''] ?? [];
        if (!remote && top.some((n) => n.isDir && n.relPath === 'src')) {
          await get().toggleDir('src');
        }
      }
      if (!remote && get().projectRoot === projectRoot) {
        void get().refreshGitStatus();
      }
    },

    setActiveView: (activeView) =>
      set((state) => {
        const nextView = activeView === 'changes' && !state.isGitRepo ? 'tree' : activeView;
        writeSavedSidebarUi(state.projectRoot, state.isRemoteMode, nextView, state.expandedDirs);
        return { activeView: nextView };
      }),

    refreshGitStatus: () => {
      const { projectRoot: root, isRemoteMode } = get();
      if (!root || isRemoteMode) return Promise.resolve();
      if (gitRefresh) {
        gitRefresh.pending = true;
        return gitRefresh.done;
      }
      const request = { pending: false, done: Promise.resolve() };
      gitRefresh = request;
      request.done = (async () => {
        try {
          do {
            request.pending = false;
            const snapshot = await gitStatus(root).catch(() => null);
            if (gitRefresh !== request) return;
            if (snapshot) get().applyGitStatusSnapshot(snapshot);
          } while (request.pending);
        } finally {
          if (gitRefresh === request) gitRefresh = null;
        }
      })();
      return request.done;
    },

    applyGitStatusSnapshot: (snapshot) =>
      set((state) => ({
        isGitRepo: snapshot.isRepo,
        gitBranch: snapshot.isRepo ? snapshot.branch : null,
        gitEntries: snapshot.isRepo ? snapshot.entries : {},
        gitStagedEntries: snapshot.isRepo ? (snapshot.stagedEntries ?? {}) : {},
        gitUnstagedEntries: snapshot.isRepo ? (snapshot.unstagedEntries ?? {}) : {},
        gitAhead: snapshot.isRepo ? (snapshot.ahead ?? 0) : 0,
        gitBehind: snapshot.isRepo ? (snapshot.behind ?? 0) : 0,
        gitUpstream: snapshot.isRepo ? (snapshot.upstream ?? null) : null,
        activeView: !snapshot.isRepo && state.activeView === 'changes' ? 'tree' : state.activeView,
      })),

    applyFsChanged: (event) => {
      const { projectRoot, childrenByDir, expandedDirs, recentPulseByPath } = get();
      if (
        !projectRoot ||
        event.projectRoot.replace(/\/+$/, '') !== projectRoot.replace(/\/+$/, '')
      ) {
        return;
      }
      const expiresAt = Date.now() + PULSE_TTL_MS;
      const nextPulse = { ...recentPulseByPath };
      for (const rel of [...event.modified, ...event.created]) {
        nextPulse[rel] = expiresAt;
        for (const ancestor of collectAncestorPaths(rel)) {
          nextPulse[ancestor] = expiresAt;
        }
      }
      for (const rel of event.removed) {
        delete nextPulse[rel];
      }
      set({ recentPulseByPath: nextPulse });
      schedulePulsePrune(get, set);

      const affectedDirs = collectAffectedParentDirs([
        ...event.modified,
        ...event.created,
        ...event.removed,
      ]);
      for (const dir of affectedDirs) {
        if (dir === '' || expandedDirs[dir] || Boolean(childrenByDir[dir])) {
          void get().loadDir(dir);
        }
      }
    },

    loadDir: async (relDir) => {
      const { projectRoot, showIgnored } = get();
      if (!projectRoot) return;
      const reqKey = `${projectRoot}::${relDir}`;
      const seq = (dirLoadSeqMap.get(reqKey) ?? 0) + 1;
      dirLoadSeqMap.set(reqKey, seq);
      const entries = await fsReadDir(projectRoot, relDir, showIgnored);
      if (dirLoadSeqMap.get(reqKey) !== seq || get().projectRoot !== projectRoot) return;
      set((state) => ({
        childrenByDir: { ...state.childrenByDir, [relDir]: entries },
      }));
    },

    toggleDir: async (relDir) => {
      const nextExpanded = !get().expandedDirs[relDir];
      set((state) => {
        const updated = { ...state.expandedDirs, [relDir]: nextExpanded };
        writeSavedSidebarUi(state.projectRoot, state.isRemoteMode, state.activeView, updated);
        return {
          expandedDirs: updated,
          selectedPath: relDir,
        };
      });
      if (nextExpanded && !get().childrenByDir[relDir]) {
        await get().loadDir(relDir);
      }
    },

    toggleShowIgnored: async () => {
      set((state) => ({ showIgnored: !state.showIgnored }));
      await get().refreshAllExpanded();
    },

    setFilterQuery: (filterQuery) => set({ filterQuery }),
    setSelectedPath: (selectedPath) => set({ selectedPath }),
    startInlineAction: (inlineAction) => set({ inlineAction }),

    refreshDir: async (relDir) => {
      await get().loadDir(relDir);
    },

    refreshAllExpanded: async () => {
      const { expandedDirs } = get();
      const dirs = ['', ...Object.keys(expandedDirs).filter((k) => expandedDirs[k])];
      await Promise.all(dirs.map((d) => get().loadDir(d)));
    },

    createEntry: async (parentDir, name, kind) => {
      const root = get().projectRoot;
      const trimmed = name.trim().replace(/^\/+/, '');
      if (!root || !trimmed) return;
      const relPath = parentDir ? `${parentDir}/${trimmed}` : trimmed;
      await fsCreateEntry(root, relPath, kind);
      set({ inlineAction: null, selectedPath: relPath });
      if (parentDir) {
        set((s) => ({ expandedDirs: { ...s.expandedDirs, [parentDir]: true } }));
      }
      await get().loadDir(parentDir);
    },

    renameEntry: async (oldRelPath, parentDir, newName) => {
      const root = get().projectRoot;
      const trimmed = newName.trim();
      if (!root || !trimmed) {
        set({ inlineAction: null });
        return;
      }
      const newRel = parentDir ? `${parentDir}/${trimmed}` : trimmed;
      if (newRel === oldRelPath) {
        set({ inlineAction: null });
        return;
      }
      await fsRenameEntry(root, oldRelPath, newRel);
      set({ inlineAction: null, selectedPath: newRel });
      await get().loadDir(parentDir);
    },

    trashEntry: async (relPath) => {
      const root = get().projectRoot;
      if (!root) return;
      await fsTrashEntry(root, relPath);
      if (get().selectedPath === relPath) set({ selectedPath: null });
      await get().loadDir(parentOf(relPath));
    },

    revealEntry: async (relPath) => {
      const root = get().projectRoot;
      if (!root) return;
      await fsRevealInOs(root, relPath);
    },

    revealPathInTree: async (relPath) => {
      const parts = relPath.split('/');
      let acc = '';
      for (let i = 0; i < parts.length - 1; i += 1) {
        acc = acc ? `${acc}/${parts[i]}` : (parts[i] ?? '');
        if (acc) {
          set((s) => ({ expandedDirs: { ...s.expandedDirs, [acc]: true } }));
          if (!get().childrenByDir[acc]) {
            await get().loadDir(acc);
          }
        }
      }
      set({ selectedPath: relPath });
    },

    reset: () => {
      gitRefresh = null;
      if (pulsePruneTimer !== null) {
        clearTimeout(pulsePruneTimer);
        pulsePruneTimer = null;
      }
      set({
        projectRoot: null,
        activeView: 'tree',
        childrenByDir: {},
        expandedDirs: {},
        filterQuery: '',
        selectedPath: null,
        inlineAction: null,
        isGitRepo: false,
        gitBranch: null,
        gitEntries: {},
        gitStagedEntries: {},
        gitUnstagedEntries: {},
        gitAhead: 0,
        gitBehind: 0,
        gitUpstream: null,
        recentPulseByPath: {},
      });
    },
  }));
}

export const useTreeStore = createTreeStore();
export const useSftpTreeStore = createTreeStore();
