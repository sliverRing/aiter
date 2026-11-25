import { Suspense, lazy, useEffect, useRef } from 'react';

import type { PeekViewMode } from '@/core/contracts/generated';
import { formatAppError, useI18n, useI18nStore } from '@/core/i18n';
import {
  destroyCurrentWindow,
  getCurrentWindowLabel,
  normalizeIpcError,
  onFsChanged,
  onPeekOpenFile,
  onSettingsChanged,
  onWindowCloseRequested,
  settingsGet,
  windowEmitPeekClosed,
  windowEmitPeekInject,
  windowTakePeekPayload,
} from '@/core/ipc';
import { isMacPlatform } from '@/core/shortcuts/registry';
import { useToastStore } from '@/core/toast';
import { SkinAmbientStage } from '@/design-system/primitives';
import { ToastOverlay } from '@/features/shell';
import { ConfirmModal, useWorkspaceStore } from '@/features/workspace';
import { applySkin, useSkinStore } from '@/skins';
import { GlassPeekBody } from './GlassPeekBody';
import { GlassPeekHeader } from './GlassPeekHeader';
import { GlassPeekTabBar } from './GlassPeekTabBar';
import { usePeekStore } from './store';
import type { DbGlassTabKind } from './tabHelpers';

const LazyDatabaseGlassTabView = lazy(() =>
  import('@/features/database').then((m) => ({ default: m.DatabaseGlassTabView })),
);

