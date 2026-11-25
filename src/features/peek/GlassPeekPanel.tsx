import { type MouseEvent as ReactMouseEvent, useMemo, useRef } from 'react';

import type { GitHunkAction } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { normalizeIpcError } from '@/core/ipc';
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
  const projectRoot = useWorkspaceStore((s) => s.projectRoot) ?? '';
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);
  const gitEntries = useTreeStore((s) => s.gitEntries);

  const tabs = useTerminalStore((s) => s.tabs);
  const activeTabId = useTerminalStore((s) => s.activeTabId);
  const panes = useTerminalStore((s) => s.panes);
  const injectLineRefToTarget = useTerminalStore((s) => s.injectLineRefToTarget);
  const injectSnippetToTarget = useTerminalStore((s) => s.injectSnippetToTarget);
  const showToast = useToastStore((s) => s.showToast);

  const isOpen = usePeekStore((s) => s.isOpen);
  const presentation = usePeekStore((s) => s.presentation);
  const pinnedWidth = usePeekStore((s) => s.pinnedWidth);
  const tabsState = usePeekStore((s) => s.tabs);
  const activePeekTabId = usePeekStore((s) => s.activeTabId);
  const relPath = usePeekStore((s) => s.relPath);
  const viewMode = usePeekStore((s) => s.viewMode);
  const diffLayout = usePeekStore((s) => s.diffLayout);
  const diffScope = usePeekStore((s) => s.diffScope);
  const commitShortHash = usePeekStore((s) => s.commitShortHash);
  const targetLine = usePeekStore((s) => s.targetLine);
  const jumpNonce = usePeekStore((s) => s.jumpNonce);
  const loading = usePeekStore((s) => s.loading);
  const saving = usePeekStore((s) => s.saving);
  const error = usePeekStore((s) => s.error);
  const fileData = usePeekStore((s) => s.fileData);
  const diffData = usePeekStore((s) => s.diffData);
  const draftContent = usePeekStore((s) => s.draftContent);
  const isDirty = usePeekStore((s) => s.isDirty);
  const wordWrap = usePeekStore((s) => s.wordWrap);
  const formatting = usePeekStore((s) => s.formatting);
  const diskChangedWhileDirty = usePeekStore((s) => s.diskChangedWhileDirty);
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
  const toggleWordWrap = usePeekStore((s) => s.toggleWordWrap);
  const formatActiveFile = usePeekStore((s) => s.formatActiveFile);
  const setPinnedWidth = usePeekStore((s) => s.setPinnedWidth);
  const updateDraft = usePeekStore((s) => s.updateDraft);
  const saveFile = usePeekStore((s) => s.saveFile);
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

  const isBinary = viewMode === 'diff' ? Boolean(diffData?.isBinary) : Boolean(fileData?.isBinary);
  const canSave = !isBinary && !fileData?.truncated;
  const hasGitChange = Boolean(gitEntries[activeRelPath]);

  const handleApplyHunk = (patch: string, action: GitHunkAction) => {
    const run = () => {
      void applyDiffHunk(patch, action).catch((err: unknown) =>
        showToast(formatAppError(normalizeIpcError(err), t), 'error'),
      );
    };
    if (action === 'discard') {
      requestConfirm({
        title: t('peek.hunkDiscardConfirmTitle'),
        body: t('peek.hunkDiscardConfirmBody', { path: activeRelPath }),
        confirmLabel: t('confirm.discardAction'),
        onConfirm: run,
      });
      return;
    }
    run();
  };

  const handleDiscard = () => {
    const status = gitEntries[activeRelPath] ?? 'modified';
    const isUntracked = status === 'untracked' || status === 'added';
    requestConfirm({
      title: t('peek.discardConfirmTitle'),
      body: isUntracked
        ? t('peek.discardUntrackedBody', { path: activeRelPath })
        : t('peek.discardTrackedBody', { path: activeRelPath }),
      confirmLabel: t('confirm.discardAction'),
      onConfirm: () => {
        void discardCurrentFile().catch((err: unknown) =>
          showToast(formatAppError(normalizeIpcError(err), t), 'error'),
        );
      },
    });
  };

  const finalizeInject = (count: number, kind: 'line' | 'snippet') => {
    if (count === 0) {
      showToast(t('draft.noRunningPane'), 'error');
      return;
    }
    showToast(
      kind === 'line'
        ? t('peek.injectedLineToast', { count })
        : t('peek.injectedSnippetToast', { count }),
      'info',
    );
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
    finalizeInject(count, 'line');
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
    finalizeInject(count, 'snippet');
  };

  const startPinnedResize = (e: ReactMouseEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const initial = pinnedWidth;
    trackResize('col-resize', (moveEvt) => setPinnedWidth(initial - (moveEvt.clientX - startX)));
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
        onToggleExpand={toggleExpanded}
        onTogglePin={togglePinned}
        onDetach={() => void detachToWindow()}
        onClose={() => close()}
      />
      <GlassPeekHeader
        relPath={activeRelPath}
        isDirty={isDirty}
        canSave={canSave}
        saving={saving}
        hasGitChange={hasGitChange}
        viewMode={viewMode}
        diffLayout={diffLayout}
        diffScope={diffScope}
        commitShortHash={commitShortHash}
        onSetViewMode={(mode) => void setViewMode(mode)}
        onSetDiffLayout={setDiffLayout}
        onSetDiffScope={(scope) => void setDiffScope(scope)}
        onSave={() => void saveFile()}
        onDiscard={handleDiscard}
      />
      <GlassPeekBody
        projectRoot={projectRoot}
        relPath={activeRelPath}
        viewMode={viewMode}
        diffLayout={diffLayout}
        diffScope={diffScope}
        commitShortHash={commitShortHash}
        wordWrap={wordWrap}
        formatting={formatting}
        loading={loading}
        error={error}
        fileData={fileData}
        diffData={diffData}
        draftContent={draftContent}
        targetLine={targetLine}
        jumpNonce={jumpNonce}
        diskChangedWhileDirty={diskChangedWhileDirty}
        activeSelection={activeSelection}
        panes={feedPanes}
        onDraftChange={updateDraft}
        onSave={() => void saveFile()}
        onToggleWordWrap={toggleWordWrap}
        onFormatFile={() => void formatActiveFile()}
        onApplyHunk={handleApplyHunk}
        onSwitchDiffScope={(scope) => void setDiffScope(scope)}
        onReloadFromDisk={() => void reloadFromDisk()}
        onDismissConflict={dismissDiskConflict}
        onSelectionChange={setActiveSelection}
        onSendLineRef={handleSendLineRef}
        onSendSnippet={handleSendSnippet}
      />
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
