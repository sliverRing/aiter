import { create } from 'zustand';

import type {
  AiSessionDetail,
  AiSessionSummary,
  CommandHistoryEntry,
  DraftHistoryEntry,
  HistoryScope,
  NamedLayoutTemplate,
  ProjectLastLayout,
  SessionCliKind,
  WorkspaceSnapshotRecord,
} from '@/core/contracts/generated';
import {
  historyAiSessionRead,
  historyAiSessionTogglePin,
  historyAiSessionsScan,
  historyCommandDelete,
  historyCommandsSearch,
  historyDraftDelete,
  historyDraftsSearch,
  historyLayoutDelete,
  historyLayoutSave,
  historyLayoutsList,
  historySnapshotDelete,
  historySnapshotSave,
  historySnapshotTogglePin,
  historySnapshotsList,
} from '@/core/ipc';

export type HistoryCenterTab = 'sessions' | 'commands' | 'drafts' | 'snapshots' | 'layouts';

interface HistoryState {
  open: boolean;
  activeTab: HistoryCenterTab;
  initialQuery: string;
  scope: HistoryScope;
  cliFilter: SessionCliKind | null;
  failedOnly: boolean;
  aiSessions: AiSessionSummary[];
  selectedSessionId: string | null;
  selectedSessionDetail: AiSessionDetail | null;
  detailLoading: boolean;
  commands: CommandHistoryEntry[];
  drafts: DraftHistoryEntry[];
  snapshots: WorkspaceSnapshotRecord[];
  layouts: NamedLayoutTemplate[];
  loading: boolean;
  setOpen: (open: boolean, tab?: HistoryCenterTab, query?: string) => void;
  setActiveTab: (tab: HistoryCenterTab) => void;
  setScope: (scope: HistoryScope) => void;
  setCliFilter: (cli: SessionCliKind | null) => void;
  setFailedOnly: (failedOnly: boolean) => void;
  loadSessions: (
    projectRoot: string | null,
    query?: string,
    scopeOverride?: HistoryScope,
    cliOverride?: SessionCliKind | null,
  ) => Promise<void>;
  selectSession: (id: string | null) => Promise<void>;
  togglePinSession: (id: string) => Promise<void>;
  loadCommands: (
    projectRoot: string | null,
    query?: string,
    failedOnlyOverride?: boolean,
  ) => Promise<void>;
  deleteCommand: (id: string) => Promise<void>;
  loadDrafts: (projectRoot: string | null, query?: string) => Promise<void>;
  deleteDraft: (id: string) => Promise<void>;
  load: (projectRoot: string | null) => Promise<void>;
  saveSnapshot: (
    projectRoot: string,
    layout: ProjectLastLayout,
    label: string | null,
    pinned: boolean,
  ) => Promise<WorkspaceSnapshotRecord>;
  togglePin: (snapshotId: string) => Promise<void>;
  deleteSnapshot: (snapshotId: string) => Promise<void>;
  saveLayout: (
    name: string,
    projectRoot: string | null,
    layout: ProjectLastLayout,
  ) => Promise<NamedLayoutTemplate>;
  deleteLayout: (templateId: string) => Promise<void>;
}

