import { create } from 'zustand';

import type {
  DockerContainerInfo,
  SftpBindHostResult,
  SshConfigHostPatchRequest,
  SshDiscoveredHost,
  SshHostConfig,
  SshHostSaveRequest,
  SshHostStats,
  SshHostTestResult,
  SshTunnelAcquireRequest,
  SshTunnelInfo,
  WindowOpenRemoteSftpResult,
} from '@/core/contracts/generated';
import { formatAppError, translate } from '@/core/i18n';
import {
  dockerListContainers,
  normalizeIpcError,
  sftpBindWindowHost,
  sftpHostStats,
  sshDiscoverProjectHosts,
  sshHostDelete,
  sshHostPatchPrefs,
  sshHostSave,
  sshHostTest,
  sshHostsList,
  sshTunnelAcquire,
  sshTunnelRelease,
  sshTunnelStatus,
  windowOpenRemoteSftp,
} from '@/core/ipc';
import { showToast } from '@/core/toast';

export type RemoteManagerTab = 'hosts' | 'tunnels' | 'docker';
export type SshWorkbenchSidebarTab = 'hosts' | 'sftp' | 'net';

interface RemoteState {
  managerOpen: boolean;
  editingModalHost: SshHostConfig | 'new' | null;
  activeTab: RemoteManagerTab;
  workbenchTab: SshWorkbenchSidebarTab;
  workbenchSearchFocusNonce: number;
  workbenchSftpBinding: SftpBindHostResult | null;
  workbenchSftpLockedHostId: string | null;
  activeScopeRoot: string | null;
  hosts: SshHostConfig[];
  globalHosts: SshHostConfig[];
  discoveredHosts: SshDiscoveredHost[];
  hostsLoaded: boolean;
  loadingHosts: boolean;
  dockerContainers: DockerContainerInfo[];
  loadingDocker: boolean;
  tunnels: SshTunnelInfo[];
  testingHostId: string | null;
  testResults: Record<string, SshHostTestResult>;
  remoteStats: SshHostStats | null;
  error: string | null;
  setManagerOpen: (open: boolean, tab?: RemoteManagerTab) => void;
  openHostEditorModal: (host: SshHostConfig | 'new') => void;
  setActiveTab: (tab: RemoteManagerTab) => void;
  setWorkbenchTab: (tab: SshWorkbenchSidebarTab) => void;
  focusWorkbenchSearch: () => void;
  setWorkbenchSftpLockedHostId: (hostId: string | null) => void;
  loadHosts: (projectRoot?: string | null) => Promise<SshHostConfig[]>;
  loadGlobalHosts: () => Promise<SshHostConfig[]>;
  discoverProjectHosts: (projectRoot: string) => Promise<SshDiscoveredHost[]>;
  loadDocker: () => Promise<DockerContainerInfo[]>;
  loadTunnels: () => Promise<SshTunnelInfo[]>;
  saveHost: (req: SshHostSaveRequest) => Promise<SshHostConfig>;
  patchHostPrefs: (req: SshConfigHostPatchRequest) => Promise<SshHostConfig>;
  deleteHost: (hostId: string) => Promise<void>;
  testHost: (hostId: string) => Promise<SshHostTestResult>;
  acquireTunnel: (req: SshTunnelAcquireRequest) => Promise<SshTunnelInfo>;
  releaseTunnel: (tunnelId: string) => Promise<boolean>;
  openSftpWindow: (
    hostId: string,
    remoteRoot?: string | null,
  ) => Promise<WindowOpenRemoteSftpResult>;
  bindWorkbenchSftpHost: (
    hostId: string,
    remoteRoot?: string | null,
  ) => Promise<SftpBindHostResult>;
  refreshRemoteStats: (
    hostId?: string | null,
    requireLiveSocket?: boolean,
  ) => Promise<SshHostStats | null>;
  clearRemoteStats: () => void;
}

