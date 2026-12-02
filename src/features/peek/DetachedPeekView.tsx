import { useEffect, useRef } from 'react';

import type { PeekViewMode } from '@/core/contracts/generated';
import { formatAppError, useI18n, useI18nStore } from '@/core/i18n';
import {
  destroyCurrentWindow,
  getCurrentWindowLabel,
  normalizeIpcError,
  onFsChanged,
  onMenuCloseAction,
  onPeekOpenFile,
  onSettingsChanged,
  onWindowCloseRequested,
  settingsGet,
  windowEmitPeekClosed,
  windowEmitPeekInject,
  windowTakePeekPayload,
} from '@/core/ipc';
import {
  isBlockedBrowserShortcut,
  isMacPlatform,
  matchDetachedPeekAction,
} from '@/core/shortcuts/registry';
import { useToastStore } from '@/core/toast';
import { SkinAmbientStage } from '@/design-system/primitives';
import { WindowCaptionControls, useWindowFullscreen } from '@/features/shell';
import { useWorkspaceStore } from '@/features/workspace';
import { applySkin, useSkinStore } from '@/skins';
import { GlassPeekTabBar } from './GlassPeekTabBar';
import { GlassTabContent } from './GlassTabContent';
import { usePeekStore } from './store';

export function DetachedPeekView() {
  const { t } = useI18n();
  const isFullscreen = useWindowFullscreen();
  const showTrafficLights = isMacPlatform() && !isFullscreen;
  const chromeStyle = useSkinStore((s) => s.activeSkin.meta.chromeStyle);
  const fxEnabled = useSkinStore((s) => s.fxEnabled);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);
  const showToast = useToastStore((s) => s.showToast);

  const projectRoot = usePeekStore((s) => s.projectRoot) ?? '';
  const tabsState = usePeekStore((s) => s.tabs);
  const activeTabId = usePeekStore((s) => s.activeTabId);
  const secondaryTabId = usePeekStore((s) => s.secondaryTabId);
  const markdownSplit = usePeekStore((s) => s.markdownSplit);
  const wordWrap = usePeekStore((s) => s.wordWrap);
  const formatting = usePeekStore((s) => s.formatting);
  const activeSelection = usePeekStore((s) => s.activeSelection);

  const openFile = usePeekStore((s) => s.openFile);
  const updateDbTabMeta = usePeekStore((s) => s.updateDbTabMeta);
  const selectTab = usePeekStore((s) => s.selectTab);
  const closeTab = usePeekStore((s) => s.closeTab);
  const reorderTab = usePeekStore((s) => s.reorderTab);
  const toggleSplitCompare = usePeekStore((s) => s.toggleSplitCompare);
  const setSecondaryTab = usePeekStore((s) => s.setSecondaryTab);
  const swapSplitTabs = usePeekStore((s) => s.swapSplitTabs);
  const setViewMode = usePeekStore((s) => s.setViewMode);
  const setDiffLayout = usePeekStore((s) => s.setDiffLayout);
  const setDiffScope = usePeekStore((s) => s.setDiffScope);
  const applyDiffHunk = usePeekStore((s) => s.applyDiffHunk);
  const toggleMarkdownSplit = usePeekStore((s) => s.toggleMarkdownSplit);
  const loadFileChunk = usePeekStore((s) => s.loadFileChunk);
  const toggleTailFollow = usePeekStore((s) => s.toggleTailFollow);
  const refreshTailTab = usePeekStore((s) => s.refreshTailTab);
  const toggleWordWrap = usePeekStore((s) => s.toggleWordWrap);
  const formatActiveFile = usePeekStore((s) => s.formatActiveFile);
  const updateTabDraft = usePeekStore((s) => s.updateTabDraft);
  const saveTabById = usePeekStore((s) => s.saveTabById);
  const discardCurrentFile = usePeekStore((s) => s.discardCurrentFile);
  const reloadFromDisk = usePeekStore((s) => s.reloadFromDisk);
  const dismissDiskConflict = usePeekStore((s) => s.dismissDiskConflict);
  const setActiveSelection = usePeekStore((s) => s.setActiveSelection);

  const params = new URLSearchParams(window.location.search);
  const sourceWindowRef = useRef(params.get('sourceWindow') || 'main');
  const hasMountedTabsRef = useRef(false);

  useEffect(() => {
    const windowLabel = getCurrentWindowLabel();
    const { activeSkin, glassEnabled, fxEnabled: initFx, monoFont } = useSkinStore.getState();
    void applySkin(activeSkin, glassEnabled, initFx, windowLabel, monoFont);

    void settingsGet().then(
      async (saved) => {
        useI18nStore.getState().setPreference(saved.locale);
        await useSkinStore.getState().hydrateFromSettings(saved);
      },
      () => {},
    );

    const search = new URLSearchParams(window.location.search);
    const initProject = search.get('project') ?? '';
    const initFile = search.get('file') ?? '';
    const initMode: PeekViewMode =
      search.get('mode') === 'preview'
        ? 'preview'
        : search.get('mode') === 'diff'
          ? 'diff'
          : 'code';
    const rawLine = search.get('line');
    const initLine = rawLine ? Number.parseInt(rawLine, 10) : null;

    void windowTakePeekPayload(windowLabel)
      .then(async (payload) => {
        if (payload && (payload.tabs.length > 0 || (payload.dbTabs?.length ?? 0) > 0)) {
          if ((payload.dbTabs?.length ?? 0) > 0) {
            const { useDatabaseStore } = await import('@/features/database');
            await useDatabaseStore.getState().initForProject(initProject || null);
          }
          await usePeekStore.getState().hydrateFromHotExitState(initProject, payload, {
            open: true,
            forcePresentation: 'expanded',
          });
          return;
        }
        if (initProject && initFile) {
          await usePeekStore.getState().openFile(initFile, {
            projectRoot: initProject,
            mode: initMode,
            line: Number.isNaN(initLine) ? null : initLine,
            force: true,
          });
        }
      })
      .catch(() => {
        if (initProject && initFile) {
          void usePeekStore.getState().openFile(initFile, {
            projectRoot: initProject,
            mode: initMode,
            line: Number.isNaN(initLine) ? null : initLine,
            force: true,
          });
        }
      });

    let cancelled = false;
    const unlisteners: Array<() => void> = [];
    void Promise.all([
      onSettingsChanged((next) => {
        useI18nStore.getState().setPreference(next.locale);
        void useSkinStore.getState().hydrateFromSettings(next);
      }),
      onPeekOpenFile(async (evt) => {
        if (evt.sourceWindowLabel) {
          sourceWindowRef.current = evt.sourceWindowLabel;
        }
        if (evt.state && (evt.state.tabs.length > 0 || (evt.state.dbTabs?.length ?? 0) > 0)) {
          if ((evt.state.dbTabs?.length ?? 0) > 0) {
            const { useDatabaseStore } = await import('@/features/database');
            await useDatabaseStore.getState().initForProject(evt.projectRoot || null);
          }
          await usePeekStore.getState().hydrateFromHotExitState(evt.projectRoot, evt.state, {
            open: true,
            forcePresentation: 'expanded',
          });
          return;
        }
        void usePeekStore.getState().openFile(evt.relPath, {
          projectRoot: evt.projectRoot,
          mode: evt.mode,
          line: evt.line,
          force: true,
        });
      }),
      onFsChanged((evt) => {
        void usePeekStore.getState().handleFsChanged(evt.modified, evt.removed);
      }),
      onWindowCloseRequested(async () => {
        const cur = usePeekStore.getState();
        const active = cur.tabs.find((tab) => tab.id === cur.activeTabId) ?? cur.tabs[0] ?? null;
        await windowEmitPeekClosed(sourceWindowRef.current, {
          windowLabel: getCurrentWindowLabel(),
          relPath: active?.relPath ?? cur.relPath,
          mode: active?.viewMode ?? cur.viewMode,
          state: cur.buildHotExitState(),
        }).catch(() => {});
        return true;
      }),
      onMenuCloseAction((closeMode) => {
        const cur = usePeekStore.getState();
        if (closeMode === 'active' && cur.activeTabId) {
          cur.closeTab(cur.activeTabId);
          return;
        }
        void destroyCurrentWindow();
      }),
    ]).then((fns) => {
      if (cancelled) {
        for (const fn of fns) fn();
        return;
      }
      unlisteners.push(...fns);
    });

    const onKeyDown = (e: KeyboardEvent) => {
      const action = matchDetachedPeekAction(e);
      if (!action) return;
      const cur = usePeekStore.getState();
      if (action === 'peek.toggleWordWrap') {
        e.preventDefault();
        cur.toggleWordWrap();
      } else if (action === 'peek.save') {
        if (cur.activeTabId) {
          e.preventDefault();
          void cur.saveTabById(cur.activeTabId);
        }
      } else if (action === 'terminal.closePane') {
        if (cur.activeTabId) {
          e.preventDefault();
          cur.closeTab(cur.activeTabId);
        }
      } else if (action === 'terminal.prevTab' || action === 'terminal.nextTab') {
        if (cur.tabs.length > 1 && cur.activeTabId) {
          e.preventDefault();
          const idx = cur.tabs.findIndex((tab) => tab.id === cur.activeTabId);
          if (idx !== -1) {
            const nextIdx =
              action === 'terminal.prevTab'
                ? (idx - 1 + cur.tabs.length) % cur.tabs.length
                : (idx + 1) % cur.tabs.length;
            const target = cur.tabs[nextIdx];
            if (target) cur.selectTab(target.id);
          }
        }
      }
    };
    const isMac = isMacPlatform();
    const onBubbleKeyDown = (e: KeyboardEvent) => {
      if (isBlockedBrowserShortcut(e, isMac)) {
        e.preventDefault();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keydown', onBubbleKeyDown, false);

    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keydown', onBubbleKeyDown, false);
      for (const fn of unlisteners) fn();
    };
  }, []);

  useEffect(() => {
    if (tabsState.length > 0) {
      hasMountedTabsRef.current = true;
      return;
    }
    if (!hasMountedTabsRef.current) return;
    void windowEmitPeekClosed(sourceWindowRef.current, {
      windowLabel: getCurrentWindowLabel(),
      relPath: null,
      mode: null,
      state: usePeekStore.getState().buildHotExitState(),
    })
      .catch(() => {})
      .finally(() => {
        void destroyCurrentWindow();
      });
  }, [tabsState.length]);

  const primaryTab = tabsState.find((tab) => tab.id === activeTabId) ?? tabsState[0] ?? null;
  if (!primaryTab) return null;

  const secondaryTab =
    secondaryTabId && secondaryTabId !== primaryTab.id
      ? (tabsState.find((tab) => tab.id === secondaryTabId) ?? null)
      : null;
  const splitOptions = tabsState
    .filter((tab) => tab.id !== primaryTab.id)
    .map((tab) => ({ id: tab.id, title: tab.title, relPath: tab.relPath }));

  const emitInject = (
    tabRelPath: string,
    kind: 'lineRef' | 'snippet',
    target: 'active' | 'all' | string,
  ) => {
    if (!activeSelection) return;
    void windowEmitPeekInject(sourceWindowRef.current, {
      kind,
      target: target === 'all' ? 'all' : 'active',
      relPath: tabRelPath,
      absPath: projectRoot ? `${projectRoot}/${tabRelPath}` : tabRelPath,
      startLine: activeSelection.startLine,
      endLine: activeSelection.endLine,
      code: kind === 'snippet' ? activeSelection.text : null,
    }).then(
      () => showToast(t('peek.sentToMainWindowToast'), 'info'),
      (err: unknown) => showToast(formatAppError(normalizeIpcError(err), t), 'error'),
    );
  };

  const handleDiscard = (tabId: string, tabRelPath: string) => {
    requestConfirm({
      title: t('peek.discardConfirmTitle'),
      body: t('peek.discardTrackedBody', { path: tabRelPath }),
      confirmLabel: t('confirm.discardAction'),
      onConfirm: () => {
        void discardCurrentFile(tabId).catch((err: unknown) =>
          showToast(formatAppError(normalizeIpcError(err), t), 'error'),
        );
      },
    });
  };

  const handleApplyHunk = (
    tabId: string,
    tabRelPath: string,
    patch: string,
    action: import('@/core/contracts/generated').GitHunkAction,
  ) => {
    const run = () => {
      void applyDiffHunk(patch, action, tabId).catch((err: unknown) =>
        showToast(formatAppError(normalizeIpcError(err), t), 'error'),
      );
    };
    if (action === 'discard') {
      requestConfirm({
        title: t('peek.hunkDiscardConfirmTitle'),
        body: t('peek.hunkDiscardConfirmBody', { path: tabRelPath }),
        confirmLabel: t('confirm.discardAction'),
        onConfirm: run,
      });
      return;
    }
    run();
  };

  const renderPaneColumn = (tab: (typeof tabsState)[number], isSecondary: boolean) => (
    <GlassTabContent
      key={tab.id}
      tab={tab}
      isSecondary={isSecondary}
      projectRoot={projectRoot}
      isRemoteSftp={false}
      gitEntries={{}}
      markdownSplit={markdownSplit}
      wordWrap={wordWrap}
      formatting={formatting}
      activeSelection={activeSelection}
      feedPanes={[]}
      splitOptions={isSecondary ? splitOptions : undefined}
      onToggleMarkdownSplit={!isSecondary ? toggleMarkdownSplit : undefined}
      onSelectSecondaryTab={isSecondary ? (id) => setSecondaryTab(id) : undefined}
      onSwapSplit={isSecondary ? swapSplitTabs : undefined}
      onCloseSplit={isSecondary ? () => setSecondaryTab(null) : undefined}
      onSetViewMode={(mode) => void setViewMode(mode, tab.id)}
      onSetDiffLayout={(layout) => setDiffLayout(layout, tab.id)}
      onSetDiffScope={(scope) => void setDiffScope(scope, tab.id)}
      onSave={() => void saveTabById(tab.id)}
      onDiscard={() => handleDiscard(tab.id, tab.relPath)}
      onDraftChange={(next) => updateTabDraft(tab.id, next)}
      onToggleWordWrap={toggleWordWrap}
      onFormatFile={() => void formatActiveFile(tab.id)}
      onChunkNavigate={(dir) => void loadFileChunk(tab.id, dir)}
      onToggleTailFollow={() => void toggleTailFollow(tab.id)}
      onRefreshTail={() => void refreshTailTab(tab.id)}
      onApplyHunk={(patch, action) => handleApplyHunk(tab.id, tab.relPath, patch, action)}
      onReloadFromDisk={() => void reloadFromDisk(tab.id)}
      onDismissConflict={() => dismissDiskConflict(tab.id)}
      onSelectionChange={setActiveSelection}
      onSendLineRef={(target) => emitInject(tab.relPath, 'lineRef', target)}
      onSendSnippet={(target) => emitInject(tab.relPath, 'snippet', target)}
      onOpenRelPath={(targetPath, opts) => void openFile(targetPath, opts)}
      onUpdateDbMeta={(patch) => updateDbTabMeta(tab.id, patch)}
    />
  );

  const titleLabel = primaryTab.kind.startsWith('db-') ? primaryTab.title : primaryTab.relPath;

  return (
    <div className="app-shell relative flex h-screen w-screen flex-col overflow-hidden">
      <SkinAmbientStage variant="workspace" chromeStyle={chromeStyle} fxEnabled={fxEnabled} />
      <header className="glass-chrome relative z-20 flex h-titlebar shrink-0 items-center gap-2 px-2 select-none">
        <div
          data-tauri-drag-region
          style={{ width: showTrafficLights ? 'var(--dim-traffic-lights-safe-w, 76px)' : '4px' }}
          className="titlebar-sidebar-spacer h-full shrink-0"
        />
        <div
          data-tauri-drag-region
          className="min-w-0 flex-1 truncate font-display text-[11.5px] font-medium text-secondary"
        >
          {titleLabel}
        </div>
        <div data-tauri-drag-region className="shrink-0 pr-2 font-mono text-[10.5px] text-muted">
          {tabsState.length > 1 ? t('peek.detachedTabsCount', { count: tabsState.length }) : ''}
        </div>
        <WindowCaptionControls />
      </header>
      <div className="relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden px-2 pb-2">
        <div
          data-focus-scope="editor"
          className="glass-peek-panel flex min-h-0 flex-1 flex-col overflow-hidden rounded-skin-md"
        >
          <GlassPeekTabBar
            tabs={tabsState}
            activeTabId={primaryTab.id}
            presentation="expanded"
            onSelectTab={selectTab}
            onCloseTab={(tabId) => closeTab(tabId)}
            onReorderTab={reorderTab}
            canSplitCompare={tabsState.length >= 2}
            splitCompareActive={Boolean(secondaryTab)}
            onToggleSplitCompare={toggleSplitCompare}
          />
          {secondaryTab ? (
            <div className="flex min-h-0 flex-1 divide-x divide-subtle overflow-hidden">
              {renderPaneColumn(primaryTab, false)}
              {renderPaneColumn(secondaryTab, true)}
            </div>
          ) : (
            renderPaneColumn(primaryTab, false)
          )}
        </div>
      </div>
    </div>
  );
}
