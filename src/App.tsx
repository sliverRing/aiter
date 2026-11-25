import { useEffect, useRef } from 'react';

import type { CliPreset } from '@/core/contracts/generated';
import { formatAppError, translate, useI18nStore } from '@/core/i18n';
import {
  destroyCurrentWindow,
  envGetSummary,
  getCurrentWindowLabel,
  historyHeartbeatAck,
  historyHotExitSave,
  historyWindowsRestorePlan,
  normalizeIpcError,
  onFsChanged,
  onGitStatusChanged,
  onLayoutCommand,
  onMenuOpenProject,
  onOpenProjectPath,
  onPeekDetachedClosed,
  onPeekInject,
  onPtyExit,
  onPtyOscCwd,
  onPtyStatus,
  onSettingsChanged,
  onWindowCloseRequested,
  onWindowFileDrop,
  settingsGet,
  windowCloseCheckReturnWelcome,
  windowCloseCleanup,
  windowGetBootContext,
  windowOpenProject,
  windowOpenScratch,
} from '@/core/ipc';
import { showToast } from '@/core/toast';
import { SkinAmbientStage, TooltipLayer } from '@/design-system/primitives';
import { CommandPaletteModal, QuickOpenModal } from '@/features/command-palette';
import { HistoryCenterModal, useHistoryStore } from '@/features/history';
import { DetachedPeekView, GlassPeekPanel, usePeekStore } from '@/features/peek';
import { InstallRecipeModal, PathRegisterModal, usePresetStore } from '@/features/presets';
import { useSearchStore } from '@/features/search';
import { SettingsModal, SkinSwitcherModal } from '@/features/settings';
import { Titlebar, ToastOverlay, useGlobalShortcuts } from '@/features/shell';
import { FileSidebar, useTreeStore } from '@/features/sidebar';
import {
  DraftBoxModal,
  QuickTerminalView,
  SplitTreeView,
  buildLastLayout,
  captureLayoutSyncWithGhostTails,
  captureLayoutWithGhostTails,
  useDraftStore,
  useTerminalStore,
} from '@/features/terminal';
import { ConfirmModal, WelcomeView, useWorkspaceStore } from '@/features/workspace';
import { applySkin, useSkinStore } from '@/skins';