export const useRemoteStore = create<RemoteState>((set, get) => ({
  managerOpen: false,
  editingModalHost: null,
  activeTab: 'hosts',
  workbenchTab: 'hosts',
  workbenchSearchFocusNonce: 0,
  workbenchSftpBinding: null,
  workbenchSftpLockedHostId: null,
  activeScopeRoot: null,
  hosts: [],
  globalHosts: [],
  discoveredHosts: [],
  hostsLoaded: false,
  loadingHosts: false,
  dockerContainers: [],
  loadingDocker: false,
  tunnels: [],
  testingHostId: null,
  testResults: {},
  remoteStats: null,
  error: null,

  setManagerOpen: (open, tab) => {
    set((state) => ({
      managerOpen: open,
      editingModalHost: open ? state.editingModalHost : null,
      activeTab: tab ?? state.activeTab,
    }));
    if (open) {
      void get().loadHosts(get().activeScopeRoot);
      void get().loadGlobalHosts();
      void get().loadTunnels();
      void get().loadDocker();
    }
  },

  openHostEditorModal: (host) => {
    set({
      managerOpen: true,
      activeTab: 'hosts',
      editingModalHost: host,
    });
    void get().loadHosts(get().activeScopeRoot);
    void get().loadGlobalHosts();
  },

  setActiveTab: (activeTab) => set({ activeTab }),
  setWorkbenchTab: (workbenchTab) => set({ workbenchTab }),
  focusWorkbenchSearch: () =>
    set((s) => ({
      workbenchTab: 'hosts',
      workbenchSearchFocusNonce: s.workbenchSearchFocusNonce + 1,
    })),
  setWorkbenchSftpLockedHostId: (workbenchSftpLockedHostId) => set({ workbenchSftpLockedHostId }),

  loadHosts: async (projectRoot) => {
    const scope = projectRoot !== undefined ? projectRoot : get().activeScopeRoot;
    set({ loadingHosts: true, activeScopeRoot: scope ?? null, error: null });
    try {
      const hosts = await sshHostsList(scope);
      set((s) => ({
        hosts,
        globalHosts: !scope || scope === '*' ? hosts : s.globalHosts,
        hostsLoaded: true,
        loadingHosts: false,
        error: null,
      }));
      return hosts;
    } catch (err: unknown) {
      const msg = formatAppError(normalizeIpcError(err), translate());
      set({ loadingHosts: false, error: msg });
      showToast(msg, 'error');
      return get().hosts;
    }
  },

  loadGlobalHosts: async () => {
    try {
      const globalHosts = await sshHostsList(null);
      set({ globalHosts });
      return globalHosts;
    } catch {
      return get().globalHosts;
    }
  },

  discoverProjectHosts: async (projectRoot) => {
    if (!projectRoot.trim()) {
      set({ discoveredHosts: [] });
      return [];
    }
    try {
      const discoveredHosts = await sshDiscoverProjectHosts(projectRoot);
      set({ discoveredHosts });
      return discoveredHosts;
    } catch {
      return [];
    }
  },

  loadDocker: async () => {
    set({ loadingDocker: true, error: null });
    try {
      const dockerContainers = await dockerListContainers();
      set({ dockerContainers, loadingDocker: false });
      return dockerContainers;
    } catch (err: unknown) {
      const msg = formatAppError(normalizeIpcError(err), translate());
      set({ loadingDocker: false, error: msg });
      showToast(msg, 'error');
      return [];
    }
  },

  loadTunnels: async () => {
    try {
      const tunnels = await sshTunnelStatus();
      set({ tunnels, error: null });
      return tunnels;
    } catch (err: unknown) {
      const msg = formatAppError(normalizeIpcError(err), translate());
      set({ error: msg });
      showToast(msg, 'error');
      return [];
    }
  },

  saveHost: async (req) => {
    const saved = await sshHostSave(req);
    await Promise.all([get().loadHosts(), get().loadGlobalHosts()]);
    return saved;
  },

  patchHostPrefs: async (req) => {
    const updated = await sshHostPatchPrefs(req);
    await Promise.all([get().loadHosts(), get().loadGlobalHosts()]);
    return updated;
  },

  deleteHost: async (hostId) => {
    await sshHostDelete(hostId);
    await Promise.all([get().loadHosts(), get().loadGlobalHosts()]);
  },

  testHost: async (hostId) => {
    set({ testingHostId: hostId });
    try {
      const res = await sshHostTest(hostId);
      set((state) => ({
        testingHostId: state.testingHostId === hostId ? null : state.testingHostId,
        testResults: { ...state.testResults, [hostId]: res },
      }));
      if (res.serverBanner === 'Git SSH' || res.serverBanner === 'SFTP Only') {
        void get().loadHosts();
        void get().loadGlobalHosts();
      }
      return res;
    } catch (err) {
      set((state) => ({
        testingHostId: state.testingHostId === hostId ? null : state.testingHostId,
      }));
      throw err;
    }
  },

  acquireTunnel: async (req) => {
    const info = await sshTunnelAcquire(req);
    await get().loadTunnels();
    return info;
  },

  releaseTunnel: async (tunnelId) => {
    const closed = await sshTunnelRelease(tunnelId);
    await get().loadTunnels();
    return closed;
  },

  openSftpWindow: async (hostId, remoteRoot) => windowOpenRemoteSftp(hostId, remoteRoot),

  bindWorkbenchSftpHost: async (hostId, remoteRoot) => {
    const binding = await sftpBindWindowHost(hostId, remoteRoot);
    set({ workbenchSftpBinding: binding });
    return binding;
  },

  refreshRemoteStats: async (hostId, requireLiveSocket) => {
    try {
      const remoteStats = await sftpHostStats(hostId, requireLiveSocket);
      set({ remoteStats });
      return remoteStats;
    } catch {
      return null;
    }
  },

  clearRemoteStats: () => set({ remoteStats: null }),
}));