export function DetachedPeekView() {
  const { t } = useI18n();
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

  const selectTab = usePeekStore((s) => s.selectTab);
  const closeTab = usePeekStore((s) => s.closeTab);
  const reorderTab = usePeekStore((s) => s.reorderTab);
  const toggleSplitCompare = usePeekStore((s) => s.toggleSplitCompare);
  const setSecondaryTab = usePeekStore((s) => s.setSecondaryTab);
  const swapSplitTabs = usePeekStore((s) => s.swapSplitTabs);
  const setViewMode = usePeekStore((s) => s.setViewMode);
  const setDiffLayout = usePeekStore((s) => s.setDiffLayout);
  const setDiffScope = usePeekStore((s) => s.setDiffScope);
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
            void import('@/features/database').then((m) =>
              m.useDatabaseStore.getState().initForProject(initProject || null),
            );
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
      onPeekOpenFile((evt) => {
        if (evt.sourceWindowLabel) {
          sourceWindowRef.current = evt.sourceWindowLabel;
        }
        if (evt.state && (evt.state.tabs.length > 0 || (evt.state.dbTabs?.length ?? 0) > 0)) {
          if ((evt.state.dbTabs?.length ?? 0) > 0) {
            void import('@/features/database').then((m) =>
              m.useDatabaseStore.getState().initForProject(evt.projectRoot || null),
            );
          }
          void usePeekStore.getState().hydrateFromHotExitState(evt.projectRoot, evt.state, {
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
    ]).then((fns) => {
      if (cancelled) {
        for (const fn of fns) fn();
        return;
      }
      unlisteners.push(...fns);
    });

    const onKeyDown = (e: KeyboardEvent) => {
      const mod = isMacPlatform() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      const cur = usePeekStore.getState();
      if (key === 's' && !e.shiftKey && !e.altKey) {
        if (cur.activeTabId) {
          e.preventDefault();
          void cur.saveTabById(cur.activeTabId);
        }
      } else if (key === 'w' && !e.shiftKey && !e.altKey) {
        if (cur.activeTabId) {
          e.preventDefault();
          cur.closeTab(cur.activeTabId);
        }
      } else if (e.shiftKey && !e.altKey && (e.key === '[' || e.key === ']')) {
        if (cur.tabs.length > 1 && cur.activeTabId) {
          e.preventDefault();
          const idx = cur.tabs.findIndex((tab) => tab.id === cur.activeTabId);
          if (idx !== -1) {
            const nextIdx =
              e.key === '['
                ? (idx - 1 + cur.tabs.length) % cur.tabs.length
                : (idx + 1) % cur.tabs.length;
            const target = cur.tabs[nextIdx];
            if (target) cur.selectTab(target.id);
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);

    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKeyDown, true);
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

  const renderPaneColumn = (tab: (typeof tabsState)[number], isSecondary: boolean) => {
    if (tab.kind.startsWith('db-') && tab.dbMeta) {
      return (
        <div key={tab.id} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center text-[12px] text-muted">
                {t('peek.loading')}
              </div>
            }
          >
            <LazyDatabaseGlassTabView
              tabId={tab.id}
              kind={tab.kind as DbGlassTabKind}
              meta={tab.dbMeta}
            />
          </Suspense>
        </div>
      );
    }
    const tabIsBinary =
      tab.viewMode === 'diff' ? Boolean(tab.diffData?.isBinary) : Boolean(tab.fileData?.isBinary);
    const tabCanSave = !tabIsBinary && !tab.fileData?.truncated;
    return (
      <div key={tab.id} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <GlassPeekHeader
          relPath={tab.relPath}
          isDirty={tab.isDirty}
          canSave={tabCanSave}
          saving={tab.saving}
          hasGitChange={tab.viewMode === 'diff' || Boolean(tab.diffData)}
          viewMode={tab.viewMode}
          diffLayout={tab.diffLayout}
          diffScope={tab.diffScope}
          commitShortHash={tab.commitShortHash}
          markdownSplit={!isSecondary ? markdownSplit : undefined}
          onToggleMarkdownSplit={!isSecondary ? toggleMarkdownSplit : undefined}
          secondaryTabOptions={isSecondary ? splitOptions : undefined}
          selectedSecondaryTabId={isSecondary ? tab.id : undefined}
          onSelectSecondaryTab={isSecondary ? (id) => setSecondaryTab(id) : undefined}
          onSwapSplit={isSecondary ? swapSplitTabs : undefined}
          onCloseSplit={isSecondary ? () => setSecondaryTab(null) : undefined}
          onSetViewMode={(mode) => void setViewMode(mode, tab.id)}
          onSetDiffLayout={(layout) => setDiffLayout(layout, tab.id)}
          onSetDiffScope={(scope) => void setDiffScope(scope, tab.id)}
          onSave={() => void saveTabById(tab.id)}
          onDiscard={() => handleDiscard(tab.id, tab.relPath)}
        />
        <GlassPeekBody
          projectRoot={projectRoot}
          relPath={tab.relPath}
          viewMode={tab.viewMode}
          diffLayout={tab.diffLayout}
          diffScope={tab.diffScope}
          commitShortHash={tab.commitShortHash}
          markdownSplit={!isSecondary ? markdownSplit : false}
          chunkState={tab.chunkState}
          wordWrap={wordWrap}
          formatting={formatting}
          loading={tab.loading}
          error={tab.error}
          fileData={tab.fileData}
          diffData={tab.diffData}
          draftContent={tab.draftContent}
          targetLine={tab.targetLine}
          jumpNonce={tab.jumpNonce}
          diskChangedWhileDirty={tab.diskChangedWhileDirty}
          activeSelection={isSecondary ? null : activeSelection}
          panes={[]}
          onDraftChange={(next) => updateTabDraft(tab.id, next)}
          onSave={() => void saveTabById(tab.id)}
          onToggleWordWrap={toggleWordWrap}
          onFormatFile={() => void formatActiveFile(tab.id)}
          onChunkNavigate={(dir) => void loadFileChunk(tab.id, dir)}
          onToggleTailFollow={() => void toggleTailFollow(tab.id)}
          onRefreshTail={() => void refreshTailTab(tab.id)}
          onReloadFromDisk={() => void reloadFromDisk(tab.id)}
          onDismissConflict={() => dismissDiskConflict(tab.id)}
          onSelectionChange={setActiveSelection}
          onSendLineRef={(target) => emitInject(tab.relPath, 'lineRef', target)}
          onSendSnippet={(target) => emitInject(tab.relPath, 'snippet', target)}
        />
      </div>
    );
  };

  const titleLabel = primaryTab.kind.startsWith('db-') ? primaryTab.title : primaryTab.relPath;

  return (
    <div className="app-shell relative flex h-screen w-screen flex-col overflow-hidden">
      <SkinAmbientStage variant="workspace" chromeStyle={chromeStyle} fxEnabled={fxEnabled} />
      <header className="glass-chrome flex h-titlebar shrink-0 items-center gap-2 px-2 select-none">
        <div data-tauri-drag-region className="h-full w-[80px] shrink-0" />
        <div
          data-tauri-drag-region
          className="min-w-0 flex-1 truncate font-display text-[11.5px] font-medium text-secondary"
        >
          {titleLabel}
        </div>
        <div data-tauri-drag-region className="shrink-0 pr-2 font-mono text-[10.5px] text-muted">
          {tabsState.length > 1 ? `${tabsState.length} tabs` : ''}
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-2 pb-2">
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
      <ConfirmModal />
      <ToastOverlay />
    </div>
  );
}
