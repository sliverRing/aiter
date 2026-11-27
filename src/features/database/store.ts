import { create } from 'zustand';

import type {
  DbConnectionConfig,
  DbConnectionSaveRequest,
  DbDiscoveredSource,
  DbDriverStatusItem,
  DbMcpStatus,
  DbSchemaTree,
  DbSessionStatus,
} from '@/core/contracts/generated';
import {
  dbConnect,
  dbConnectionDelete,
  dbConnectionSave,
  dbConnectionsList,
  dbDisconnect,
  dbDiscoverProjectSources,
  dbDriverStatus,
  dbMcpStatus,
  dbProdRelock,
  dbProdUnlock,
  dbSchemaTree,
  dbSessionStatus,
} from '@/core/ipc';

export interface DbModalState {
  connectionModalOpen: boolean;
  editingConnection: DbConnectionConfig | null;
  prefillSource: DbDiscoveredSource | null;
  diffModalOpen: boolean;
  transferModalOpen: boolean;
  transferInitialTable: {
    connectionId: string;
    schema: string | null;
    table: string | null;
  } | null;
  mcpModalOpen: boolean;
}

interface DatabaseState extends DbModalState {
  projectRoot: string | null;
  connections: DbConnectionConfig[];
  discoveredSources: DbDiscoveredSource[];
  drivers: DbDriverStatusItem[];
  sessions: Record<string, DbSessionStatus>;
  schemas: Record<string, DbSchemaTree>;
  loadingSchemas: Record<string, boolean>;
  mcpStatus: DbMcpStatus | null;
  loading: boolean;
  initForProject: (projectRoot: string | null) => Promise<void>;
  loadConnections: () => Promise<DbConnectionConfig[]>;
  loadDrivers: () => Promise<void>;
  loadMcpStatus: () => Promise<void>;
  discoverSources: (projectRoot: string) => Promise<void>;
  saveConnection: (req: DbConnectionSaveRequest) => Promise<DbConnectionConfig>;
  deleteConnection: (id: string) => Promise<void>;
  togglePinToProject: (conn: DbConnectionConfig, projectRoot: string) => Promise<void>;
  connectAndInspect: (connectionId: string, silent?: boolean) => Promise<DbSchemaTree | null>;
  disconnectConnection: (connectionId: string) => Promise<void>;
  refreshSchemaSilent: (connectionId: string) => Promise<void>;
  refreshAllConnectedSchemasSilent: () => Promise<void>;
  refreshSessionStatus: (connectionId: string) => Promise<void>;
  unlockProd: (connectionId: string, confirmName: string) => Promise<DbSessionStatus>;
  relockProd: (connectionId: string) => Promise<DbSessionStatus>;
  openConnectionModal: (
    editing?: DbConnectionConfig | null,
    prefill?: DbDiscoveredSource | null,
  ) => void;
  closeConnectionModal: () => void;
  setDiffModalOpen: (open: boolean) => void;
  openTransferModal: (
    ctx?: { connectionId: string; schema: string | null; table: string | null } | null,
  ) => void;
  closeTransferModal: () => void;
  setMcpModalOpen: (open: boolean) => void;
  resetProjectDiscovery: () => void;
}