function WorkspaceApp() {
  useGlobalShortcuts();

  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const bootReady = useWorkspaceStore((s) => s.bootReady);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot);
  const presetsLoaded = usePresetStore((s) => s.loaded);
  const chromeStyle = useSkinStore((s) => s.activeSkin.meta.chromeStyle);
  const fxEnabled = useSkinStore((s) => s.fxEnabled);
  const scratchInitializedRef = useRef(false);

  useEffect(() => {
    const windowLabel = getCurrentWindowLabel();
    const { activeSkin, glassEnabled, fxEnabled: fx, monoFont } = useSkinStore.getState();
    void applySkin(activeSkin, glassEnabled, fx, windowLabel, monoFont);

    void usePresetStore.getState().loadPresets();
    void useDraftStore.getState().loadSnippets();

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
      const scratchCwd = params.get('cwd');

      try {
        if (forceWelcome) {
          await ws.initWindow(null);
        } else if (initialProject) {
          await ws.initWindow(initialProject);
        } else if (isScratch) {
          ws.enterScratchHome(bootCtx?.homeDir || '/', scratchCwd);
        } else if (bootCtx?.pendingProjectPath) {
          await ws.initWindow(bootCtx.pendingProjectPath);
        } else if (bootCtx?.pendingScratch) {
          ws.enterScratchHome(bootCtx.homeDir || '/');
        } else {
          const restorePlan =
            windowLabel === 'main' ? await historyWindowsRestorePlan().catch(() => null) : null;
          if (restorePlan?.quarantined) {
            await ws.initWindow(null);
            showToast(translate()('history.crashLoopQuarantinedToast'), 'error');
          } else if (saved?.startupBehavior === 'scratch-home') {
            ws.enterScratchHome(bootCtx?.homeDir || '/');
          } else if (
            saved?.startupBehavior !== 'welcome' &&
            restorePlan &&
            restorePlan.windows.length > 0
          ) {
            const primary =
              restorePlan.windows.find((w) => w.focused) ?? restorePlan.windows[0] ?? null;
            const others = restorePlan.windows.filter((w) => w !== primary);
            if (primary?.workspaceKind === 'scratch-home') {
              ws.enterScratchHome(bootCtx?.homeDir || '/', primary.scratchCwd);
            } else if (primary?.workspaceKind === 'local-project' && primary.projectRoot) {
              await ws.initWindow(primary.projectRoot).catch(() => ws.initWindow(null));
            } else {
              await ws.initWindow(null);
            }
            for (const extra of others) {
              if (extra.workspaceKind === 'scratch-home') {
                void windowOpenScratch(extra.scratchCwd).catch(() => {});
              } else if (extra.workspaceKind === 'local-project' && extra.projectRoot) {
                void windowOpenProject(extra.projectRoot, null).catch(() => {});
              }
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
            openProjectParam === 'new-window' || ws.projectRoot !== null || busy > 0
              ? 'new-window'
              : 'replace';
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
      onPtyOscCwd((evt) => useTerminalStore.getState().applyOscCwdEvent(evt)),
      onPtyExit((evt) => useTerminalStore.getState().applyExitEvent(evt)),
      onSettingsChanged((next) => {
        useI18nStore.getState().setPreference(next.locale);
        void useSkinStore.getState().hydrateFromSettings(next);
      }),
      onLayoutCommand((evt) => useTerminalStore.getState().handleLayoutCommand(evt)),
      onFsChanged((evt) => {
        useTreeStore.getState().applyFsChanged(evt);
        void usePeekStore.getState().handleFsChanged(evt.modified, evt.removed);
      }),
      onGitStatusChanged((evt) => useTreeStore.getState().applyGitStatusSnapshot(evt.snapshot)),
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
        showToast(
          count > 0
            ? translate()(
                evt.kind === 'snippet' ? 'peek.injectedSnippetToast' : 'peek.injectedLineToast',
                { count },
              )
            : translate()('draft.noRunningPane'),
          count > 0 ? 'info' : 'error',
        );
      }),
      onMenuOpenProject((requestedMode) => {
        const ws = useWorkspaceStore.getState();
        const busy = useTerminalStore.getState().countBusyTotal();
        const mode =
          requestedMode === 'new-window' || ws.projectRoot !== null || busy > 0
            ? 'new-window'
            : 'replace';
        void ws.browseAndOpenProject(mode).catch((err: unknown) => {
          showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
        });
      }),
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
        const ws = useWorkspaceStore.getState();
        const busy = useTerminalStore.getState().countBusyTotal();
        const mode = ws.projectRoot === null && busy === 0 ? 'replace' : 'new-window';
        void ws.openProjectPath(firstPath, mode).catch((err: unknown) => {
          showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
        });
      }),
      onWindowCloseRequested(async () => {
        const term = useTerminalStore.getState();
        const ws = useWorkspaceStore.getState();
        if (ws.workspaceKind === 'welcome') {
          return true;
        }
        const busy = term.countBusyTotal();
        const executeClose = async (fromConfirm: boolean): Promise<boolean> => {
          if (ws.projectRoot) {
            const enriched = await captureLayoutWithGhostTails(
              term.tabs,
              term.activeTabId,
              term.panes,
            );
            await ws.persistLastLayout(enriched);
            await historyHotExitSave(
              ws.projectRoot,
              usePeekStore.getState().buildHotExitState(),
            ).catch(() => {});
          }
          const returnToWelcome = await windowCloseCheckReturnWelcome(ws.windowLabel).catch(
            () => false,
          );
          if (returnToWelcome) {
            useTerminalStore.getState().resetWorkspace();
            usePeekStore.getState().reset();
            useTreeStore.getState().reset();
            useHistoryStore.getState().setOpen(false);
            useDraftStore.getState().closeDraft();
            await ws.returnToWelcome();
            return false;
          }
          await windowCloseCleanup(ws.windowLabel);
          if (fromConfirm) {
            await destroyCurrentWindow();
          }
          return true;
        };
        if (busy === 0) {
          return executeClose(false);
        }
        ws.requestConfirm({
          title: translate()('confirm.closeTitle'),
          body: translate()('confirm.closeWindowBody', { count: busy }),
          onConfirm: () => {
            void executeClose(true);
          },
        });
        return false;
      }),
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
    useSearchStore.getState().reset(projectRoot);
    const allPresets = [...usePresetStore.getState().presets, ...cfg.customPresets];
    useTerminalStore
      .getState()
      .initForProject(cfg, allPresets, usePresetStore.getState().detectMap);
    void useTreeStore.getState().initProject(projectRoot);
    void usePeekStore.getState().restoreHotExit(projectRoot);
  }, [projectRoot, presetsLoaded]);

  useEffect(() => {
    if (workspaceKind !== 'scratch-home' || projectRoot || !presetsLoaded || !bootReady) {
      scratchInitializedRef.current = false;
      return;
    }
    if (scratchInitializedRef.current) return;
    scratchInitializedRef.current = true;
    usePeekStore.getState().reset();
    const ws = useWorkspaceStore.getState();
    useTerminalStore
      .getState()
      .initForScratch(usePresetStore.getState().presets, ws.scratchInitialCwd || ws.homeDir || '/');
  }, [workspaceKind, projectRoot, presetsLoaded, bootReady]);

  useEffect(() => {
    if (!projectRoot) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let peekTimer: ReturnType<typeof setTimeout> | null = null;
    const initTerm = useTerminalStore.getState();
    let lastJson = JSON.stringify(
      buildLastLayout(initTerm.tabs, initTerm.activeTabId, initTerm.panes),
    );
    let lastHotExitJson = JSON.stringify(usePeekStore.getState().buildHotExitState());
    const flushWithGhost = () => {
      const state = useTerminalStore.getState();
      if (state.tabs.length > 0) {
        const layout = captureLayoutSyncWithGhostTails(state.tabs, state.activeTabId, state.panes);
        void useWorkspaceStore.getState().persistLastLayout(layout);
      }
      const hotExit = usePeekStore.getState().buildHotExitState();
      void historyHotExitSave(projectRoot, hotExit).catch(() => {});
    };
    const unsub = useTerminalStore.subscribe((state) => {
      if (state.tabs.length === 0) return;
      const layout = buildLastLayout(state.tabs, state.activeTabId, state.panes);
      const nextJson = JSON.stringify(layout);
      if (nextJson === lastJson) return;
      lastJson = nextJson;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        void useWorkspaceStore.getState().persistLastLayout(layout);
      }, 500);
    });
    const unsubPeek = usePeekStore.subscribe(() => {
      const hotExit = usePeekStore.getState().buildHotExitState();
      const nextJson = JSON.stringify(hotExit);
      if (nextJson === lastHotExitJson) return;
      lastHotExitJson = nextJson;
      if (peekTimer !== null) clearTimeout(peekTimer);
      peekTimer = setTimeout(() => {
        void historyHotExitSave(projectRoot, hotExit).catch(() => {});
      }, 500);
    });
    window.addEventListener('blur', flushWithGhost);
    window.addEventListener('beforeunload', flushWithGhost);
    return () => {
      if (timer !== null) clearTimeout(timer);
      if (peekTimer !== null) clearTimeout(peekTimer);
      window.removeEventListener('blur', flushWithGhost);
      window.removeEventListener('beforeunload', flushWithGhost);
      unsub();
      unsubPeek();
    };
  }, [projectRoot]);

  const handleRunInstall = (
    paneId: string | null,
    preset: CliPreset,
    command: string,
    autoRegister: boolean,
  ) => {
    const ws = useWorkspaceStore.getState();
    ws.closeSettings();
    const term = useTerminalStore.getState();
    if (paneId) {
      term.launchInstallCommand(paneId, preset, command, autoRegister);
      return;
    }
    if (!ws.projectRoot && ws.workspaceKind === 'welcome') {
      const cwd = ws.homeDir || '/';
      scratchInitializedRef.current = true;
      ws.enterScratchHome(cwd);
      term.initForScratch(usePresetStore.getState().presets, cwd);
      const next = useTerminalStore.getState();
      const firstTab = next.tabs.find((t) => t.id === next.activeTabId) ?? next.tabs[0];
      if (firstTab?.focusedPaneId) {
        next.launchInstallCommand(firstTab.focusedPaneId, preset, command, autoRegister);
      }
      return;
    }
    term.launchInstallInAvailablePane(preset, command, autoRegister);
  };

  if (!bootReady && !projectRoot && workspaceKind === 'welcome') {
    return <div className="app-shell h-screen w-screen" />;
  }

  if (!projectRoot && workspaceKind === 'welcome') {
    return (
      <>
        <WelcomeView onOpenHistory={() => useHistoryStore.getState().setOpen(true, 'sessions')} />
        <HistoryCenterModal />
        <SettingsModal />
        <SkinSwitcherModal />
        <PathRegisterModal onToast={showToast} />
        <InstallRecipeModal onRunInstall={handleRunInstall} onToast={showToast} />
        <ToastOverlay />
      </>
    );
  }

  return (
    <div className="app-shell relative flex h-screen w-screen flex-col overflow-hidden">
      <SkinAmbientStage variant="workspace" chromeStyle={chromeStyle} fxEnabled={fxEnabled} />
      <Titlebar />
      <div className="flex min-h-0 flex-1 overflow-hidden px-2 pb-2">
        {projectRoot ? <FileSidebar /> : null}
        <main className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <SplitTreeView />
          {projectRoot ? <GlassPeekPanel /> : null}
        </main>
      </div>
      {projectRoot ? <QuickOpenModal /> : null}
      <CommandPaletteModal />
      <DraftBoxModal />
      <HistoryCenterModal />
      <SettingsModal />
      <SkinSwitcherModal />
      <PathRegisterModal onToast={showToast} />
      <InstallRecipeModal onRunInstall={handleRunInstall} onToast={showToast} />
      <ConfirmModal />
      <ToastOverlay />
    </div>
  );
}

export function App() {
  const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const isQuick = params?.get('quick') === '1';
  const isDetachedPeek = params?.get('peek') === '1';
  return (
    <>
      {isQuick ? (
        <>
          <QuickTerminalView />
          <ToastOverlay />
        </>
      ) : isDetachedPeek ? (
        <DetachedPeekView />
      ) : (
        <WorkspaceApp />
      )}
      <TooltipLayer />
    </>
  );
}