export const useHistoryStore = create<HistoryState>((set, get) => ({
  open: false,
  activeTab: 'sessions',
  initialQuery: '',
  scope: 'project',
  cliFilter: null,
  failedOnly: false,
  aiSessions: [],
  selectedSessionId: null,
  selectedSessionDetail: null,
  detailLoading: false,
  commands: [],
  drafts: [],
  snapshots: [],
  layouts: [],
  loading: false,
  setOpen: (open, tab, query) =>
    set((state) => ({
      open,
      activeTab: tab ?? (open ? 'sessions' : state.activeTab),
      initialQuery: query !== undefined ? query : open ? state.initialQuery : '',
    })),
  setActiveTab: (activeTab) => set({ activeTab }),
  setScope: (scope) => set({ scope }),
  setCliFilter: (cliFilter) => set({ cliFilter }),
  setFailedOnly: (failedOnly) => set({ failedOnly }),
  loadSessions: async (projectRoot, query, scopeOverride, cliOverride) => {
    set({ loading: true });
    try {
      const state = get();
      const scope = scopeOverride ?? state.scope;
      const cliFilter = cliOverride !== undefined ? cliOverride : state.cliFilter;
      const { selectedSessionId } = state;
      const effectiveScope: HistoryScope = !projectRoot && scope !== 'global' ? 'global' : scope;
      const aiSessions = await historyAiSessionsScan(
        effectiveScope,
        projectRoot,
        cliFilter,
        query ?? '',
        50,
      );
      const nextSelectedId = aiSessions.some((s) => s.id === selectedSessionId)
        ? selectedSessionId
        : (aiSessions[0]?.id ?? null);
      set({ aiSessions, selectedSessionId: nextSelectedId, loading: false });
      if (nextSelectedId) {
        await get().selectSession(nextSelectedId);
      } else {
        set({ selectedSessionDetail: null });
      }
    } catch {
      set({ loading: false });
    }
  },
  selectSession: async (id) => {
    if (!id) {
      set({ selectedSessionId: null, selectedSessionDetail: null, detailLoading: false });
      return;
    }
    set({ selectedSessionId: id, detailLoading: true });
    try {
      const detail = await historyAiSessionRead(id);
      if (get().selectedSessionId === id) {
        set({ selectedSessionDetail: detail, detailLoading: false });
      }
    } catch {
      if (get().selectedSessionId === id) {
        set({ selectedSessionDetail: null, detailLoading: false });
      }
    }
  },
  togglePinSession: async (id) => {
    const updated = await historyAiSessionTogglePin(id);
    set((state) => ({
      aiSessions: state.aiSessions.map((s) => (s.id === id ? updated : s)),
      selectedSessionDetail:
        state.selectedSessionDetail?.summary.id === id
          ? { ...state.selectedSessionDetail, summary: updated }
          : state.selectedSessionDetail,
    }));
  },
  loadCommands: async (projectRoot, query, failedOnlyOverride) => {
    set({ loading: true });
    try {
      const failedOnly = failedOnlyOverride ?? get().failedOnly;
      const commands = await historyCommandsSearch(query ?? '', projectRoot, failedOnly, 80);
      set({ commands, loading: false });
    } catch {
      set({ loading: false });
    }
  },
  deleteCommand: async (id) => {
    await historyCommandDelete(id);
    set((state) => ({ commands: state.commands.filter((c) => c.id !== id) }));
  },
  loadDrafts: async (projectRoot, query = '') => {
    set({ loading: true });
    try {
      const drafts = await historyDraftsSearch(query, projectRoot, 40);
      set({ drafts, loading: false });
    } catch {
      set({ loading: false });
    }
  },
  deleteDraft: async (id) => {
    await historyDraftDelete(id);
    set((state) => ({ drafts: state.drafts.filter((d) => d.id !== id) }));
  },
  load: async (projectRoot) => {
    set({ loading: true });
    try {
      const [snapshots, layouts] = await Promise.all([
        projectRoot ? historySnapshotsList(projectRoot) : Promise.resolve([]),
        historyLayoutsList(projectRoot),
      ]);
      set({ snapshots, layouts, loading: false });
    } catch {
      set({ loading: false });
    }
  },
  saveSnapshot: async (projectRoot, layout, label, pinned) => {
    const record = await historySnapshotSave(projectRoot, layout, label, pinned);
    await get().load(projectRoot);
    return record;
  },
  togglePin: async (snapshotId) => {
    const updated = await historySnapshotTogglePin(snapshotId);
    set((state) => ({
      snapshots: state.snapshots.map((item) => (item.id === snapshotId ? updated : item)),
    }));
  },
  deleteSnapshot: async (snapshotId) => {
    await historySnapshotDelete(snapshotId);
    set((state) => ({
      snapshots: state.snapshots.filter((item) => item.id !== snapshotId),
    }));
  },
  saveLayout: async (name, projectRoot, layout) => {
    const created = await historyLayoutSave(name, layout, projectRoot);
    set((state) => ({
      layouts: [created, ...state.layouts],
    }));
    return created;
  },
  deleteLayout: async (templateId) => {
    await historyLayoutDelete(templateId);
    set((state) => ({
      layouts: state.layouts.filter((item) => item.id !== templateId),
    }));
  },
}));