export const useDatabaseStore = create<DatabaseState>((set, get) => ({
  projectRoot: null,
  connections: [],
  discoveredSources: [],
  drivers: [],
  sessions: {},
  schemas: {},
  loadingSchemas: {},
  mcpStatus: null,
  loading: false,
  connectionModalOpen: false,
  editingConnection: null,
  prefillSource: null,
  diffModalOpen: false,
  transferModalOpen: false,
  transferInitialTable: null,
  mcpModalOpen: false,

  initForProject: async (projectRoot) => {
    const changed = get().projectRoot !== projectRoot;
    if (changed) {
      set({
        projectRoot,
        connections: [],
        discoveredSources: [],
        sessions: {},
        schemas: {},
        loadingSchemas: {},
        mcpStatus: null,
      });
    } else {
      set({ projectRoot });
    }
    await get().loadConnections();
    if (projectRoot) {
      await get().discoverSources(projectRoot);
    } else {
      set({ discoveredSources: [] });
    }
  },

  loadConnections: async () => {
    const scopeRoot = get().projectRoot;
    set({ loading: true });
    try {
      const connections = await dbConnectionsList(scopeRoot);
      if (get().projectRoot === scopeRoot) {
        set({ connections, loading: false });
      }
      return connections;
    } catch {
      set({ loading: false });
      return get().connections;
    }
  },

  loadDrivers: async () => {
    try {
      const drivers = await dbDriverStatus();
      set({ drivers });
    } catch {
      // ignore transient probe errors
    }
  },

  loadMcpStatus: async () => {
    const scopeRoot = get().projectRoot;
    try {
      const mcpStatus = await dbMcpStatus(scopeRoot);
      if (get().projectRoot === scopeRoot) {
        set({ mcpStatus });
      }
    } catch {
      // ignore
    }
  },

  discoverSources: async (projectRoot) => {
    try {
      const discoveredSources = await dbDiscoverProjectSources(projectRoot);
      if (get().projectRoot === projectRoot) {
        set({ discoveredSources });
      }
    } catch {
      // ignore
    }
  },

  saveConnection: async (req) => {
    const saved = await dbConnectionSave(req);
    set((s) => {
      const idx = s.connections.findIndex((c) => c.id === saved.id);
      const next =
        idx >= 0
          ? s.connections.map((c) => (c.id === saved.id ? saved : c))
          : [...s.connections, saved];
      return { connections: next };
    });
    return saved;
  },

  deleteConnection: async (id) => {
    await dbConnectionDelete(id);
    set((s) => {
      const nextSessions = { ...s.sessions };
      const nextSchemas = { ...s.schemas };
      delete nextSessions[id];
      delete nextSchemas[id];
      return {
        connections: s.connections.filter((c) => c.id !== id),
        sessions: nextSessions,
        schemas: nextSchemas,
      };
    });
  },

  togglePinToProject: async (conn, projectRoot) => {
    const pinned = conn.pinnedProjectRoots.includes(projectRoot)
      ? conn.pinnedProjectRoots.filter((r) => r !== projectRoot)
      : [...conn.pinnedProjectRoots, projectRoot];
    await get().saveConnection({
      config: { ...conn, pinnedProjectRoots: pinned },
      password: null,
      clearPassword: false,
      tlsPassphrase: null,
      clearTlsPassphrase: false,
      discoveredSourceId: null,
    });
  },

  connectAndInspect: async (connectionId, silent = false) => {
    if (!silent) {
      set((s) => ({ loadingSchemas: { ...s.loadingSchemas, [connectionId]: true } }));
    }
    try {
      const session = await dbConnect(connectionId);
      const tree = await dbSchemaTree(connectionId);
      set((s) => ({
        sessions: { ...s.sessions, [connectionId]: session },
        schemas: { ...s.schemas, [connectionId]: tree },
        loadingSchemas: { ...s.loadingSchemas, [connectionId]: false },
      }));
      return tree;
    } catch (err) {
      set((s) => ({ loadingSchemas: { ...s.loadingSchemas, [connectionId]: false } }));
      if (!silent) throw err;
      return null;
    }
  },

  disconnectConnection: async (connectionId) => {
    await dbDisconnect(connectionId);
    set((s) => {
      const nextSessions = { ...s.sessions };
      const nextSchemas = { ...s.schemas };
      delete nextSessions[connectionId];
      delete nextSchemas[connectionId];
      return { sessions: nextSessions, schemas: nextSchemas };
    });
  },

  refreshSchemaSilent: async (connectionId) => {
    try {
      const status = await dbSessionStatus(connectionId);
      if (!status.connected) return;
      const tree = await dbSchemaTree(connectionId);
      set((s) => ({
        sessions: { ...s.sessions, [connectionId]: status },
        schemas: { ...s.schemas, [connectionId]: tree },
      }));
    } catch {
      // silent background refresh never pops intrusive modal
    }
  },

  refreshAllConnectedSchemasSilent: async () => {
    const ids = Object.entries(get().sessions)
      .filter(([, st]) => st.connected)
      .map(([id]) => id);
    await Promise.all(ids.map((id) => get().refreshSchemaSilent(id)));
  },

  refreshSessionStatus: async (connectionId) => {
    try {
      const status = await dbSessionStatus(connectionId);
      set((s) => ({ sessions: { ...s.sessions, [connectionId]: status } }));
    } catch {
      // ignore
    }
  },

  unlockProd: async (connectionId, confirmName) => {
    const status = await dbProdUnlock(connectionId, confirmName, 300);
    set((s) => ({ sessions: { ...s.sessions, [connectionId]: status } }));
    return status;
  },

  relockProd: async (connectionId) => {
    const status = await dbProdRelock(connectionId);
    set((s) => ({ sessions: { ...s.sessions, [connectionId]: status } }));
    return status;
  },

  openConnectionModal: (editing = null, prefill = null) =>
    set({
      connectionModalOpen: true,
      editingConnection: editing,
      prefillSource: prefill,
    }),

  closeConnectionModal: () =>
    set({
      connectionModalOpen: false,
      editingConnection: null,
      prefillSource: null,
    }),

  setDiffModalOpen: (diffModalOpen) => set({ diffModalOpen }),

  openTransferModal: (transferInitialTable = null) =>
    set({ transferModalOpen: true, transferInitialTable }),

  closeTransferModal: () => set({ transferModalOpen: false, transferInitialTable: null }),

  setMcpModalOpen: (mcpModalOpen) => set({ mcpModalOpen }),

  resetProjectDiscovery: () => set({ projectRoot: null, discoveredSources: [] }),
}));
