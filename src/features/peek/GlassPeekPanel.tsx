import { type MouseEvent as ReactMouseEvent, useMemo, useRef } from 'react';

import type { GitHunkAction } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { clipboardWriteText, normalizeIpcError, windowEmitRemoteSendToAi } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { usePresence, useResizeDrag } from '@/design-system/primitives';
import { useTreeStore } from '@/features/sidebar';
import { collectLeafPaneIds, useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { GlassPeekBody } from './GlassPeekBody';
import { GlassPeekHeader } from './GlassPeekHeader';
import { GlassPeekTabBar } from './GlassPeekTabBar';
import type { FeedTargetPane } from './SelectionFeedCapsule';
import { computeSmartDodgePlacement } from './smartDodge';
import { usePeekStore } from './store';

export function GlassPeekPanel() {
  const { t } = useI18n();
  const trackResize = useResizeDrag();
  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot) ?? '';
  const remoteHostName = useWorkspaceStore((s) => s.remoteHostName) ?? 'remote';
  const isRemoteSftp = workspaceKind === 'remote-sftp';
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);
  const gitEntries = useTreeStore((s) => s.gitEntries);

  const tabs = useTerminalStore((s) => s.tabs);
  const activeTabId = useTerminalStore((s) => s.activeTabId);
  const panes = useTerminalStore((s) => s.panes);
  const injectLineRefToTarget = useTerminalStore((s) => s.injectLineRefToTarget);
  const injectSnippetToTarget = useTerminalStore((s) => s.injectSnippetToTarget);
  const countActiveTabBroadcastTargets = useTerminalStore((s) => s.countActiveTabBroadcastTargets);
  const showToast = useToastStore((s) => s.showToast);

  const isOpen = usePeekStore((s) => s.isOpen);
  const presentation = usePeekStore((s) => s.presentation);
  const pinnedWidth = usePeekStore((s) => s.pinnedWidth);
  const tabsState = usePeekStore((s) => s.tabs);
  const activePeekTabId = usePeekStore((s) => s.activeTabId);
  const secondaryTabId = usePeekStore((s) => s.secondaryTabId);
  const markdownSplit = usePeekStore((s) => s.markdownSplit);
  const relPath = usePeekStore((s) => s.relPath);
  const wordWrap = usePeekStore((s) => s.wordWrap);
  const formatting = usePeekStore((s) => s.formatting);
  const activeSelection = usePeekStore((s) => s.activeSelection);

  const selectPeekTab = usePeekStore((s) => s.selectTab);
  const closePeekTab = usePeekStore((s) => s.closeTab);
  const reorderPeekTab = usePeekStore((s) => s.reorderTab);
  const setViewMode = usePeekStore((s) => s.setViewMode);
  const setDiffLayout = usePeekStore((s) => s.setDiffLayout);
  const setDiffScope = usePeekStore((s) => s.setDiffScope);
  const applyDiffHunk = usePeekStore((s) => s.applyDiffHunk);
  const togglePinned = usePeekStore((s) => s.togglePinned);
  const toggleExpanded = usePeekStore((s) => s.toggleExpanded);
  const toggleSplitCompare = usePeekStore((s) => s.toggleSplitCompare);
  const setSecondaryTab = usePeekStore((s) => s.setSecondaryTab);
  const swapSplitTabs = usePeekStore((s) => s.swapSplitTabs);
  const toggleMarkdownSplit = usePeekStore((s) => s.toggleMarkdownSplit);
  const toggleWordWrap = usePeekStore((s) => s.toggleWordWrap);
  const formatActiveFile = usePeekStore((s) => s.formatActiveFile);
  const setPinnedWidth = usePeekStore((s) => s.setPinnedWidth);
  const updateTabDraft = usePeekStore((s) => s.updateTabDraft);
  const saveTabById = usePeekStore((s) => s.saveTabById);
  const loadFileChunk = usePeekStore((s) => s.loadFileChunk);
  const toggleTailFollow = usePeekStore((s) => s.toggleTailFollow);
  const refreshTailTab = usePeekStore((s) => s.refreshTailTab);
  const discardCurrentFile = usePeekStore((s) => s.discardCurrentFile);
  const reloadFromDisk = usePeekStore((s) => s.reloadFromDisk);
  const dismissDiskConflict = usePeekStore((s) => s.dismissDiskConflict);
  const setActiveSelection = usePeekStore((s) => s.setActiveSelection);
  const detachToWindow = usePeekStore((s) => s.detachToWindow);
  const close = usePeekStore((s) => s.close);

  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  const dodge = useMemo(
    () => computeSmartDodgePlacement(activeTab?.root, activeTab?.focusedPaneId),
    [activeTab?.root, activeTab?.focusedPaneId],
  );

  const feedPanes = useMemo<FeedTargetPane[]>(() => {
    if (!activeTab) return [];
    const leafIds = collectLeafPaneIds(activeTab.root);
    return leafIds
      .map((id, idx) => {
        const pane = panes[id];
        if (!pane || pane.mode !== 'terminal') return null;
        return { id, index: idx + 1, title: pane.title, focused: id === activeTab.focusedPaneId };
      })
      .filter((item): item is FeedTargetPane => item !== null);
  }, [activeTab, panes]);

  const visible = isOpen && Boolean(relPath) && Boolean(projectRoot);
  const { mounted, phase } = usePresence(visible, 170);
  const lastDockRef = useRef<'left' | 'right'>(dodge.dockSide);
  const lastPathRef = useRef<string | null>(relPath);
  if (visible && relPath) {
    lastDockRef.current = dodge.dockSide;
    lastPathRef.current = relPath;
  }
  const activeRelPath = relPath ?? lastPathRef.current;

  if (!mounted || !activeRelPath || !projectRoot) return null;

  const primaryTab = tabsState.find((tab) => tab.id === activePeekTabId) ?? tabsState[0] ?? null;
  const secondaryTab =
    presentation === 'expanded' && secondaryTabId && secondaryTabId !== primaryTab?.id
      ? (tabsState.find((tab) => tab.id === secondaryTabId) ?? null)
      : null;
  const splitOptions = tabsState
    .filter((tab) => tab.id !== primaryTab?.id)
    .map((tab) => ({ id: tab.id, title: tab.title, relPath: tab.relPath }));

  const handleApplyHunk = (
    tabId: string,
    tabRelPath: string,
    patch: string,
    action: GitHunkAction,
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

  const handleDiscard = (tabId: string, tabRelPath: string) => {
    const status = gitEntries[tabRelPath] ?? 'modified';
    const isUntracked = status === 'untracked' || status === 'added';
    requestConfirm({
      title: t('peek.discardConfirmTitle'),
      body: isUntracked
        ? t('peek.discardUntrackedBody', { path: tabRelPath })
        : t('peek.discardTrackedBody', { path: tabRelPath }),
      confirmLabel: t('confirm.discardAction'),
      onConfirm: () => {
        void discardCurrentFile(tabId).catch((err: unknown) =>
          showToast(formatAppError(normalizeIpcError(err), t), 'error'),
        );
      },
    });
  };

  const finalizeInject = (
    count: number,
    kind: 'line' | 'snippet',
    target: 'active' | 'all' | string,
  ) => {
    if (count === 0) {
      showToast(t('draft.noRunningPane'), 'error');
      return;
    }
    const skippedSsh = target === 'all' ? countActiveTabBroadcastTargets().remoteSshRunning : 0;
    if (skippedSsh > 0) {
      showToast(t('draft.broadcastSkippedRemoteToast', { count, skipped: skippedSsh }), 'info');
    } else {
      showToast(
        kind === 'line'
          ? t('peek.injectedLineToast', { count })
          : t('peek.injectedSnippetToast', { count }),
        'info',
      );
    }
    if (presentation === 'overlay') close();
    window.dispatchEvent(new Event('aiter:focus-terminal'));
  };

  const handleSendLineRef = (target: 'active' | 'all' | string) => {
    if (!activeSelection) return;
    const absPath = `${projectRoot}/${activeRelPath}`;
    const count = injectLineRefToTarget(
      target,
      activeRelPath,
      absPath,
      activeSelection.startLine,
      activeSelection.endLine,
    );
    finalizeInject(count, 'line', target);
  };

  const handleSendSnippet = (target: 'active' | 'all' | string) => {
    if (!activeSelection) return;
    const count = injectSnippetToTarget(
      target,
      activeRelPath,
      activeSelection.startLine,
      activeSelection.endLine,
      activeSelection.text,
    );
    finalizeInject(count, 'snippet', target);
  };

  const handleSendToLocalAi = async (tab: (typeof tabsState)[number]) => {
    const textToSend =
      activeSelection && tab.id === primaryTab?.id ? activeSelection.text : tab.draftContent;
    if (!textToSend.trim()) return;
    try {
      const sent = await windowEmitRemoteSendToAi(remoteHostName, tab.relPath, textToSend);
      if (sent) {
        showToast(t('sftp.sentToLocalAiToast'), 'info');
      } else {
        await clipboardWriteText(textToSend);
        showToast(t('sftp.noLocalAiCopiedToast'), 'info');
      }
    } catch {
      await clipboardWriteText(textToSend).catch(() => {});
      showToast(t('sftp.noLocalAiCopiedToast'), 'info');
    }
  };

  const startPinnedResize = (e: ReactMouseEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const initial = pinnedWidth;
    trackResize('col-resize', (moveEvt) => setPinnedWidth(initial - (moveEvt.clientX - startX)));
  };

  const renderPaneColumn = (tab: (typeof tabsState)[number], isSecondary: boolean) => {
    const tabIsBinary =
      tab.viewMode === 'diff' ? Boolean(tab.diffData?.isBinary) : Boolean(tab.fileData?.isBinary);
    const tabCanSave = !tabIsBinary && !tab.fileData?.truncated;
    const tabHasGitChange = Boolean(gitEntries[tab.relPath]);
    return (
      <div key={tab.id} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <GlassPeekHeader
          relPath={tab.relPath}
          isDirty={tab.isDirty}
          canSave={tabCanSave}
          saving={tab.saving}
          hasGitChange={!isRemoteSftp && tabHasGitChange}
          isRemoteSftp={isRemoteSftp}
          viewMode={tab.viewMode}
          diffLayout={tab.diffLayout}
          diffScope={tab.diffScope}
          commitShortHash={tab.commitShortHash}
          markdownSplit={!isSecondary ? markdownSplit : undefined}
          onToggleMarkdownSplit={!isSecondary ? toggleMarkdownSplit : undefined}
          onSendToLocalAi={isRemoteSftp ? () => void handleSendToLocalAi(tab) : undefined}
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
          disableLsp={isRemoteSftp}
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
          panes={feedPanes}
          onDraftChange={(next) => updateTabDraft(tab.id, next)}
          onSave={() => void saveTabById(tab.id)}
          onToggleWordWrap={toggleWordWrap}
          onFormatFile={() => void formatActiveFile(tab.id)}
          onChunkNavigate={(dir) => void loadFileChunk(tab.id, dir)}
          onToggleTailFollow={() => void toggleTailFollow(tab.id)}
          onRefreshTail={() => void refreshTailTab(tab.id)}
          onApplyHunk={(patch, action) => handleApplyHunk(tab.id, tab.relPath, patch, action)}
          onSwitchDiffScope={(scope) => void setDiffScope(scope, tab.id)}
          onReloadFromDisk={() => void reloadFromDisk(tab.id)}
          onDismissConflict={() => dismissDiskConflict(tab.id)}
          onSelectionChange={setActiveSelection}
          onSendLineRef={handleSendLineRef}
          onSendSnippet={handleSendSnippet}
        />
      </div>
    );
  };

  const panelInner = (
    <div
      data-focus-scope="editor"
      className="glass-peek-panel flex h-full w-full flex-col overflow-hidden rounded-skin-md"
    >
      <GlassPeekTabBar
        tabs={tabsState}
        activeTabId={activePeekTabId}
        presentation={presentation}
        onSelectTab={selectPeekTab}
        onCloseTab={(tabId) => closePeekTab(tabId)}
        onReorderTab={reorderPeekTab}
        canSplitCompare={tabsState.length >= 2}
        splitCompareActive={Boolean(secondaryTab)}
        onToggleSplitCompare={toggleSplitCompare}
        onToggleExpand={toggleExpanded}
        onTogglePin={togglePinned}
        onDetach={() => void detachToWindow()}
        onClose={() => close()}
      />
      {primaryTab ? (
        secondaryTab ? (
          <div className="flex min-h-0 flex-1 divide-x divide-subtle overflow-hidden">
            {renderPaneColumn(primaryTab, false)}
            {renderPaneColumn(secondaryTab, true)}
          </div>
        ) : (
          renderPaneColumn(primaryTab, false)
        )
      ) : null}
    </div>
  );

  if (presentation === 'expanded') {
    return (
      <div
        data-side="expanded"
        data-phase={phase}
        className="peek-slide absolute inset-0 z-30 flex"
      >
        {panelInner}
      </div>
    );
  }

  if (presentation === 'pinned') {
    return (
      <div
        data-side="right"
        data-phase={phase}
        style={{ width: `${pinnedWidth}px` }}
        className="peek-slide relative ml-2 flex h-full shrink-0"
      >
        <hr
          aria-orientation="vertical"
          tabIndex={0}
          onMouseDown={startPinnedResize}
          className="-left-[8px] absolute top-0 z-10 m-0 flex h-full w-[8px] cursor-col-resize items-center justify-center border-0 bg-transparent after:h-10 after:w-[2px] after:rounded-full after:bg-accent-alt after:opacity-0 after:transition-opacity after:content-[''] hover:after:opacity-80"
        />
        {panelInner}
      </div>
    );
  }

  return (
    <div
      data-side={lastDockRef.current}
      data-phase={phase}
      style={{
        width: `${dodge.widthPercent}%`,
        maxWidth: `${dodge.maxWidthPx}px`,
        minWidth: `${dodge.minWidthPx}px`,
      }}
      className={[
        'peek-slide absolute top-0 bottom-0 z-30 flex',
        lastDockRef.current === 'left' ? 'left-0' : 'right-0',
      ].join(' ')}
    >
      {panelInner}
    </div>
  );
}
