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
import { formatAppError, translate } from '@/core/i18n';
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
  normalizeIpcError,
} from '@/core/ipc';

export type HistoryCenterTab = 'sessions' | 'commands' | 'drafts' | 'snapshots';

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
  detailError: string | null;
  commands: CommandHistoryEntry[];
  drafts: DraftHistoryEntry[];
  snapshots: WorkspaceSnapshotRecord[];
  templates: NamedLayoutTemplate[];
  loading: boolean;
  error: string | null;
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
  loadSnapshotsAndTemplates: (projectRoot: string | null) => Promise<void>;
  saveSnapshot: (
    projectRoot: string,
    layout: ProjectLastLayout,
    label: string | null,
  ) => Promise<void>;
  togglePinSnapshot: (snapshotId: string) => Promise<void>;
  deleteSnapshot: (snapshotId: string) => Promise<void>;
  saveTemplate: (
    name: string,
    layout: ProjectLastLayout,
    projectRoot: string | null,
  ) => Promise<void>;
  deleteTemplate: (templateId: string) => Promise<void>;
}

let listRequestSeq = 0;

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
  detailError: null,
  commands: [],
  drafts: [],
  snapshots: [],
  templates: [],
  loading: false,
  error: null,
  setOpen: (open, tab, query) =>
    set((state) => ({
      open,
      activeTab: tab ?? (open ? 'sessions' : state.activeTab),
      initialQuery: query !== undefined ? query : open ? state.initialQuery : '',
    })),
  setActiveTab: (activeTab) => set({ activeTab, error: null }),
  setScope: (scope) => set({ scope }),
  setCliFilter: (cliFilter) => set({ cliFilter }),
  setFailedOnly: (failedOnly) => set({ failedOnly }),
  loadSessions: async (projectRoot, query, scopeOverride, cliOverride) => {
    const seq = ++listRequestSeq;
    set({ loading: true, error: null });
    try {
      const state = get();
      const scope = scopeOverride ?? state.scope;
      const cliFilter = cliOverride !== undefined ? cliOverride : state.cliFilter;
      const { selectedSessionId } = state;
      const effectiveScope: HistoryScope = !projectRoot
        ? 'global'
        : scope === 'global'
          ? 'project'
          : scope;
      const aiSessions = await historyAiSessionsScan(
        effectiveScope,
        projectRoot,
        cliFilter,
        query ?? '',
        50,
      );
      if (seq !== listRequestSeq) return;
      const nextSelectedId = aiSessions.some((s) => s.id === selectedSessionId)
        ? selectedSessionId
        : (aiSessions[0]?.id ?? null);
      set({ aiSessions, selectedSessionId: nextSelectedId, loading: false, error: null });
      if (nextSelectedId) {
        await get().selectSession(nextSelectedId);
      } else {
        set({ selectedSessionDetail: null, detailError: null });
      }
    } catch (err: unknown) {
      if (seq !== listRequestSeq) return;
      set({
        loading: false,
        error: formatAppError(normalizeIpcError(err), translate()),
      });
    }
  },
  selectSession: async (id) => {
    if (!id) {
      set({
        selectedSessionId: null,
        selectedSessionDetail: null,
        detailLoading: false,
        detailError: null,
      });
      return;
    }
    set({ selectedSessionId: id, detailLoading: true, detailError: null });
    try {
      const detail = await historyAiSessionRead(id);
      if (get().selectedSessionId === id) {
        set({ selectedSessionDetail: detail, detailLoading: false, detailError: null });
      }
    } catch (err: unknown) {
      if (get().selectedSessionId === id) {
        set({
          selectedSessionDetail: null,
          detailLoading: false,
          detailError: formatAppError(normalizeIpcError(err), translate()),
        });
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
    const seq = ++listRequestSeq;
    set({ loading: true, error: null });
    try {
      const failedOnly = failedOnlyOverride ?? get().failedOnly;
      const commands = await historyCommandsSearch(query ?? '', projectRoot, failedOnly, 80);
      if (seq !== listRequestSeq) return;
      set({ commands, loading: false, error: null });
    } catch (err: unknown) {
      if (seq !== listRequestSeq) return;
      set({
        loading: false,
        error: formatAppError(normalizeIpcError(err), translate()),
      });
    }
  },
  deleteCommand: async (id) => {
    await historyCommandDelete(id);
    set((state) => ({ commands: state.commands.filter((c) => c.id !== id) }));
  },
  loadDrafts: async (projectRoot, query = '') => {
    const seq = ++listRequestSeq;
    set({ loading: true, error: null });
    try {
      const drafts = await historyDraftsSearch(query, projectRoot, 40);
      if (seq !== listRequestSeq) return;
      set({ drafts, loading: false, error: null });
    } catch (err: unknown) {
      if (seq !== listRequestSeq) return;
      set({
        loading: false,
        error: formatAppError(normalizeIpcError(err), translate()),
      });
    }
  },
  deleteDraft: async (id) => {
    await historyDraftDelete(id);
    set((state) => ({ drafts: state.drafts.filter((d) => d.id !== id) }));
  },
  loadSnapshotsAndTemplates: async (projectRoot) => {
    const seq = ++listRequestSeq;
    set({ loading: true, error: null });
    try {
      const [snapshots, templates] = await Promise.all([
        projectRoot ? historySnapshotsList(projectRoot) : Promise.resolve([]),
        historyLayoutsList(projectRoot),
      ]);
      if (seq !== listRequestSeq) return;
      set({ snapshots, templates, loading: false, error: null });
    } catch (err: unknown) {
      if (seq !== listRequestSeq) return;
      set({
        loading: false,
        error: formatAppError(normalizeIpcError(err), translate()),
      });
    }
  },
  saveSnapshot: async (projectRoot, layout, label) => {
    const rec = await historySnapshotSave(projectRoot, layout, label, false);
    set((state) => ({ snapshots: [rec, ...state.snapshots.filter((s) => s.id !== rec.id)] }));
  },
  togglePinSnapshot: async (snapshotId) => {
    const updated = await historySnapshotTogglePin(snapshotId);
    set((state) => ({
      snapshots: state.snapshots.map((s) => (s.id === snapshotId ? updated : s)),
    }));
  },
  deleteSnapshot: async (snapshotId) => {
    await historySnapshotDelete(snapshotId);
    set((state) => ({ snapshots: state.snapshots.filter((s) => s.id !== snapshotId) }));
  },
  saveTemplate: async (name, layout, projectRoot) => {
    const tpl = await historyLayoutSave(name, layout, projectRoot);
    set((state) => ({ templates: [tpl, ...state.templates.filter((t) => t.id !== tpl.id)] }));
  },
  deleteTemplate: async (templateId) => {
    await historyLayoutDelete(templateId);
    set((state) => ({ templates: state.templates.filter((t) => t.id !== templateId) }));
  },
}));
