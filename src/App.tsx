import { useEffect, useMemo, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';

import type {
  CliPreset,
  DockerContainerInfo,
  InstallRecipe,
  SshEnvTag,
  SshHostConfig,
} from '@/core/contracts/generated';
import { isLocalDbFilePath } from '@/core/fileRegistry';
import { formatAppError, translate, useI18nStore } from '@/core/i18n';
import {
  destroyCurrentWindow,
  envGetSummary,
  getCurrentWindowLabel,
  gitWorktreeCreate,
  historyHeartbeatAck,
  historyHotExitSave,
  historyWindowsRestorePlan,
  normalizeIpcError,
  onCtlCommand,
  onFsChanged,
  onGitStatusChanged,
  onIdeBridgeAction,
  onLayoutCommand,
  onMenuCloseAction,
  onMenuCommandPalette,
  onMenuOpenProject,
  onMenuSettings,
  onMenuShortcutsModal,
  onOpenProjectPath,
  onOpenSshHost,
  onPeekDetachedClosed,
  onPeekInject,
  onPtyExit,
  onPtyOscCwd,
  onPtyStatus,
  onRemoteSendToLocalAi,
  onSettingsChanged,
  onSftpRootChanged,
  onWindowCloseRequested,
  onWindowFileDrop,
  pickLocalUploadFiles,
  settingsGet,
  sftpSetRoot,
  sftpUpload,
  windowGetBootContext,
  windowMarkScratch,
  windowNotify,
  windowOpenDbWorkbench,
  windowOpenProject,
  windowOpenRemoteSftp,
  windowOpenScratch,
  windowOpenSshWorkbench,
} from '@/core/ipc';
import { showToast } from '@/core/toast';
import { IconPackProvider } from '@/design-system/icons';
import { SkinAmbientStage, TooltipLayer } from '@/design-system/primitives';
import { CommandPaletteModal, QuickOpenModal } from '@/features/command-palette';
import {
  DatabaseWorkbenchSidebar,
  DbConnectionModal,
  DbMcpModal,
  DbSchemaDiffModal,
  DbTransferModal,
  useDatabaseStore,
} from '@/features/database';
import { HistoryCenterModal, useHistoryStore } from '@/features/history';
import {
  DetachedPeekView,
  GlassPeekPanel,
  openWorkspaceFile,
  useIdeBridgeContextSync,
  usePeekStore,
  useWorkbenchPanesStore,
} from '@/features/peek';
import { PeerLinkModal, listenPeerLinkEvents, usePeerLinkStore } from '@/features/peer-link';
import { InstallRecipeModal, PathRegisterModal, usePresetStore } from '@/features/presets';
import {
  SshManagerModal,
  SshWorkbenchEmptyStage,
  SshWorkbenchSidebar,
  useRemoteStore,
} from '@/features/remote';
import { useSearchStore } from '@/features/search';
import { SettingsModal, SkinSwitcherModal } from '@/features/settings';
import {
  ActivityRail,
  ShortcutsModal,
  Titlebar,
  ToastOverlay,
  executeAction,
  requestCloseCurrentWorkspace,
  useGlobalShortcuts,
} from '@/features/shell';
import { FileSidebar, useSftpTreeStore, useTreeStore } from '@/features/sidebar';
import {
  DraftBoxModal,
  QuickTerminalView,
  SplitTreeView,
  buildLastLayout,
  captureLayoutSyncWithGhostTails,
  evaluateSshSplitRightGuard,
  useDraftStore,
  useTerminalStore,
} from '@/features/terminal';
import { ConfirmModal, WelcomeView, useWorkspaceStore } from '@/features/workspace';
import { CustomBackgroundStage, applySkin, useSkinStore } from '@/skins';

function WorkspaceApp() {
  useGlobalShortcuts();
  useIdeBridgeContextSync();

  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const activeRailDomain = useWorkspaceStore((s) => s.activeRailDomain);
  const dbTerminalOpen = useWorkspaceStore((s) => s.dbTerminalOpen);
  const bootReady = useWorkspaceStore((s) => s.bootReady);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot);
  const presetsLoaded = usePresetStore((s) => s.loaded);
  const chromeStyle = useSkinStore((s) => s.activeSkin.meta.chromeStyle);
  const fxEnabled = useSkinStore((s) => s.fxEnabled);
  const peekPresentation = usePeekStore((s) => s.presentation);
  const peekDockSide = usePeekStore((s) => s.dockSide);
  const scratchInitializedRef = useRef(false);
  const dbWorkbenchInitializedRef = useRef(false);
  const dbTerminalInitializedRef = useRef(false);
  const sshWorkbenchInitializedRef = useRef(false);

  useEffect(() => {
    const windowLabel = getCurrentWindowLabel();
    const { activeSkin, glassEnabled, fxEnabled: fx, monoFont } = useSkinStore.getState();
    void applySkin(activeSkin, glassEnabled, fx, windowLabel, monoFont);

    void usePresetStore.getState().loadPresets();
    void useDraftStore.getState().loadSnippets();
    void usePeerLinkStore.getState().refresh();

    void Promise.all([
      settingsGet().catch(() => null),
      windowGetBootContext(windowLabel).catch(() => null),
    ]).then(async ([saved, bootCtx]) => {
      const ws = useWorkspaceStore.getState();
      if (bootCtx?.homeDir) ws.setHomeDir(bootCtx.homeDir);
      if (saved) {
        useI18nStore.getState().setPreference(saved.locale);
        await useSkinStore.getState().hydrateFromSettings(saved);
      }

      const params = new URLSearchParams(window.location.search);
      const forceWelcome = params.get('welcome') === '1';
      const initialProject = params.get('project');
      const isScratch = params.get('scratch') === '1';
      const isDbWorkbenchParam = params.get('dbWorkbench') === '1';
      const isSshWorkbenchParam = params.get('sshWorkbench') === '1';
      const focusHostParam = params.get('focusHost');
      const scratchCwd = params.get('cwd');
      const isRemoteSftp = params.get('remoteSftp') === '1';
      const remoteHostId = params.get('hostId') ?? '';
      const remoteHostName = params.get('hostName') || remoteHostId;
      const remoteRoot = params.get('root') || '/';
      const remoteEnvRaw = params.get('envTag');
      const remoteEnvTag: SshEnvTag | null =
        remoteEnvRaw === 'dev' || remoteEnvRaw === 'staging' || remoteEnvRaw === 'prod'
          ? remoteEnvRaw
          : null;

      const launchPendingSsh = async (hostQuery: string) => {
        const q = hostQuery.trim();
        if (!ws.projectRoot && ws.workspaceKind === 'welcome') {
          ws.enterSshWorkbench();
        }
        if (!q) return;
        const list = await useRemoteStore.getState().loadHosts('*');
        const found = list.find((h) => h.id === q || h.name === q || h.host === q);
        const targetHost: SshHostConfig = found ?? {
          id: q,
          name: q,
          group: null,
          host: q.includes('@') ? (q.split('@')[1] ?? q) : q,
          port: 22,
          username: q.includes('@') ? (q.split('@')[0] ?? '') : '',
          authMethod: 'agent',
          privateKeyPath: null,
          secretRefId: null,
          jumpHostId: null,
          defaultRemoteDir: null,
          envTag: null,
          env: null,
          source: 'aiter',
          role: 'server',
          roleOverride: null,
          pinnedProjectRoots: [],
          workbenchVisible: true,
          lastConnectedAtMs: null,
        };
        if (!ws.projectRoot && ws.workspaceKind === 'welcome') {
          ws.enterSshWorkbench();
        }
        useTerminalStore.getState().openSshSession(targetHost, 'tab');
      };

      try {
        if (forceWelcome) {
          await ws.initWindow(null);
        } else if (isRemoteSftp && remoteHostId) {
          ws.initRemoteSftp(remoteHostId, remoteHostName, remoteRoot, remoteEnvTag);
          const list = await useRemoteStore.getState().loadHosts('*');
          const hostObj: SshHostConfig = list.find((h) => h.id === remoteHostId) ?? {
            id: remoteHostId,
            name: remoteHostName,
            group: null,
            host: remoteHostName,
            port: 22,
            username: '',
            authMethod: 'agent',
            privateKeyPath: null,
            secretRefId: null,
            jumpHostId: null,
            defaultRemoteDir: remoteRoot,
            envTag: remoteEnvTag,
            env: null,
            source: 'aiter',
            role: 'server',
            roleOverride: null,
            pinnedProjectRoots: [],
            workbenchVisible: true,
            lastConnectedAtMs: null,
          };
          useTerminalStore.getState().initForRemoteSftp(hostObj, remoteRoot);
          await useTreeStore.getState().initProject(remoteRoot, { remote: true });
        } else if (initialProject) {
          await ws.initWindow(initialProject);
        } else if (isDbWorkbenchParam) {
          ws.enterDatabaseWorkbench();
        } else if (isSshWorkbenchParam) {
          ws.enterSshWorkbench();
          if (focusHostParam?.trim()) {
            await launchPendingSsh(focusHostParam);
          }
        } else if (isScratch) {
          ws.enterScratchHome(bootCtx?.homeDir || '/', scratchCwd);
        } else if (bootCtx?.pendingProjectPath) {
          await ws.initWindow(bootCtx.pendingProjectPath);
        } else if (bootCtx?.pendingScratch) {
          ws.enterScratchHome(bootCtx.homeDir || '/');
        } else if (bootCtx?.pendingSshHost != null) {
          await launchPendingSsh(bootCtx.pendingSshHost);
        } else {
          const restorePlan =
            windowLabel === 'main' ? await historyWindowsRestorePlan().catch(() => null) : null;
          if (restorePlan?.quarantined) {
            await ws.initWindow(null);
            showToast(translate()('history.crashLoopQuarantinedToast'), 'error');
          } else if (restorePlan && restorePlan.windows.length > 0) {
            const primary =
              restorePlan.windows.find((w) => w.focused) ?? restorePlan.windows[0] ?? null;
            const others = restorePlan.windows.filter((w) => w !== primary);
            let closeIdleMainAfterSpawn = false;
            if (primary?.workspaceKind === 'scratch-home') {
              ws.enterScratchHome(bootCtx?.homeDir || '/', primary.scratchCwd);
            } else if (primary?.workspaceKind === 'database-workbench') {
              ws.enterDatabaseWorkbench();
            } else if (primary?.workspaceKind === 'ssh-workbench') {
              ws.enterSshWorkbench();
            } else if (primary?.workspaceKind === 'local-project' && primary.projectRoot) {
              await ws.initWindow(primary.projectRoot).catch(() => ws.initWindow(null));
            } else if (primary?.workspaceKind === 'remote-sftp' && primary.remoteHostId) {
              const opened = await windowOpenRemoteSftp(
                primary.remoteHostId,
                primary.remoteRoot,
              ).catch(() => null);
              if (opened && opened.windowLabel !== windowLabel) {
                closeIdleMainAfterSpawn = true;
              } else {
                await ws.initWindow(null);
              }
            } else {
              await ws.initWindow(null);
            }
            for (const extra of others) {
              if (extra.workspaceKind === 'scratch-home') {
                void windowOpenScratch(extra.scratchCwd).catch(() => {});
              } else if (extra.workspaceKind === 'database-workbench') {
                void windowOpenDbWorkbench().catch(() => {});
              } else if (extra.workspaceKind === 'ssh-workbench') {
                void windowOpenSshWorkbench().catch(() => {});
              } else if (extra.workspaceKind === 'local-project' && extra.projectRoot) {
                void windowOpenProject(extra.projectRoot, null).catch(() => {});
              } else if (extra.workspaceKind === 'remote-sftp' && extra.remoteHostId) {
                void windowOpenRemoteSftp(extra.remoteHostId, extra.remoteRoot).catch(() => {});
              }
            }
            if (closeIdleMainAfterSpawn) {
              void destroyCurrentWindow().catch(() => {});
              return;
            }
          } else {
            await ws.initWindow(null);
          }
        }

        const openProjectParam = params.get('openProject');
        if (openProjectParam === 'auto' || openProjectParam === 'new-window') {
          const cleanedUrl = new URL(window.location.href);
          cleanedUrl.searchParams.delete('openProject');
          window.history.replaceState({}, '', cleanedUrl.toString());
          const busy = useTerminalStore.getState().countBusyTotal();
          const openMode =
            ws.workspaceKind === 'welcome' && ws.projectRoot === null && busy === 0
              ? 'replace'
              : 'new-window';
          void ws.browseAndOpenProject(openMode).catch((err: unknown) => {
            showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
          });
        }
      } catch (err: unknown) {
        await ws.initWindow(null).catch(() => {});
        showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
      }
    });

    void envGetSummary().then(
      (summary) => useTerminalStore.getState().setEnvSummary(summary),
      () => {},
    );

    const heartbeatTimer =
      windowLabel === 'main'
        ? setTimeout(() => {
            void historyHeartbeatAck().catch(() => {});
          }, 10_000)
        : null;

    const unlisteners: Array<() => void> = [];
    let cancelled = false;
    const onWinFocus = () => {
      const term = useTerminalStore.getState();
      if (term.activeTabId) term.selectTab(term.activeTabId);
    };
    window.addEventListener('focus', onWinFocus);

    void Promise.all([
      onPtyStatus((evt) => useTerminalStore.getState().applyStatusEvent(evt)),
      onPtyOscCwd((evt) => {
        const term = useTerminalStore.getState();
        term.applyOscCwdEvent(evt);
        const activeTab = term.tabs.find((t) => t.id === term.activeTabId);
        const focusedPane = activeTab ? term.panes[activeTab.focusedPaneId] : undefined;
        const isFocusedPty = focusedPane?.ptyId === evt.ptyId;
        const ws = useWorkspaceStore.getState();
        if (ws.workspaceKind === 'scratch-home' && isFocusedPty && evt.cwd.startsWith('/')) {
          void windowMarkScratch(ws.windowLabel, evt.cwd).catch(() => {});
        } else if (
          ws.workspaceKind === 'remote-sftp' &&
          isFocusedPty &&
          ws.followTerminalCwd &&
          evt.cwd.startsWith('/')
        ) {
          void sftpSetRoot(evt.cwd)
            .then((updated) => {
              if (useWorkspaceStore.getState().projectRoot !== updated) {
                useWorkspaceStore.getState().setRemoteRoot(updated);
                void useTreeStore.getState().initProject(updated, { remote: true });
              }
            })
            .catch(() => {});
        } else if (
          (ws.workspaceKind === 'ssh-workbench' || ws.workspaceKind === 'local-project') &&
          isFocusedPty &&
          ws.followTerminalCwd &&
          evt.cwd.startsWith('/') &&
          focusedPane?.launchSpec?.sshHostId
        ) {
          const sshHostId = focusedPane.launchSpec.sshHostId;
          const lockedId = useRemoteStore.getState().workbenchSftpLockedHostId;
          if (!lockedId || lockedId === sshHostId) {
            void useRemoteStore
              .getState()
              .bindWorkbenchSftpHost(sshHostId, evt.cwd)
              .then((binding) => {
                if (useSftpTreeStore.getState().projectRoot !== binding.virtualRoot) {
                  void useSftpTreeStore
                    .getState()
                    .initProject(binding.virtualRoot, { remote: true });
                }
              })
              .catch(() => {});
          }
        }
      }),
      onPtyExit((evt) => useTerminalStore.getState().applyExitEvent(evt)),
      ...listenPeerLinkEvents(),
      onSettingsChanged((next) => {
        useI18nStore.getState().setPreference(next.locale);
        void useSkinStore.getState().hydrateFromSettings(next);
      }),
      onSftpRootChanged((updated) => {
        const ws = useWorkspaceStore.getState();
        if (ws.workspaceKind === 'remote-sftp' && updated && ws.projectRoot !== updated) {
          ws.setRemoteRoot(updated);
          void useTreeStore.getState().initProject(updated, { remote: true });
        }
      }),
      onLayoutCommand((evt) => useTerminalStore.getState().handleLayoutCommand(evt)),
      onCtlCommand((evt) => {
        const wsRoot = useWorkspaceStore.getState().projectRoot;
        const term = useTerminalStore.getState();
        const resolveRel = (raw: string | null | undefined): string | null => {
          const clean = (raw ?? '').trim();
          if (!clean) return null;
          const isAbs = clean.startsWith('/') || /^[A-Za-z]:[\\/]/.test(clean);
          if (isAbs) {
            if (wsRoot && (clean.startsWith(`${wsRoot}/`) || clean.startsWith(`${wsRoot}\\`))) {
              return clean.slice(wsRoot.length + 1).replace(/\\/g, '/');
            }
            return null;
          }
          return clean.replace(/^\.\/+/, '');
        };
        if (evt.action === 'peek' || evt.action === 'diff') {
          const rel = resolveRel(evt.path);
          if (!rel || !wsRoot) {
            if (evt.path) {
              showToast(
                formatAppError(
                  { code: 'PATH_OUT_OF_BOUNDS', message: evt.path, params: null },
                  translate(),
                ),
                'error',
              );
            }
            return;
          }
          void openWorkspaceFile(rel, {
            projectRoot: wsRoot,
            mode: evt.action === 'diff' ? 'diff' : 'code',
            line: evt.line ?? null,
          });
        } else if (evt.action === 'split') {
          const activeTab = term.tabs.find((t) => t.id === term.activeTabId);
          const targetId = evt.paneId || activeTab?.focusedPaneId;
          if (!targetId) return;
          const dir = evt.direction === 'vertical' ? 'vertical' : 'horizontal';
          const launchSplitWithWorktree = async () => {
            let wtInfo: { root: string; branch: string } | null = null;
            if (evt.worktreeBranch && wsRoot) {
              try {
                const created = await gitWorktreeCreate({
                  projectRoot: wsRoot,
                  branchName: evt.worktreeBranch,
                  baseRef: null,
                });
                wtInfo = { root: created.path, branch: created.branch };
              } catch (err: unknown) {
                showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
                return;
              }
            }
            if (!useTerminalStore.getState().splitPane(targetId, dir)) return;
            const after = useTerminalStore.getState();
            const afterTab = after.tabs.find((t) => t.id === after.activeTabId);
            const newPaneId = afterTab?.focusedPaneId;
            if (!newPaneId) return;
            const presetId = evt.presetId || (wtInfo ? 'shell' : null);
            const preset = presetId
              ? usePresetStore.getState().presets.find((p) => p.id === presetId)
              : undefined;
            if (preset) {
              after.launchPanePreset(
                newPaneId,
                preset,
                false,
                usePresetStore.getState().detectMap[preset.id],
                undefined,
                false,
                wtInfo,
              );
            }
          };
          void launchSplitWithWorktree();
        } else if (evt.action === 'notify' && evt.message) {
          const text = evt.title ? `${evt.title}: ${evt.message}` : evt.message;
          showToast(text, 'info');
          if (!document.hasFocus()) {
            void windowNotify(evt.title || 'Aiter', evt.message).catch(() => {});
          }
        }
      }),
      onIdeBridgeAction((evt) => {
        const wsRoot = useWorkspaceStore.getState().projectRoot;
        if (!wsRoot) return;
        const clean = evt.path.trim();
        if (!clean) return;
        const isAbs = clean.startsWith('/') || /^[A-Za-z]:[\\/]/.test(clean);
        const rel = isAbs
          ? clean.startsWith(`${wsRoot}/`) || clean.startsWith(`${wsRoot}\\`)
            ? clean.slice(wsRoot.length + 1).replace(/\\/g, '/')
            : ''
          : clean.replace(/^\.\/+/, '');
        if (!rel) return;
        void openWorkspaceFile(rel, {
          projectRoot: wsRoot,
          mode: evt.action === 'openDiff' ? 'diff' : 'code',
          line: evt.line ?? null,
        });
      }),
      onFsChanged((evt) => {
        useTreeStore.getState().applyFsChanged(evt);
        void usePeekStore.getState().handleFsChanged(evt.modified, evt.removed, evt.projectRoot);
        void useWorkbenchPanesStore
          .getState()
          .handleFsChanged(evt.modified, evt.removed, evt.projectRoot);
        const touchedDb = [...evt.modified, ...evt.created, ...evt.removed].some((p) =>
          isLocalDbFilePath(p),
        );
        if (touchedDb) {
          void useDatabaseStore.getState().refreshAllConnectedSchemasSilent();
        }
      }),
      onGitStatusChanged((evt) => {
        const tree = useTreeStore.getState();
        if (tree.projectRoot === evt.projectRoot) void tree.refreshGitStatus();
      }),
      onPeekDetachedClosed((evt) => {
        void usePeekStore.getState().handleDetachedClosed(evt);
      }),
      onPeekInject((evt) => {
        const term = useTerminalStore.getState();
        const target = evt.target === 'all' ? 'all' : 'active';
        const count =
          evt.kind === 'snippet'
            ? term.injectSnippetToTarget(
                target,
                evt.relPath,
                evt.startLine,
                evt.endLine,
                evt.code ?? '',
              )
            : term.injectLineRefToTarget(
                target,
                evt.relPath,
                evt.absPath,
                evt.startLine,
                evt.endLine,
              );
        const skippedSsh =
          target === 'all' ? term.countActiveTabBroadcastTargets().remoteSshRunning : 0;
        showToast(
          count > 0
            ? skippedSsh > 0
              ? translate()('draft.broadcastSkippedRemoteToast', { count, skipped: skippedSsh })
              : translate()(
                  evt.kind === 'snippet' ? 'peek.injectedSnippetToast' : 'peek.injectedLineToast',
                  { count },
                )
            : translate()('draft.noRunningPane'),
          count > 0 ? 'info' : 'error',
        );
      }),
      onOpenSshHost((hostQuery) => {
        const q = hostQuery.trim();
        const ws = useWorkspaceStore.getState();
        if (!ws.projectRoot && ws.workspaceKind === 'welcome') {
          ws.enterSshWorkbench();
        }
        if (!q) return;
        void useRemoteStore
          .getState()
          .loadHosts('*')
          .then((list) => {
            const found = list.find((h) => h.id === q || h.name === q || h.host === q);
            const targetHost: SshHostConfig = found ?? {
              id: q,
              name: q,
              group: null,
              host: q.includes('@') ? (q.split('@')[1] ?? q) : q,
              port: 22,
              username: q.includes('@') ? (q.split('@')[0] ?? '') : '',
              authMethod: 'agent',
              privateKeyPath: null,
              secretRefId: null,
              jumpHostId: null,
              defaultRemoteDir: null,
              envTag: null,
              env: null,
              source: 'aiter',
              role: 'server',
              roleOverride: null,
              pinnedProjectRoots: [],
              workbenchVisible: true,
              lastConnectedAtMs: null,
            };
            const ws = useWorkspaceStore.getState();
            if (!ws.projectRoot && ws.workspaceKind === 'welcome') {
              ws.enterSshWorkbench();
            }
            useTerminalStore.getState().openSshSession(targetHost, 'tab');
          });
      }),
      onRemoteSendToLocalAi((evt) => {
        const snippet = `# ${evt.sourceHostName}: ${evt.relPath}\n${evt.text}`;
        const sent = useTerminalStore.getState().sendBracketedTextToActivePane(snippet);
        if (!sent) {
          useDraftStore.getState().openDraft(snippet);
        }
        showToast(translate()('sftp.sentToLocalAiToast'), 'info');
      }),
      onMenuOpenProject(() => {
        const ws = useWorkspaceStore.getState();
        const busy = useTerminalStore.getState().countBusyTotal();
        const mode =
          ws.workspaceKind === 'welcome' && ws.projectRoot === null && busy === 0
            ? 'replace'
            : 'new-window';
        void ws.browseAndOpenProject(mode).catch((err: unknown) => {
          showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
        });
      }),
      onMenuCloseAction((closeMode) => {
        if (closeMode === 'window') {
          void requestCloseCurrentWorkspace().then((shouldDestroy) => {
            if (shouldDestroy) void destroyCurrentWindow();
          });
          return;
        }
        void executeAction('terminal.closePane');
      }),
      onMenuCommandPalette(() => void executeAction('workspace.commandPalette')),
      onMenuShortcutsModal(() => void executeAction('workspace.shortcutsModal')),
      onMenuSettings(() => void executeAction('workspace.settings')),
      onOpenProjectPath((targetPath) => {
        const ws = useWorkspaceStore.getState();
        const busy = useTerminalStore.getState().countBusyTotal();
        const mode =
          ws.workspaceKind === 'welcome' && ws.projectRoot === null && busy === 0
            ? 'replace'
            : 'new-window';
        void ws.openProjectPath(targetPath, mode).catch((err: unknown) => {
          showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
        });
      }),
      onWindowFileDrop((paths) => {
        const firstPath = paths[0];
        if (!firstPath) return;
        // Peer Link modal routes dropped files to the device under the cursor instead.
        if (usePeerLinkStore.getState().modalOpen) return;
        const ws = useWorkspaceStore.getState();
        if (ws.workspaceKind === 'remote-sftp') {
          void Promise.all(
            paths.map((p) =>
              sftpUpload(p, '').then(
                (res) =>
                  showToast(
                    translate()('sftp.uploadSuccessToast', { path: res.remotePath }),
                    'info',
                  ),
                (err: unknown) =>
                  showToast(formatAppError(normalizeIpcError(err), translate()), 'error'),
              ),
            ),
          ).then(() => void useTreeStore.getState().loadDir(''));
          return;
        }
        if (ws.workspaceKind === 'ssh-workbench') {
          const binding = useRemoteStore.getState().workbenchSftpBinding;
          if (!binding) return;
          void Promise.all(
            paths.map((p) =>
              sftpUpload(p, '', binding.hostId).then(
                (res) =>
                  showToast(
                    translate()('sftp.uploadSuccessToast', { path: res.remotePath }),
                    'info',
                  ),
                (err: unknown) =>
                  showToast(formatAppError(normalizeIpcError(err), translate()), 'error'),
              ),
            ),
          ).then(() => void useTreeStore.getState().loadDir(''));
          return;
        }
        const busy = useTerminalStore.getState().countBusyTotal();
        const mode = ws.projectRoot === null && busy === 0 ? 'replace' : 'new-window';
        void ws.openProjectPath(firstPath, mode).catch((err: unknown) => {
          showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
        });
      }),
      onWindowCloseRequested(() => requestCloseCurrentWorkspace()),
    ]).then((fns) => {
      if (cancelled) {
        for (const unlisten of fns) unlisten();
        return;
      }
      unlisteners.push(...fns);
    });

    return () => {
      cancelled = true;
      if (heartbeatTimer !== null) clearTimeout(heartbeatTimer);
      window.removeEventListener('focus', onWinFocus);
      for (const unlisten of unlisteners) unlisten();
    };
  }, []);

  useEffect(() => {
    const cfg = useWorkspaceStore.getState().projectConfig;
    if (!projectRoot || !cfg || !presetsLoaded) return;
    usePeekStore.getState().reset();
    useWorkbenchPanesStore.getState().reset();
    useSearchStore.getState().reset(projectRoot);
    const allPresets = [...usePresetStore.getState().presets, ...cfg.customPresets];
    useTerminalStore
      .getState()
      .initForProject(cfg, allPresets, usePresetStore.getState().detectMap);
    useSftpTreeStore.getState().reset();
    void useTreeStore.getState().initProject(projectRoot);
    void useRemoteStore.getState().loadHosts('*');
    void useRemoteStore.getState().loadTunnels();
    void useRemoteStore.getState().loadDocker();
    void Promise.all([
      useDatabaseStore.getState().initForProject(projectRoot),
      usePeekStore.getState().restoreHotExit(projectRoot),
    ]).then(() => {
      if (useWorkspaceStore.getState().projectRoot !== projectRoot) return;
      const restoredConnIds = new Set<string>();
      for (const tab of usePeekStore.getState().tabs) {
        const cid = tab.dbMeta?.connectionId;
        if (cid) restoredConnIds.add(cid);
      }
      for (const cid of restoredConnIds) {
        void useDatabaseStore.getState().connectAndInspect(cid, true);
      }
    });
  }, [projectRoot, presetsLoaded]);

  useEffect(() => {
    if (workspaceKind !== 'scratch-home' || projectRoot || !presetsLoaded || !bootReady) {
      scratchInitializedRef.current = false;
      return;
    }
    if (scratchInitializedRef.current) return;
    scratchInitializedRef.current = true;
    usePeekStore.getState().reset();
    useWorkbenchPanesStore.getState().reset();
    const ws = useWorkspaceStore.getState();
    useTerminalStore
      .getState()
      .initForScratch(usePresetStore.getState().presets, ws.scratchInitialCwd || ws.homeDir || '/');
  }, [workspaceKind, projectRoot, presetsLoaded, bootReady]);

  useEffect(() => {
    if (workspaceKind !== 'database-workbench' || projectRoot || !bootReady) {
      dbWorkbenchInitializedRef.current = false;
      dbTerminalInitializedRef.current = false;
      return;
    }
    if (!dbWorkbenchInitializedRef.current) {
      dbWorkbenchInitializedRef.current = true;
      usePeekStore.getState().reset();
      useWorkbenchPanesStore.getState().reset();
      useTerminalStore.getState().resetWorkspace();
      void Promise.all([
        useDatabaseStore.getState().initForProject(null),
        usePeekStore.getState().restoreHotExit('__aiter_db_workbench__'),
      ]).then(() => {
        if (useWorkspaceStore.getState().workspaceKind !== 'database-workbench') return;
        const restoredConnIds = new Set<string>();
        for (const tab of usePeekStore.getState().tabs) {
          const cid = tab.dbMeta?.connectionId;
          if (cid) restoredConnIds.add(cid);
        }
        for (const cid of restoredConnIds) {
          void useDatabaseStore.getState().connectAndInspect(cid, true);
        }
      });
    }
    if (dbTerminalOpen) {
      const peekState = usePeekStore.getState();
      if (peekState.presentation === 'expanded') {
        peekState.setDockSide(peekState.dockSide);
      }
      if (presetsLoaded && !dbTerminalInitializedRef.current) {
        dbTerminalInitializedRef.current = true;
        if (useTerminalStore.getState().tabs.length === 0) {
          const ws = useWorkspaceStore.getState();
          useTerminalStore
            .getState()
            .initForScratch(usePresetStore.getState().presets, ws.homeDir || '/');
        }
      }
    }
  }, [workspaceKind, projectRoot, dbTerminalOpen, presetsLoaded, bootReady]);

  useEffect(() => {
    if (workspaceKind !== 'ssh-workbench' || projectRoot || !bootReady) {
      sshWorkbenchInitializedRef.current = false;
      return;
    }
    if (!sshWorkbenchInitializedRef.current) {
      sshWorkbenchInitializedRef.current = true;
      usePeekStore.getState().reset();
      useWorkbenchPanesStore.getState().reset();
      useTreeStore.getState().reset();
      useSftpTreeStore.getState().reset();
      useRemoteStore.getState().setWorkbenchSftpLockedHostId(null);
      if (useTerminalStore.getState().tabs.length === 0) {
        useTerminalStore.getState().resetWorkspace();
      }
      void Promise.all([
        useRemoteStore.getState().loadHosts('*'),
        useRemoteStore.getState().loadTunnels(),
        useRemoteStore.getState().loadDocker(),
        usePeekStore.getState().restoreHotExit('__aiter_ssh_workbench__'),
      ]);
    }
  }, [workspaceKind, projectRoot, bootReady]);

  useEffect(() => {
    const hotExitKey =
      !projectRoot && workspaceKind === 'database-workbench'
        ? '__aiter_db_workbench__'
        : !projectRoot && workspaceKind === 'ssh-workbench'
          ? '__aiter_ssh_workbench__'
          : null;
    if (!hotExitKey) return;
    const buildCombinedHotExit = () => {
      const base = usePeekStore.getState().buildHotExitState();
      const extraTabs = Object.values(useWorkbenchPanesStore.getState().panes).flatMap((pane) => {
        const snap = useWorkbenchPanesStore.getState().buildPaneHotExitState(pane.paneId);
        return snap ? snap.tabs : [];
      });
      return extraTabs.length > 0 ? { ...base, tabs: [...base.tabs, ...extraTabs] } : base;
    };
    let peekTimer: ReturnType<typeof setTimeout> | null = null;
    let lastHotExitJson = JSON.stringify(buildCombinedHotExit());
    const flushHotExit = () => {
      const hotExit = buildCombinedHotExit();
      void historyHotExitSave(hotExitKey, hotExit).catch(() => {});
    };
    const scheduleSave = () => {
      const hotExit = buildCombinedHotExit();
      const nextJson = JSON.stringify(hotExit);
      if (nextJson === lastHotExitJson) return;
      lastHotExitJson = nextJson;
      if (peekTimer !== null) clearTimeout(peekTimer);
      peekTimer = setTimeout(() => {
        void historyHotExitSave(hotExitKey, hotExit).catch(() => {});
      }, 500);
    };
    const unsubPeek = usePeekStore.subscribe(scheduleSave);
    const unsubWb = useWorkbenchPanesStore.subscribe(scheduleSave);
    window.addEventListener('blur', flushHotExit);
    window.addEventListener('beforeunload', flushHotExit);
    return () => {
      if (peekTimer !== null) clearTimeout(peekTimer);
      window.removeEventListener('blur', flushHotExit);
      window.removeEventListener('beforeunload', flushHotExit);
      unsubPeek();
      unsubWb();
    };
  }, [workspaceKind, projectRoot]);

  useEffect(() => {
    if (!projectRoot || workspaceKind === 'remote-sftp') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let peekTimer: ReturnType<typeof setTimeout> | null = null;
    const initTerm = useTerminalStore.getState();
    let prevTabs = initTerm.tabs;
    let prevActiveId = initTerm.activeTabId;
    let prevPanes = initTerm.panes;
    let lastJson = JSON.stringify(
      buildLastLayout(initTerm.tabs, initTerm.activeTabId, initTerm.panes),
    );
    let lastHotExitJson = JSON.stringify(usePeekStore.getState().buildHotExitState());
    const buildSessionSignature = (
      panesMap: typeof initTerm.panes,
      tabsList: typeof initTerm.tabs,
    ) =>
      `${tabsList.length}:${Object.values(panesMap)
        .map((p) => `${p.id}=${p.presetId ?? ''}:${p.aiSessionId ?? ''}`)
        .join('|')}`;
    const buildPaneLayoutSignature = (panesMap: typeof initTerm.panes) =>
      Object.values(panesMap)
        .map(
          (p) =>
            `${p.id}:${p.mode}:${p.title}:${p.customTitle ? 1 : 0}:${p.promptTitled ? 1 : 0}:${p.liveCwd ?? ''}:${p.presetId ?? ''}:${p.aiSessionId ?? ''}:${p.worktreeRoot ?? ''}:${p.worktreeBranch ?? ''}`,
        )
        .join('|');
    let lastSessionSig = buildSessionSignature(initTerm.panes, initTerm.tabs);
    let prevPaneLayoutSig = buildPaneLayoutSignature(initTerm.panes);
    const flushWithGhost = () => {
      const state = useTerminalStore.getState();
      if (state.tabs.length > 0) {
        const layout = captureLayoutSyncWithGhostTails(state.tabs, state.activeTabId, state.panes);
        lastJson = JSON.stringify(buildLastLayout(state.tabs, state.activeTabId, state.panes));
        void useWorkspaceStore.getState().persistLastLayout(enrichedOrPlain(layout));
      }
      const hotExit = usePeekStore.getState().buildHotExitState();
      lastHotExitJson = JSON.stringify(hotExit);
      void historyHotExitSave(projectRoot, hotExit).catch(() => {});
    };
    const enrichedOrPlain = <T,>(val: T): T => val;
    const scheduleDebouncedLayoutSave = () => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const cur = useTerminalStore.getState();
        if (cur.tabs.length === 0) return;
        const nextJson = JSON.stringify(buildLastLayout(cur.tabs, cur.activeTabId, cur.panes));
        if (nextJson === lastJson) return;
        lastJson = nextJson;
        const enriched = captureLayoutSyncWithGhostTails(cur.tabs, cur.activeTabId, cur.panes);
        void useWorkspaceStore.getState().persistLastLayout(enriched);
      }, 500);
    };
    const unsub = useTerminalStore.subscribe((state) => {
      if (
        state.tabs === prevTabs &&
        state.activeTabId === prevActiveId &&
        state.panes === prevPanes
      ) {
        return;
      }
      const activeViewChanged = state.activeTabId !== prevActiveId;
      const tabsOrActiveChanged = state.tabs !== prevTabs || activeViewChanged;
      prevTabs = state.tabs;
      prevActiveId = state.activeTabId;
      prevPanes = state.panes;
      if (state.tabs.length === 0) return;
      const nextPaneLayoutSig = buildPaneLayoutSignature(state.panes);
      if (!tabsOrActiveChanged && nextPaneLayoutSig === prevPaneLayoutSig) {
        return;
      }
      prevPaneLayoutSig = nextPaneLayoutSig;
      const nextSessionSig = buildSessionSignature(state.panes, state.tabs);
      const sessionOrStructureChanged = nextSessionSig !== lastSessionSig;
      lastSessionSig = nextSessionSig;
      if (sessionOrStructureChanged || activeViewChanged) {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        const nextJson = JSON.stringify(
          buildLastLayout(state.tabs, state.activeTabId, state.panes),
        );
        if (nextJson === lastJson) return;
        lastJson = nextJson;
        const enriched = captureLayoutSyncWithGhostTails(
          state.tabs,
          state.activeTabId,
          state.panes,
        );
        void useWorkspaceStore.getState().persistLastLayout(enriched);
        return;
      }
      scheduleDebouncedLayoutSave();
    });
    const unsubPeek = usePeekStore.subscribe(() => {
      if (peekTimer !== null) clearTimeout(peekTimer);
      peekTimer = setTimeout(() => {
        peekTimer = null;
        const hotExit = usePeekStore.getState().buildHotExitState();
        const nextJson = JSON.stringify(hotExit);
        if (nextJson === lastHotExitJson) return;
        lastHotExitJson = nextJson;
        void historyHotExitSave(projectRoot, hotExit).catch(() => {});
      }, 500);
    });
    const unsubWorkbench = useWorkbenchPanesStore.subscribe(() => {
      scheduleDebouncedLayoutSave();
    });
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushWithGhost();
    };
    window.addEventListener('blur', flushWithGhost);
    window.addEventListener('beforeunload', flushWithGhost);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      if (timer !== null) clearTimeout(timer);
      if (peekTimer !== null) clearTimeout(peekTimer);
      window.removeEventListener('blur', flushWithGhost);
      window.removeEventListener('beforeunload', flushWithGhost);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      unsub();
      unsubPeek();
      unsubWorkbench();
    };
  }, [projectRoot, workspaceKind]);

  const handleRunInstall = (
    paneId: string | null,
    preset: CliPreset,
    recipe: InstallRecipe,
    autoRegister: boolean,
  ) => {
    const ws = useWorkspaceStore.getState();
    ws.closeSettings();
    const term = useTerminalStore.getState();
    if (paneId) {
      term.launchInstallCommand(paneId, preset, recipe, autoRegister);
      return;
    }
    if (
      !ws.projectRoot &&
      (ws.workspaceKind === 'welcome' || ws.workspaceKind === 'database-workbench')
    ) {
      const cwd = ws.homeDir || '/';
      if (ws.workspaceKind === 'welcome') {
        scratchInitializedRef.current = true;
        ws.enterScratchHome(cwd);
      } else {
        if (!ws.dbTerminalOpen) ws.setDbTerminalOpen(true);
        const peekState = usePeekStore.getState();
        if (peekState.presentation === 'expanded') peekState.setDockSide(peekState.dockSide);
        dbTerminalInitializedRef.current = true;
      }
      if (term.tabs.length === 0 || ws.workspaceKind === 'welcome') {
        term.initForScratch(usePresetStore.getState().presets, cwd);
      }
      const next = useTerminalStore.getState();
      const firstTab = next.tabs.find((t) => t.id === next.activeTabId) ?? next.tabs[0];
      next.launchInstallCommand(firstTab?.focusedPaneId ?? null, preset, recipe, autoRegister);
      return;
    }
    term.launchInstallCommand(null, preset, recipe, autoRegister);
  };

  const terminalSlice = useTerminalStore(
    useShallow((s) => ({
      tabs: s.tabs,
      activeTabId: s.activeTabId,
      panes: s.panes,
      viewportSize: s.viewportSize,
    })),
  );
  const sftpBinding = useRemoteStore((s) => s.workbenchSftpBinding);
  const sftpLockedHostId = useRemoteStore((s) => s.workbenchSftpLockedHostId);
  const remoteHosts = useRemoteStore((s) => s.hosts);
  const remoteTunnelCount = useRemoteStore((s) => s.tunnels.length);
  const hasConnectedDb = useDatabaseStore((s) =>
    Object.values(s.sessions).some((item) => item.connected),
  );

  const splitRightGuard = useMemo(
    () => evaluateSshSplitRightGuard(workspaceKind, dbTerminalOpen, terminalSlice),
    [workspaceKind, dbTerminalOpen, terminalSlice],
  );
  const activeSessionCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const pane of Object.values(terminalSlice.panes)) {
      const hid = pane.launchSpec?.sshHostId;
      if (pane.mode === 'terminal' && hid) {
        counts[hid] = (counts[hid] ?? 0) + 1;
      }
    }
    return counts;
  }, [terminalSlice.panes]);

  const focusedSshHostId = useMemo(() => {
    if (workspaceKind !== 'ssh-workbench' && workspaceKind !== 'local-project') return '';
    const tab = terminalSlice.tabs.find((t) => t.id === terminalSlice.activeTabId);
    const pane = tab ? terminalSlice.panes[tab.focusedPaneId] : undefined;
    return pane?.launchSpec?.sshHostId ?? '';
  }, [workspaceKind, terminalSlice.tabs, terminalSlice.activeTabId, terminalSlice.panes]);

  useEffect(() => {
    if (!focusedSshHostId || sftpLockedHostId) return;
    const term = useTerminalStore.getState();
    const tab = term.tabs.find((t) => t.id === term.activeTabId);
    const pane = tab ? term.panes[tab.focusedPaneId] : undefined;
    const follow = useWorkspaceStore.getState().followTerminalCwd;
    const initialDir = follow
      ? (pane?.liveCwd ?? pane?.launchSpec?.sshRemoteDir ?? null)
      : (pane?.launchSpec?.sshRemoteDir ?? null);
    void useRemoteStore
      .getState()
      .bindWorkbenchSftpHost(focusedSshHostId, initialDir)
      .then((binding) => {
        if (useSftpTreeStore.getState().projectRoot !== binding.virtualRoot) {
          void useSftpTreeStore.getState().initProject(binding.virtualRoot, { remote: true });
        }
      })
      .catch(() => {});
  }, [focusedSshHostId, sftpLockedHostId]);

  const handleSelectWorkbenchSftpHost = (hostId: string, lockManual = false) => {
    if (hostId === '__auto__') {
      useRemoteStore.getState().setWorkbenchSftpLockedHostId(null);
      return;
    }
    useRemoteStore.getState().setWorkbenchSftpLockedHostId(lockManual ? hostId : null);
    void useRemoteStore
      .getState()
      .bindWorkbenchSftpHost(hostId, null)
      .then((binding) =>
        useSftpTreeStore.getState().initProject(binding.virtualRoot, { remote: true }),
      )
      .catch((err: unknown) =>
        showToast(formatAppError(normalizeIpcError(err), translate()), 'error'),
      );
  };

  const handleUploadWorkbenchSftpFiles = (hostId: string) => {
    void pickLocalUploadFiles(translate()('sftp.uploadBtn')).then(async (paths) => {
      if (paths.length === 0) return;
      for (const localPath of paths) {
        try {
          const res = await sftpUpload(localPath, '', hostId);
          showToast(translate()('sftp.uploadSuccessToast', { path: res.remotePath }), 'info');
        } catch (err: unknown) {
          showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
        }
      }
      await useSftpTreeStore.getState().refreshAllExpanded();
    });
  };

  const handleConnectSsh = (host: SshHostConfig, mode: 'tab' | 'split-right') => {
    const ws = useWorkspaceStore.getState();
    if (!ws.projectRoot && ws.workspaceKind === 'welcome') {
      sshWorkbenchInitializedRef.current = true;
      ws.enterSshWorkbench();
    }
    useTerminalStore.getState().openSshSession(host, mode);
  };

  const handleExecDocker = (container: DockerContainerInfo) => {
    const ws = useWorkspaceStore.getState();
    if (!ws.projectRoot && ws.workspaceKind === 'welcome') {
      sshWorkbenchInitializedRef.current = true;
      ws.enterSshWorkbench();
    }
    useTerminalStore.getState().openDockerSession(container, 'tab');
  };

  if (!bootReady && !projectRoot && workspaceKind === 'welcome') {
    return <div className="app-shell h-screen w-screen" />;
  }

  if (!projectRoot && workspaceKind === 'welcome') {
    return (
      <>
        <WelcomeView onOpenHistory={() => useHistoryStore.getState().setOpen(true, 'sessions')} />
        <HistoryCenterModal />
        <PeerLinkModal />
        <SshManagerModal onConnectSsh={handleConnectSsh} onExecDocker={handleExecDocker} />
        <DbConnectionModal />
        <DbSchemaDiffModal />
        <DbTransferModal />
        <DbMcpModal />
        <SettingsModal />
        <ShortcutsModal />
        <SkinSwitcherModal />
        <PathRegisterModal onToast={showToast} />
        <InstallRecipeModal onRunInstall={handleRunInstall} />
      </>
    );
  }

  const activeSftpHostName = sftpBinding
    ? (remoteHosts.find((h) => h.id === sftpBinding.hostId)?.name ?? sftpBinding.hostId)
    : null;
  const isLocalProject = workspaceKind === 'local-project' && Boolean(projectRoot);
  const hasActiveRemote = Object.keys(activeSessionCounts).length > 0 || remoteTunnelCount > 0;
  const remoteSidebarNode = (
    <SshWorkbenchSidebar
      splitRightGuard={splitRightGuard}
      activeSessionCounts={activeSessionCounts}
      sftpTreeSlot={
        <FileSidebar
          embeddedSftpOnly
          sftpEnvTag={sftpBinding?.envTag ?? null}
          sftpHostName={activeSftpHostName}
        />
      }
      onConnectSsh={handleConnectSsh}
      onSelectSftpHost={handleSelectWorkbenchSftpHost}
      onUploadSftpFiles={handleUploadWorkbenchSftpFiles}
      onEditHost={(target) => useRemoteStore.getState().openHostEditorModal(target ?? 'new')}
      onExecDocker={handleExecDocker}
    />
  );

  return (
    <div className="app-shell workspace-enter relative flex h-screen w-screen flex-col overflow-hidden">
      <CustomBackgroundStage slot="shell" />
      <SkinAmbientStage variant="workspace" chromeStyle={chromeStyle} fxEnabled={fxEnabled} />
      <Titlebar />
      <div className="relative z-10 flex min-h-0 flex-1 overflow-hidden px-2 pb-2">
        {isLocalProject ? (
          <>
            <ActivityRail hasActiveRemote={hasActiveRemote} hasActiveDatabase={hasConnectedDb} />
            {activeRailDomain === 'remote' ? (
              remoteSidebarNode
            ) : activeRailDomain === 'database' ? (
              <DatabaseWorkbenchSidebar />
            ) : (
              <FileSidebar />
            )}
          </>
        ) : workspaceKind === 'ssh-workbench' ? (
          remoteSidebarNode
        ) : workspaceKind === 'database-workbench' ? (
          <DatabaseWorkbenchSidebar />
        ) : projectRoot || workspaceKind === 'scratch-home' ? (
          <FileSidebar />
        ) : null}
        <main
          data-workspace-main="true"
          className={[
            'relative flex min-h-0 min-w-0 flex-1 overflow-hidden',
            workspaceKind === 'database-workbench' && !dbTerminalOpen
              ? 'flex-row'
              : peekPresentation === 'pinned' && peekDockSide === 'left'
                ? 'flex-row-reverse'
                : peekPresentation === 'pinned' && peekDockSide === 'bottom'
                  ? 'flex-col'
                  : 'flex-row',
          ].join(' ')}
        >
          <CustomBackgroundStage slot="workspace" />
          {workspaceKind === 'ssh-workbench' && terminalSlice.tabs.length === 0 ? (
            <SshWorkbenchEmptyStage
              onConnectSsh={handleConnectSsh}
              onOpenSftpInline={(target) => {
                handleSelectWorkbenchSftpHost(target.id, true);
                useRemoteStore.getState().setWorkbenchTab('sftp');
              }}
              onRequestNewHost={() => useRemoteStore.getState().openHostEditorModal('new')}
            />
          ) : (
            <SplitTreeView hidden={workspaceKind === 'database-workbench' && !dbTerminalOpen} />
          )}
          {projectRoot ||
          workspaceKind === 'scratch-home' ||
          workspaceKind === 'database-workbench' ||
          workspaceKind === 'ssh-workbench' ? (
            <GlassPeekPanel
              standaloneCanvas={workspaceKind === 'database-workbench' && !dbTerminalOpen}
            />
          ) : null}
        </main>
      </div>
      {projectRoot ||
      workspaceKind === 'scratch-home' ||
      workspaceKind === 'database-workbench' ||
      workspaceKind === 'ssh-workbench' ? (
        <QuickOpenModal />
      ) : null}
      <CommandPaletteModal />
      <DraftBoxModal />
      <HistoryCenterModal />
      <PeerLinkModal />
      <SshManagerModal
        splitRightGuard={splitRightGuard}
        activeSessionCounts={activeSessionCounts}
        onConnectSsh={handleConnectSsh}
        onExecDocker={handleExecDocker}
      />
      <DbConnectionModal />
      <DbSchemaDiffModal />
      <DbTransferModal />
      <DbMcpModal />
      <SettingsModal />
      <ShortcutsModal />
      <SkinSwitcherModal />
      <PathRegisterModal onToast={showToast} />
      <InstallRecipeModal onRunInstall={handleRunInstall} />
    </div>
  );
}

export function App() {
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const isQuick = params?.get('quick') === '1';
  const isDetachedPeek = params?.get('peek') === '1';
  return (
    <IconPackProvider value={packId}>
      {isQuick ? <QuickTerminalView /> : isDetachedPeek ? <DetachedPeekView /> : <WorkspaceApp />}
      <ConfirmModal />
      <ToastOverlay />
      <TooltipLayer />
    </IconPackProvider>
  );
}
