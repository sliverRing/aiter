import { create } from 'zustand';

import type {
  DockerContainerInfo,
  SshHostConfig,
  SshHostSaveRequest,
  SshHostStats,
  SshHostTestResult,
  SshTunnelAcquireRequest,
  SshTunnelInfo,
  WindowOpenRemoteSftpResult,
} from '@/core/contracts/generated';
import {
  dockerListContainers,
  sftpHostStats,
  sshHostDelete,
  sshHostSave,
  sshHostTest,
  sshHostsList,
  sshTunnelAcquire,
  sshTunnelRelease,
  sshTunnelStatus,
  windowOpenRemoteSftp,
} from '@/core/ipc';

export type RemoteManagerTab = 'hosts' | 'tunnels' | 'docker';

interface RemoteState {
  managerOpen: boolean;
  activeTab: RemoteManagerTab;
  hosts: SshHostConfig[];
  hostsLoaded: boolean;
  loadingHosts: boolean;
  dockerContainers: DockerContainerInfo[];
  loadingDocker: boolean;
  tunnels: SshTunnelInfo[];
  testingHostId: string | null;
  testResults: Record<string, SshHostTestResult>;
  remoteStats: SshHostStats | null;
  setManagerOpen: (open: boolean, tab?: RemoteManagerTab) => void;
  setActiveTab: (tab: RemoteManagerTab) => void;
  loadHosts: () => Promise<SshHostConfig[]>;
  loadDocker: () => Promise<DockerContainerInfo[]>;
  loadTunnels: () => Promise<SshTunnelInfo[]>;
  saveHost: (req: SshHostSaveRequest) => Promise<SshHostConfig>;
  deleteHost: (hostId: string) => Promise<void>;
  testHost: (hostId: string) => Promise<SshHostTestResult>;
  acquireTunnel: (req: SshTunnelAcquireRequest) => Promise<SshTunnelInfo>;
  releaseTunnel: (tunnelId: string) => Promise<boolean>;
  openSftpWindow: (
    hostId: string,
    remoteRoot?: string | null,
  ) => Promise<WindowOpenRemoteSftpResult>;
  refreshRemoteStats: () => Promise<SshHostStats | null>;
  clearRemoteStats: () => void;
}

export const useRemoteStore = create<RemoteState>((set, get) => ({
  managerOpen: false,
  activeTab: 'hosts',
  hosts: [],
  hostsLoaded: false,
  loadingHosts: false,
  dockerContainers: [],
  loadingDocker: false,
  tunnels: [],
  testingHostId: null,
  testResults: {},
  remoteStats: null,

  setManagerOpen: (open, tab) => {
    set((state) => ({
      managerOpen: open,
      activeTab: tab ?? state.activeTab,
    }));
    if (open) {
      void get().loadHosts();
      void get().loadTunnels();
      void get().loadDocker();
    }
  },

  setActiveTab: (activeTab) => set({ activeTab }),

  loadHosts: async () => {
    set({ loadingHosts: true });
    try {
      const hosts = await sshHostsList();
      set({ hosts, hostsLoaded: true, loadingHosts: false });
      return hosts;
    } catch {
      set({ loadingHosts: false });
      return get().hosts;
    }
  },

  loadDocker: async () => {
    set({ loadingDocker: true });
    try {
      const dockerContainers = await dockerListContainers();
      set({ dockerContainers, loadingDocker: false });
      return dockerContainers;
    } catch {
      set({ loadingDocker: false });
      return [];
    }
  },

  loadTunnels: async () => {
    try {
      const tunnels = await sshTunnelStatus();
      set({ tunnels });
      return tunnels;
    } catch {
      return [];
    }
  },

  saveHost: async (req) => {
    const saved = await sshHostSave(req);
    await get().loadHosts();
    return saved;
  },

  deleteHost: async (hostId) => {
    await sshHostDelete(hostId);
    await get().loadHosts();
  },

  testHost: async (hostId) => {
    set({ testingHostId: hostId });
    try {
      const res = await sshHostTest(hostId);
      set((state) => ({
        testingHostId: state.testingHostId === hostId ? null : state.testingHostId,
        testResults: { ...state.testResults, [hostId]: res },
      }));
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

  refreshRemoteStats: async () => {
    try {
      const remoteStats = await sftpHostStats();
      set({ remoteStats });
      return remoteStats;
    } catch {
      return null;
    }
  },

  clearRemoteStats: () => set({ remoteStats: null }),
}));
