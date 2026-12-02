import { create } from 'zustand';

import type {
  ProjectConfig,
  ProjectLastLayout,
  ProjectSummary,
  SshEnvTag,
  WindowOpenProjectResult,
  WorkspaceKind,
} from '@/core/contracts/generated';
import {
  getCurrentWindowLabel,
  pickProjectFolder,
  projectGetConfig,
  projectListRecent,
  projectRemoveRecent,
  projectSaveConfig,
  windowCloseCleanup,
  windowMarkDbWorkbench,
  windowMarkScratch,
  windowMarkSshWorkbench,
  windowOpenProject,
  windowRegisterProject,
  windowSetTitle,
} from '@/core/ipc';
import { isRemoteFsRoot } from '@/core/sftpVirtualRoot';
import { abbreviatePath, resolveHomeFallback } from '@/core/utils';

import type { ShortcutSurfaceContext } from '@/core/shortcuts/contextualShortcuts';

export type SettingsTabId = 'general' | 'appearance' | 'cli' | 'advanced';
export type ProjectRailDomain = 'project' | 'remote' | 'database';

let pickingFolder = false;
let layoutPersistSeq = 0;

export interface ConfirmRequest {
  title: string;
  body: string;
  confirmLabel?: string | undefined;
  cancelLabel?: string | undefined;
  requireConfirmText?: string | undefined;
  onConfirm: () => void;
}

