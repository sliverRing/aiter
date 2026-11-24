import { useEffect } from 'react';

import { formatAppError, translate, useI18nStore } from '@/core/i18n';
import {
  destroyCurrentWindow,
  envGetSummary,
  getCurrentWindowLabel,
  normalizeIpcError,
  onFsChanged,
  onGitStatusChanged,
  onLayoutCommand,
  onMenuOpenProject,
  onPeekDetachedClosed,
  onPeekInject,
  onPtyExit,
  onPtyStatus,
  onWindowCloseRequested,
  onWindowFileDrop,
  settingsGet,
  windowCloseCleanup,
} from '@/core/ipc';
import { SkinAmbientStage, TooltipLayer } from '@/design-system/primitives';
import { CommandPaletteModal, QuickOpenModal } from '@/features/command-palette';
import { DetachedPeekView, GlassPeekPanel, usePeekStore } from '@/features/peek';
import { usePresetStore } from '@/features/presets';
import { SettingsModal, SkinSwitcherModal } from '@/features/settings';
import { Titlebar, ToastOverlay, useGlobalShortcuts } from '@/features/shell';
import { FileSidebar, useTreeStore } from '@/features/sidebar';
import {
  DraftBoxModal,
  SplitTreeView,
  buildLastLayout,
  useDraftStore,
  useTerminalStore,
} from '@/features/terminal';
import { ConfirmModal, WelcomeView, useWorkspaceStore } from '@/features/workspace';
import { applySkin, useSkinStore } from '@/skins';

function WorkspaceApp() {
  useGlobalShortcuts();

  const projectRoot = useWorkspaceStore((s) => s.projectRoot);
  const presetsLoaded = usePresetStore((s) => s.loaded);
  const chromeStyle = useSkinStore((s) => s.activeSkin.meta.chromeStyle);
  const fxEnabled = useSkinStore((s) => s.fxEnabled);

  useEffect(() => {
    const windowLabel = getCurrentWindowLabel();
    const { activeSkin, glassEnabled, fxEnabled, monoFont } = useSkinStore.getState();
    void applySkin(activeSkin, glassEnabled, fxEnabled, windowLabel, monoFont);

    void settingsGet().then(
      async (saved) => {
        useI18nStore.getState().setPreference(saved.locale);
        await useSkinStore.getState().hydrateFromSettings(saved);
      },
      () => {},
    );

    const initialProject = new URLSearchParams(window.location.search).get('project');
    void usePresetStore.getState().loadPresets();
    void useDraftStore.getState().loadSnippets();
    void useWorkspaceStore
      .getState()
      .initWindow(initialProject)
      .catch((err: unknown) => {
        useTerminalStore
          .getState()
          .showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
      });

    void envGetSummary().then(
      (summary) => useTerminalStore.getState().setEnvSummary(summary),
      () => {},
    );

    const unlisteners: Array<() => void> = [];
    let cancelled = false;
    const onWinFocus = () => {
      const term = useTerminalStore.getState();
      if (term.activeTabId) term.selectTab(term.activeTabId);
    };
    window.addEventListener('focus', onWinFocus);

    void Promise.all([
      onPtyStatus((evt) => useTerminalStore.getState().applyStatusEvent(evt)),
      onPtyExit((evt) => useTerminalStore.getState().applyExitEvent(evt)),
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
        term.showToast(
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
        const mode =
          requestedMode === 'new-window' || ws.projectRoot !== null ? 'new-window' : 'replace';
        void ws.browseAndOpenProject(mode).catch((err: unknown) => {
          useTerminalStore
            .getState()
            .showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
        });
      }),
      onWindowFileDrop((paths) => {
        const firstPath = paths[0];
        if (!firstPath) return;
        const ws = useWorkspaceStore.getState();
        const mode = ws.projectRoot === null ? 'replace' : 'new-window';
        void ws.openProjectPath(firstPath, mode).catch((err: unknown) => {
          useTerminalStore
            .getState()
            .showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
        });
      }),
      onWindowCloseRequested(async () => {
        const term = useTerminalStore.getState();
        const ws = useWorkspaceStore.getState();
        const busy = term.countBusyTotal();
        const flushAndClose = async () => {
          if (ws.projectRoot) {
            await ws.persistLastLayout(buildLastLayout(term.tabs, term.activeTabId, term.panes));
          }
          await windowCloseCleanup(ws.windowLabel);
        };
        if (busy === 0) {
          await flushAndClose();
          return true;
        }
        ws.requestConfirm({
          title: translate()('confirm.closeTitle'),
          body: translate()('confirm.closeWindowBody', { count: busy }),
          onConfirm: () => {
            void flushAndClose().then(() => destroyCurrentWindow());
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
      window.removeEventListener('focus', onWinFocus);
      for (const unlisten of unlisteners) unlisten();
    };
  }, []);

  useEffect(() => {
    const cfg = useWorkspaceStore.getState().projectConfig;
    if (!projectRoot || !cfg || !presetsLoaded) return;
    usePeekStore.getState().reset();
    const allPresets = [...usePresetStore.getState().presets, ...cfg.customPresets];
    useTerminalStore.getState().initForProject(cfg, allPresets);
    void useTreeStore.getState().initProject(projectRoot);
  }, [projectRoot, presetsLoaded]);

  useEffect(() => {
    if (!projectRoot) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const initTerm = useTerminalStore.getState();
    let lastJson = JSON.stringify(
      buildLastLayout(initTerm.tabs, initTerm.activeTabId, initTerm.panes),
    );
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
    return () => {
      if (timer !== null) clearTimeout(timer);
      unsub();
    };
  }, [projectRoot]);

  if (!projectRoot) {
    return (
      <>
        <WelcomeView />
        <SettingsModal />
        <SkinSwitcherModal />
        <ToastOverlay />
      </>
    );
  }

  return (
    <div className="app-shell relative flex h-screen w-screen flex-col overflow-hidden">
      <SkinAmbientStage variant="workspace" chromeStyle={chromeStyle} fxEnabled={fxEnabled} />
      <Titlebar />
      <div className="flex min-h-0 flex-1 overflow-hidden px-2 pb-2">
        <FileSidebar />
        <main className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <SplitTreeView />
          <GlassPeekPanel />
        </main>
      </div>
      <QuickOpenModal />
      <CommandPaletteModal />
      <DraftBoxModal />
      <SettingsModal />
      <SkinSwitcherModal />
      <ConfirmModal />
      <ToastOverlay />
    </div>
  );
}

export function App() {
  const isDetachedPeek =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('peek') === '1';
  return (
    <>
      {isDetachedPeek ? <DetachedPeekView /> : <WorkspaceApp />}
      <TooltipLayer />
    </>
  );
}