interface WorkspaceState {
  windowLabel: string;
  workspaceKind: WorkspaceKind;
  homeDir: string;
  scratchInitialCwd: string | null;
  remoteHostId: string | null;
  remoteHostName: string | null;
  remoteEnvTag: SshEnvTag | null;
  followTerminalCwd: boolean;
  showRemoteStats: boolean;
  dbTerminalOpen: boolean;
  bootReady: boolean;
  projectRoot: string | null;
  projectConfig: ProjectConfig | null;
  recentProjects: ProjectSummary[];
  activeRailDomain: ProjectRailDomain;
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  sidebarResizing: boolean;
  quickOpenVisible: boolean;
  commandPaletteVisible: boolean;
  settingsOpen: boolean;
  settingsTab: SettingsTabId;
  skinSwitcherOpen: boolean;
  shortcutsModalOpen: boolean;
  shortcutsInitialContext: ShortcutSurfaceContext | null;
  confirmRequest: ConfirmRequest | null;
  setHomeDir: (homeDir: string) => void;
  enterScratchHome: (homeDir: string, initialCwd?: string | null) => void;
  enterDatabaseWorkbench: () => void;
  enterSshWorkbench: () => void;
  toggleDbTerminal: () => void;
  setDbTerminalOpen: (open: boolean) => void;
  initRemoteSftp: (
    hostId: string,
    hostName: string,
    remoteRoot: string,
    envTag?: SshEnvTag | null,
  ) => void;
  setRemoteRoot: (remoteRoot: string) => void;
  toggleFollowTerminalCwd: () => void;
  toggleShowRemoteStats: () => void;
  returnToWelcome: () => Promise<void>;
  initWindow: (initialProjectRoot: string | null) => Promise<ProjectConfig | null>;
  loadRecentProjects: () => Promise<void>;
  openProjectPath: (path: string, mode: 'replace' | 'new-window') => Promise<ProjectConfig | null>;
  openProjectWindow: (
    path: string,
    mode: 'replace' | 'new-window',
  ) => Promise<WindowOpenProjectResult>;
  browseAndOpenProject: (mode: 'replace' | 'new-window') => Promise<ProjectConfig | null>;
  removeRecent: (path: string) => Promise<void>;
  setActiveRailDomain: (domain: ProjectRailDomain) => void;
  selectRailDomain: (domain: ProjectRailDomain) => void;
  toggleSidebar: () => void;
  setSidebarWidth: (width: number, persist?: boolean) => void;
  setSidebarResizing: (resizing: boolean) => void;
  toggleAutoLaunchPreset: (presetId: string) => Promise<void>;
  setTrustLocalBinaries: (trusted: boolean) => Promise<void>;
  persistLastLayout: (layout: ProjectLastLayout) => Promise<void>;
  setQuickOpenVisible: (visible: boolean) => void;
  setCommandPaletteVisible: (visible: boolean) => void;
  openSettings: (tab?: SettingsTabId) => void;
  closeSettings: () => void;
  setSettingsTab: (tab: SettingsTabId) => void;
  setSkinSwitcherOpen: (open: boolean) => void;
  openShortcutsModal: (ctx?: ShortcutSurfaceContext | null) => void;
  closeShortcutsModal: () => void;
  requestConfirm: (req: ConfirmRequest) => void;
  clearConfirm: () => void;
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  windowLabel: getCurrentWindowLabel(),
  workspaceKind: 'welcome',
  homeDir: '',
  scratchInitialCwd: null,
  remoteHostId: null,
  remoteHostName: null,
  remoteEnvTag: null,
  followTerminalCwd: false,
  showRemoteStats: true,
  dbTerminalOpen: false,
  bootReady: false,
  projectRoot: null,
  projectConfig: null,
  recentProjects: [],
  activeRailDomain: 'project',
  sidebarWidth: 240,
  sidebarCollapsed: false,
  sidebarResizing: false,
  quickOpenVisible: false,
  commandPaletteVisible: false,
  settingsOpen: false,
  settingsTab: 'general',
  skinSwitcherOpen: false,
  shortcutsModalOpen: false,
  shortcutsInitialContext: null,
  confirmRequest: null,
  setHomeDir: (homeDir) => set({ homeDir }),
  enterScratchHome: (homeDir, initialCwd) => {
    const label = get().windowLabel;
    const resolvedHome = resolveHomeFallback(homeDir || get().homeDir);
    const scratchTitle = resolvedHome ? `Aiter — ${abbreviatePath(resolvedHome)}` : 'Aiter — Home';
    set({
      workspaceKind: 'scratch-home',
      homeDir: resolvedHome,
      scratchInitialCwd: initialCwd?.trim() ? initialCwd.trim() : null,
      remoteHostId: null,
      remoteHostName: null,
      remoteEnvTag: null,
      bootReady: true,
      projectRoot: null,
      projectConfig: null,
      sidebarCollapsed: true,
    });
    void windowMarkScratch(label, initialCwd ?? (resolvedHome || undefined)).catch(() => {});
    void windowSetTitle(label, scratchTitle).catch(() => {});
  },
  enterDatabaseWorkbench: () => {
    const label = get().windowLabel;
    set({
      workspaceKind: 'database-workbench',
      scratchInitialCwd: null,
      remoteHostId: null,
      remoteHostName: null,
      remoteEnvTag: null,
      dbTerminalOpen: false,
      bootReady: true,
      projectRoot: null,
      projectConfig: null,
      sidebarCollapsed: false,
    });
    void windowMarkDbWorkbench(label).catch(() => {});
    void windowSetTitle(label, 'Aiter — Database').catch(() => {});
  },
  enterSshWorkbench: () => {
    const label = get().windowLabel;
    set({
      workspaceKind: 'ssh-workbench',
      scratchInitialCwd: null,
      remoteHostId: null,
      remoteHostName: null,
      remoteEnvTag: null,
      followTerminalCwd: true,
      bootReady: true,
      projectRoot: null,
      projectConfig: null,
      sidebarCollapsed: false,
    });
    void windowMarkSshWorkbench(label).catch(() => {});
    void windowSetTitle(label, 'Aiter — SSH').catch(() => {});
  },
  toggleDbTerminal: () => set((s) => ({ dbTerminalOpen: !s.dbTerminalOpen })),
  setDbTerminalOpen: (dbTerminalOpen) => set({ dbTerminalOpen }),
  initRemoteSftp: (hostId, hostName, remoteRoot, envTag = null) => {
    const label = get().windowLabel;
    set({
      workspaceKind: 'remote-sftp',
      remoteHostId: hostId,
      remoteHostName: hostName,
      remoteEnvTag: envTag,
      projectRoot: remoteRoot,
      projectConfig: null,
      scratchInitialCwd: null,
      sidebarCollapsed: false,
      bootReady: true,
    });
    void windowSetTitle(label, `Aiter SFTP — ${hostName} (${remoteRoot})`).catch(() => {});
  },
  setRemoteRoot: (remoteRoot) => {
    const { windowLabel, remoteHostName } = get();
    set({ projectRoot: remoteRoot });
    if (remoteHostName) {
      void windowSetTitle(windowLabel, `Aiter SFTP — ${remoteHostName} (${remoteRoot})`).catch(
        () => {},
      );
    }
  },
  toggleFollowTerminalCwd: () => set((s) => ({ followTerminalCwd: !s.followTerminalCwd })),
  toggleShowRemoteStats: () => set((s) => ({ showRemoteStats: !s.showRemoteStats })),
  returnToWelcome: async () => {
    const label = get().windowLabel;
    await windowCloseCleanup(label).catch(() => {});
    await windowRegisterProject(label, null).catch(() => {});
    set({
      workspaceKind: 'welcome',
      scratchInitialCwd: null,
      remoteHostId: null,
      remoteHostName: null,
      remoteEnvTag: null,
      bootReady: true,
      projectRoot: null,
      projectConfig: null,
      quickOpenVisible: false,
      commandPaletteVisible: false,
      confirmRequest: null,
    });
    await get()
      .loadRecentProjects()
      .catch(() => {});
  },
  initWindow: async (initialProjectRoot) => {
    const label = getCurrentWindowLabel();
    set({ windowLabel: label });
    const cfg = await windowRegisterProject(label, initialProjectRoot);
    if (cfg) {
      set({
        workspaceKind: 'local-project',
        activeRailDomain: 'project',
        scratchInitialCwd: null,
        bootReady: true,
        projectRoot: cfg.path,
        projectConfig: cfg,
        sidebarWidth: cfg.sidebarWidth,
        sidebarCollapsed: cfg.sidebarCollapsed,
      });
      return cfg;
    }
    set({
      workspaceKind: 'welcome',
      scratchInitialCwd: null,
      bootReady: true,
      projectRoot: null,
      projectConfig: null,
    });
    await get().loadRecentProjects();
    return null;
  },
  loadRecentProjects: async () => {
    const recentProjects = await projectListRecent();
    set({ recentProjects });
  },
  openProjectWindow: async (path, mode) => {
    const label = get().windowLabel;
    const res = await windowOpenProject(path, mode === 'replace' ? label : null);
    if (!res.created && res.windowLabel === label) {
      const cfg = await projectGetConfig(res.projectRoot);
      set({
        workspaceKind: 'local-project',
        activeRailDomain: 'project',
        scratchInitialCwd: null,
        bootReady: true,
        projectRoot: cfg.path,
        projectConfig: cfg,
        sidebarWidth: cfg.sidebarWidth,
        sidebarCollapsed: cfg.sidebarCollapsed,
      });
      return res;
    }
    await get().loadRecentProjects();
    return res;
  },
  openProjectPath: async (path, mode) => {
    const label = get().windowLabel;
    const res = await get().openProjectWindow(path, mode);
    if (!res.created && res.windowLabel === label) {
      return get().projectConfig;
    }
    return null;
  },
  browseAndOpenProject: async (mode) => {
    if (pickingFolder) return null;
    pickingFolder = true;
    try {
      const selected = await pickProjectFolder();
      if (!selected) return null;
      return await get().openProjectPath(selected, mode);
    } finally {
      pickingFolder = false;
    }
  },
  removeRecent: async (path) => {
    await projectRemoveRecent(path);
    await get().loadRecentProjects();
  },
  setActiveRailDomain: (domain) => {
    const wasCollapsed = get().sidebarCollapsed;
    set({ activeRailDomain: domain, sidebarCollapsed: false });
    const { projectRoot, workspaceKind } = get();
    if (wasCollapsed && projectRoot && !isRemoteFsRoot(workspaceKind, projectRoot)) {
      void projectSaveConfig(projectRoot, {
        autoLaunchPresetId: null,
        clearAutoLaunch: null,
        sidebarWidth: null,
        sidebarCollapsed: false,
        lastLayout: null,
        customPresets: null,
        trustLocalBinaries: null,
      });
    }
  },
  selectRailDomain: (domain) => {
    if (get().activeRailDomain === domain) {
      get().toggleSidebar();
    } else {
      get().setActiveRailDomain(domain);
    }
  },
  toggleSidebar: () => {
    const next = !get().sidebarCollapsed;
    set({ sidebarCollapsed: next });
    const { projectRoot, workspaceKind } = get();
    if (projectRoot && !isRemoteFsRoot(workspaceKind, projectRoot)) {
      void projectSaveConfig(projectRoot, {
        autoLaunchPresetId: null,
        clearAutoLaunch: null,
        sidebarWidth: null,
        sidebarCollapsed: next,
        lastLayout: null,
        customPresets: null,
        trustLocalBinaries: null,
      });
    }
  },
  setSidebarWidth: (width, persist = false) => {
    const clamped = Math.min(420, Math.max(180, Math.round(width)));
    set({ sidebarWidth: clamped });
    const { projectRoot, workspaceKind } = get();
    if (persist && projectRoot && !isRemoteFsRoot(workspaceKind, projectRoot)) {
      void projectSaveConfig(projectRoot, {
        autoLaunchPresetId: null,
        clearAutoLaunch: null,
        sidebarWidth: clamped,
        sidebarCollapsed: null,
        lastLayout: null,
        customPresets: null,
        trustLocalBinaries: null,
      });
    }
  },
  setSidebarResizing: (sidebarResizing) => set({ sidebarResizing }),
  toggleAutoLaunchPreset: async (presetId) => {
    const { projectRoot, projectConfig, workspaceKind } = get();
    if (!projectRoot || !projectConfig || isRemoteFsRoot(workspaceKind, projectRoot)) return;
    const isSame = projectConfig.autoLaunchPresetId === presetId;
    const updated = await projectSaveConfig(projectRoot, {
      autoLaunchPresetId: isSame ? null : presetId,
      clearAutoLaunch: isSame,
      sidebarWidth: null,
      sidebarCollapsed: null,
      lastLayout: null,
      customPresets: null,
      trustLocalBinaries: null,
    });
    set({ projectConfig: updated });
  },
  setTrustLocalBinaries: async (trusted) => {
    const { projectRoot, projectConfig, workspaceKind } = get();
    if (!projectRoot || !projectConfig || isRemoteFsRoot(workspaceKind, projectRoot)) return;
    const updated = await projectSaveConfig(projectRoot, {
      autoLaunchPresetId: null,
      clearAutoLaunch: null,
      sidebarWidth: null,
      sidebarCollapsed: null,
      lastLayout: null,
      customPresets: null,
      trustLocalBinaries: trusted,
    });
    set({ projectConfig: updated });
  },
  persistLastLayout: async (lastLayout) => {
    const { projectRoot, workspaceKind } = get();
    if (!projectRoot || isRemoteFsRoot(workspaceKind, projectRoot)) return;
    const mySeq = ++layoutPersistSeq;
    const updated = await projectSaveConfig(projectRoot, {
      autoLaunchPresetId: null,
      clearAutoLaunch: null,
      sidebarWidth: null,
      sidebarCollapsed: null,
      lastLayout,
      customPresets: null,
      trustLocalBinaries: null,
    });
    if (mySeq === layoutPersistSeq && get().projectRoot === projectRoot) {
      set({ projectConfig: updated });
    }
  },
  setQuickOpenVisible: (quickOpenVisible) => set({ quickOpenVisible }),
  setCommandPaletteVisible: (commandPaletteVisible) => set({ commandPaletteVisible }),
  openSettings: (tab) =>
    set((state) => ({
      settingsOpen: true,
      skinSwitcherOpen: false,
      shortcutsModalOpen: false,
      settingsTab: tab ?? state.settingsTab,
    })),
  closeSettings: () => set({ settingsOpen: false }),
  setSettingsTab: (settingsTab) => set({ settingsTab }),
  setSkinSwitcherOpen: (skinSwitcherOpen) =>
    set((state) => ({
      skinSwitcherOpen,
      shortcutsModalOpen: skinSwitcherOpen ? false : state.shortcutsModalOpen,
    })),
  openShortcutsModal: (ctx = null) =>
    set({
      shortcutsModalOpen: true,
      shortcutsInitialContext: ctx,
      settingsOpen: false,
      skinSwitcherOpen: false,
      quickOpenVisible: false,
      commandPaletteVisible: false,
    }),
  closeShortcutsModal: () => set({ shortcutsModalOpen: false }),
  requestConfirm: (confirmRequest) => set({ confirmRequest }),
  clearConfirm: () => set({ confirmRequest: null }),
}));
