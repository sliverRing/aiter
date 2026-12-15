import { type MouseEvent as ReactMouseEvent, useEffect, useMemo, useRef, useState } from 'react';

import { useI18n } from '@/core/i18n';
import { useToastStore } from '@/core/toast';
import { isAbsoluteFsPath } from '@/core/utils';
import { usePresence, useResizeDrag } from '@/design-system/primitives';
import { DatabaseEmptyStage } from '@/features/database';
import { GlassReviewBar } from '@/features/omni-ui';
import {
  buildAdversarialReviewPrompt,
  collectLeafPaneIds,
  pickRivalAiPane,
  useTerminalStore,
} from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { clampFloatingRect, type DropZone, detectDropZone } from './floatingLayout';
import { GlassPeekTabBar } from './GlassPeekTabBar';
import { GlassTabContent } from './GlassTabContent';
import { openWorkspaceFile } from './openWorkspaceFile';
import { useReviewBarOwner } from './reviewBarOwner';
import { computeSmartDodgePlacement } from './smartDodge';
import { type FloatingRect, usePeekStore } from './store';
import { canDetachTabs, EXTERNAL_FILE_ROOT } from './tabHelpers';
import { setActiveWorkbenchSurface } from './useActiveWorkbenchTab';
import { useWorkbenchTabActions } from './useWorkbenchTabActions';
import { useWorkbenchPanesStore } from './workbenchPanesStore';

type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export interface GlassPeekPanelProps {
  standaloneCanvas?: boolean | undefined;
}

export function GlassPeekPanel({ standaloneCanvas = false }: GlassPeekPanelProps = {}) {
  const { t } = useI18n();
  const trackResize = useResizeDrag();
  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot) ?? '';
  const isRemoteSftp = workspaceKind === 'remote-sftp';

  const activeTabRoot = useTerminalStore(
    (s) => s.tabs.find((tab) => tab.id === s.activeTabId)?.root,
  );
  const activeFocusedPaneId = useTerminalStore(
    (s) => s.tabs.find((tab) => tab.id === s.activeTabId)?.focusedPaneId,
  );
  const showToast = useToastStore((s) => s.showToast);

  const isOpen = usePeekStore((s) => s.isOpen);
  const presentation = usePeekStore((s) => s.presentation);
  const dockSide = usePeekStore((s) => s.dockSide);
  const pinnedWidth = usePeekStore((s) => s.pinnedWidth);
  const pinnedHeight = usePeekStore((s) => s.pinnedHeight);
  const floatingRect = usePeekStore((s) => s.floatingRect);
  const tabsState = usePeekStore((s) => s.tabs);
  const activePeekTabId = usePeekStore((s) => s.activeTabId);
  const secondaryTabId = usePeekStore((s) => s.secondaryTabId);
  const markdownSplit = usePeekStore((s) => s.markdownSplit);
  const relPath = usePeekStore((s) => s.relPath);
  const wordWrap = usePeekStore((s) => s.wordWrap);
  const formatting = usePeekStore((s) => s.formatting);
  const activeSelection = usePeekStore((s) => s.activeSelection);

  const openPeekFile = usePeekStore((s) => s.openFile);
  const updateDbTabMeta = usePeekStore((s) => s.updateDbTabMeta);
  const setTabProdUnlocked = usePeekStore((s) => s.setTabProdUnlocked);
  const selectPeekTab = usePeekStore((s) => s.selectTab);
  const closePeekTab = usePeekStore((s) => s.closeTab);
  const reorderPeekTab = usePeekStore((s) => s.reorderTab);
  const setViewMode = usePeekStore((s) => s.setViewMode);
  const setDiffLayout = usePeekStore((s) => s.setDiffLayout);
  const setDiffScope = usePeekStore((s) => s.setDiffScope);
  const applyDiffHunk = usePeekStore((s) => s.applyDiffHunk);
  const setDockSide = usePeekStore((s) => s.setDockSide);
  const setFloatingMode = usePeekStore((s) => s.setFloatingMode);
  const toggleExpanded = usePeekStore((s) => s.toggleExpanded);
  const toggleSplitCompare = usePeekStore((s) => s.toggleSplitCompare);
  const setSecondaryTab = usePeekStore((s) => s.setSecondaryTab);
  const swapSplitTabs = usePeekStore((s) => s.swapSplitTabs);
  const toggleMarkdownSplit = usePeekStore((s) => s.toggleMarkdownSplit);
  const toggleWordWrap = usePeekStore((s) => s.toggleWordWrap);
  const formatActiveFile = usePeekStore((s) => s.formatActiveFile);
  const setPinnedWidth = usePeekStore((s) => s.setPinnedWidth);
  const setPinnedHeight = usePeekStore((s) => s.setPinnedHeight);
  const setFloatingRect = usePeekStore((s) => s.setFloatingRect);
  const takeAllTabsForSplit = usePeekStore((s) => s.takeAllTabsForSplit);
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

  const panelRef = useRef<HTMLDivElement | null>(null);
  const [activeDropZone, setActiveDropZone] = useState<DropZone | null>(null);
  const [draggingPanel, setDraggingPanel] = useState(false);
  const [containerSize, setContainerSize] = useState<{ width: number; height: number } | null>(
    null,
  );

  useEffect(() => {
    const mainEl = document.querySelector<HTMLElement>('[data-workspace-main="true"]');
    if (!mainEl) return;
    const sync = () => {
      const rect = mainEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setContainerSize({ width: rect.width, height: rect.height });
      }
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver(sync);
    obs.observe(mainEl);
    return () => obs.disconnect();
  }, []);

  const dodge = useMemo(
    () => computeSmartDodgePlacement(activeTabRoot, activeFocusedPaneId),
    [activeTabRoot, activeFocusedPaneId],
  );

  const primaryTab = tabsState.find((tab) => tab.id === activePeekTabId) ?? tabsState[0] ?? null;

  useEffect(() => {
    if (isOpen && activePeekTabId) {
      setActiveWorkbenchSurface('peek');
    }
  }, [isOpen, activePeekTabId]);

  const handleSendToRivalReview = async (tab: (typeof tabsState)[number]) => {
    const term = useTerminalStore.getState();
    const candidateIds = activeTabRoot
      ? collectLeafPaneIds(activeTabRoot)
      : Object.keys(term.panes);
    const rival = pickRivalAiPane(term.panes, candidateIds, activeFocusedPaneId ?? null, true);
    if (!rival) {
      showToast(t('review.noRunningPaneToast'), 'info');
      return;
    }
    const prompt = buildAdversarialReviewPrompt(
      [tab.relPath],
      tab.diffData?.unifiedPatch ?? activeSelection?.text ?? null,
    );
    const { sent } = await term.injectDraftToTarget(rival.id, prompt);
    if (sent > 0) {
      term.focusPane(rival.id);
      showToast(t('review.sentToPaneToast', { name: rival.title }), 'info');
    }
  };
  const {
    gitEntries,
    feedPanes,
    handleApplyHunk,
    handleDiscard,
    handleSendLineRef,
    handleSendSnippet,
    handleSendToLocalAi,
  } = useWorkbenchTabActions({
    projectRoot,
    activeSelection,
    primaryTab,
    onApplyDiffHunk: async (tabId, patch, action) => applyDiffHunk(patch, action, tabId),
    onDiscardFile: async (tabId) => discardCurrentFile(tabId),
    onAfterInject: () => {
      if (presentation === 'overlay') close();
    },
  });

  const canRenderOverlay =
    Boolean(projectRoot) ||
    workspaceKind === 'scratch-home' ||
    workspaceKind === 'database-workbench' ||
    workspaceKind === 'ssh-workbench';
  const visible = isOpen && Boolean(relPath) && canRenderOverlay;
  const { mounted, phase } = usePresence(visible, 170);
  const lastDockRef = useRef<'left' | 'right'>(dodge.dockSide);
  const lastPathRef = useRef<string | null>(relPath);
  if (visible && relPath) {
    lastDockRef.current = dodge.dockSide;
    lastPathRef.current = relPath;
  }
  const activeRelPath = relPath ?? lastPathRef.current;

  const reviewOwner = useReviewBarOwner(standaloneCanvas);
  const handleSelectReviewFile = (
    file: string,
    diffMode: boolean,
    worktreeRoot?: string | null,
    baseRef?: string | null,
  ) => {
    const root = worktreeRoot || projectRoot;
    if (!root) {
      if (!isAbsoluteFsPath(file)) return;
      void openWorkspaceFile(file, {
        projectRoot: EXTERNAL_FILE_ROOT,
        mode: 'code',
        line: null,
      });
      return;
    }
    void openWorkspaceFile(file, {
      projectRoot: root,
      mode: diffMode ? 'diff' : 'code',
      baseRef,
      diffScope: 'head',
      line: null,
    });
  };

  if (standaloneCanvas) {
    if (tabsState.length === 0 || !primaryTab) {
      return (
        <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <DatabaseEmptyStage />
          {reviewOwner === 'peek' ? (
            <GlassReviewBar activeRelPath={null} onSelectFile={handleSelectReviewFile} />
          ) : null}
        </div>
      );
    }
  } else if (!mounted || !activeRelPath || !canRenderOverlay) {
    return canRenderOverlay && reviewOwner === 'peek-fallback' ? (
      <GlassReviewBar activeRelPath={null} onSelectFile={handleSelectReviewFile} />
    ) : null;
  }

  const secondaryTab =
    (standaloneCanvas || presentation === 'expanded') &&
    secondaryTabId &&
    secondaryTabId !== primaryTab?.id
      ? (tabsState.find((tab) => tab.id === secondaryTabId) ?? null)
      : null;
  const splitOptions = tabsState
    .filter((tab) => tab.id !== primaryTab?.id)
    .map((tab) => ({ id: tab.id, title: tab.title, relPath: tab.relPath }));

  const measurePanelRelativeRect = (): {
    mainEl: HTMLElement;
    mainRect: DOMRect;
    rel: FloatingRect;
  } | null => {
    const el = panelRef.current;
    const mainEl = el?.closest('[data-workspace-main="true"]') as HTMLElement | null;
    if (!el || !mainEl) return null;
    const r = el.getBoundingClientRect();
    const mr = mainEl.getBoundingClientRect();
    return {
      mainEl,
      mainRect: mr,
      rel: { x: r.left - mr.left, y: r.top - mr.top, width: r.width, height: r.height },
    };
  };

  const startPinnedResize = (e: ReactMouseEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    if (dockSide === 'bottom') {
      const startY = e.clientY;
      const initial = pinnedHeight;
      trackResize('row-resize', (moveEvt) => setPinnedHeight(initial - (moveEvt.clientY - startY)));
      return;
    }
    const startX = e.clientX;
    const initial = pinnedWidth;
    trackResize('col-resize', (moveEvt) => {
      const delta = moveEvt.clientX - startX;
      setPinnedWidth(dockSide === 'left' ? initial + delta : initial - delta);
    });
  };

  const startFloatingResize = (edge: ResizeEdge, e: ReactMouseEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const measured = measurePanelRelativeRect();
    if (!measured) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const initial = measured.rel;
    const bounds = { width: measured.mainRect.width, height: measured.mainRect.height };
    const cursor =
      edge === 'nw' || edge === 'se'
        ? 'nwse-resize'
        : edge === 'ne' || edge === 'sw'
          ? 'nesw-resize'
          : edge === 'n' || edge === 's'
            ? 'row-resize'
            : 'col-resize';
    trackResize(cursor, (moveEvt) => {
      const dx = moveEvt.clientX - startX;
      const dy = moveEvt.clientY - startY;
      let { x, y, width, height } = initial;
      if (edge.includes('e')) width = initial.width + dx;
      if (edge.includes('s')) height = initial.height + dy;
      if (edge.includes('w')) {
        const next = clampFloatingRect({ x, y, width: initial.width - dx, height }, bounds);
        x = initial.x + (initial.width - next.width);
        width = next.width;
      }
      if (edge.includes('n')) {
        const next = clampFloatingRect({ x, y, width, height: initial.height - dy }, bounds);
        y = initial.y + (initial.height - next.height);
        height = next.height;
      }
      setFloatingRect(clampFloatingRect({ x, y, width, height }, bounds));
    });
  };

  const startPanelDrag = (e: ReactMouseEvent<HTMLElement>) => {
    if (e.button !== 0 || presentation === 'expanded') return;
    const measured = measurePanelRelativeRect();
    if (!measured) return;
    e.preventDefault();
    const { mainEl, mainRect, rel: initialRel } = measured;
    const startX = e.clientX;
    const startY = e.clientY;
    const wasPinned = presentation === 'pinned';
    let activated = false;
    let latestZone: DropZone | null = null;
    const prevSelect = document.body.style.userSelect;
    document.body.style.userSelect = 'none';

    const onMove = (moveEvt: MouseEvent) => {
      const dx = moveEvt.clientX - startX;
      const dy = moveEvt.clientY - startY;
      if (!activated) {
        if (Math.hypot(dx, dy) <= 5) return;
        activated = true;
        setDraggingPanel(true);
        if (wasPinned) setFloatingMode();
      }
      const nextRect = clampFloatingRect(
        {
          x: initialRel.x + dx,
          y: initialRel.y + dy,
          width: initialRel.width,
          height: initialRel.height,
        },
        { width: mainRect.width, height: mainRect.height },
      );
      setFloatingRect(nextRect);

      const paneSlots = Array.from(mainEl.querySelectorAll<HTMLElement>('[data-pane-slot]'))
        .map((el) => {
          const paneId = el.dataset.paneSlot;
          if (!paneId || el.offsetWidth <= 0 || el.offsetHeight <= 0) return null;
          return { paneId, rect: el.getBoundingClientRect() };
        })
        .filter((item): item is { paneId: string; rect: DOMRect } => item !== null);
      latestZone = detectDropZone(
        { x: moveEvt.clientX, y: moveEvt.clientY },
        mainEl.getBoundingClientRect(),
        paneSlots,
      );
      setActiveDropZone(latestZone);
    };

    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', cleanup);
      document.body.style.userSelect = prevSelect;
      setDraggingPanel(false);
      setActiveDropZone(null);
    };

    const onUp = () => {
      const zone = latestZone;
      const didDrag = activated;
      cleanup();
      if (!didDrag || !zone) return;
      if (zone.kind === 'dock') {
        setDockSide(zone.side);
        return;
      }
      const insertedId = useTerminalStore
        .getState()
        .insertWorkbenchPane(zone.targetPaneId, zone.side, primaryTab?.title);
      if (!insertedId) {
        showToast(t('peek.snapNoSpaceToast'), 'info');
        return;
      }
      const taken = takeAllTabsForSplit();
      if (taken) {
        useWorkbenchPanesStore
          .getState()
          .mountPane(insertedId, taken.projectRoot, taken.tabs, taken.activeTabId);
        showToast(t('peek.snapSuccessToast'), 'info');
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', cleanup);
  };

  const renderPaneColumn = (tab: (typeof tabsState)[number], isSecondary: boolean) => {
    const tabIsSftp = isRemoteSftp || Boolean(tab.projectRoot?.startsWith('sftp://'));
    return (
      <GlassTabContent
        key={tab.id}
        tab={tab}
        isSecondary={isSecondary}
        projectRoot={tab.projectRoot || projectRoot}
        isRemoteSftp={tabIsSftp}
        gitEntries={gitEntries}
        markdownSplit={markdownSplit}
        wordWrap={wordWrap}
        formatting={formatting}
        activeSelection={activeSelection}
        feedPanes={feedPanes}
        splitOptions={isSecondary ? splitOptions : undefined}
        onToggleMarkdownSplit={!isSecondary ? toggleMarkdownSplit : undefined}
        onSendToLocalAi={tabIsSftp ? () => void handleSendToLocalAi(tab) : undefined}
        onSendToRivalReview={
          !isSecondary && !tabIsSftp ? () => handleSendToRivalReview(tab) : undefined
        }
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
        onSendLineRef={handleSendLineRef}
        onSendSnippet={handleSendSnippet}
        onOpenRelPath={(targetPath, opts) =>
          void openPeekFile(targetPath, {
            ...(tab.projectRoot !== undefined ? { projectRoot: tab.projectRoot } : {}),
            ...(tab.sftpEnvTag !== undefined ? { sftpEnvTag: tab.sftpEnvTag } : {}),
            ...(tab.sftpHostLabel !== undefined ? { sftpHostLabel: tab.sftpHostLabel } : {}),
            ...opts,
          })
        }
        onUpdateDbMeta={(patch) => updateDbTabMeta(tab.id, patch)}
        onToggleProdUnlock={() => setTabProdUnlocked(tab.id, !tab.prodUnlocked)}
      />
    );
  };

  const panelInner = (
    <div
      data-focus-scope="editor"
      data-presentation={standaloneCanvas ? 'standalone' : presentation}
      onMouseDownCapture={() => setActiveWorkbenchSurface('peek')}
      className="glass-peek-panel flex h-full w-full flex-col overflow-hidden rounded-skin-md"
    >
      <GlassPeekTabBar
        tabs={tabsState}
        activeTabId={activePeekTabId}
        presentation={standaloneCanvas ? 'expanded' : presentation}
        dockSide={dockSide}
        onSelectTab={selectPeekTab}
        onCloseTab={(tabId) => closePeekTab(tabId)}
        onReorderTab={reorderPeekTab}
        canSplitCompare={tabsState.length >= 2}
        splitCompareActive={Boolean(secondaryTab)}
        onToggleSplitCompare={toggleSplitCompare}
        onToggleExpand={standaloneCanvas ? undefined : toggleExpanded}
        onSetDockSide={standaloneCanvas ? undefined : setDockSide}
        onSetFloating={standaloneCanvas ? undefined : setFloatingMode}
        onStartPanelDrag={
          standaloneCanvas || presentation === 'expanded' ? undefined : startPanelDrag
        }
        onResetFloating={standaloneCanvas ? undefined : () => setFloatingRect(null)}
        onDetach={
          standaloneCanvas ||
          isRemoteSftp ||
          workspaceKind === 'ssh-workbench' ||
          !canDetachTabs(projectRoot, tabsState)
            ? undefined
            : () => void detachToWindow()
        }
        onClose={standaloneCanvas ? undefined : () => close()}
      />
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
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
        {reviewOwner === 'peek' ? (
          <GlassReviewBar
            activeDocument={primaryTab}
            activeRelPath={primaryTab?.relPath ?? null}
            onSelectFile={handleSelectReviewFile}
          />
        ) : null}
      </div>
    </div>
  );

  const dropPreviewOverlay = activeDropZone ? (
    <div
      style={{
        left: `${activeDropZone.previewRect.x}px`,
        top: `${activeDropZone.previewRect.y}px`,
        width: `${activeDropZone.previewRect.width}px`,
        height: `${activeDropZone.previewRect.height}px`,
      }}
      className="pointer-events-none absolute z-40 flex items-center justify-center rounded-skin-md border-2 border-accent-alt bg-accent/15 transition-all duration-100"
    >
      <span className="glass-pill rounded-skin-sm border border-accent-alt/60 bg-drawer/90 px-3 py-1 text-[11px] font-medium text-primary shadow-[var(--shadow-floating)]">
        {activeDropZone.kind === 'dock'
          ? activeDropZone.side === 'left'
            ? t('peek.dropDockLeft')
            : activeDropZone.side === 'right'
              ? t('peek.dropDockRight')
              : t('peek.dropDockBottom')
          : t('peek.dropSplitView')}
      </span>
    </div>
  ) : null;

  if (standaloneCanvas) {
    return <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">{panelInner}</div>;
  }

  if (presentation === 'expanded') {
    return (
      <div
        ref={panelRef}
        data-side="expanded"
        data-phase={phase}
        className="peek-slide absolute inset-0 z-30 flex"
      >
        {panelInner}
      </div>
    );
  }

  if (presentation === 'pinned') {
    const isBottom = dockSide === 'bottom';
    const isLeft = dockSide === 'left';
    return (
      <>
        {dropPreviewOverlay}
        <div
          ref={panelRef}
          data-side={dockSide}
          data-phase={phase}
          style={isBottom ? { height: `${pinnedHeight}px` } : { width: `${pinnedWidth}px` }}
          className={[
            'peek-slide relative flex shrink-0',
            isBottom ? 'mt-2 w-full' : isLeft ? 'mr-2 h-full' : 'ml-2 h-full',
          ].join(' ')}
        >
          <hr
            aria-orientation={isBottom ? 'horizontal' : 'vertical'}
            tabIndex={0}
            onMouseDown={startPinnedResize}
            className={[
              'absolute z-20 m-0 flex items-center justify-center border-0 bg-transparent after:rounded-full after:bg-accent-alt after:opacity-0 after:transition-opacity after:content-[""] hover:after:opacity-80',
              isBottom
                ? 'top-0 left-0 h-[6px] w-full cursor-row-resize after:h-[2px] after:w-10'
                : isLeft
                  ? 'top-0 right-0 h-full w-[6px] cursor-col-resize after:h-10 after:w-[2px]'
                  : 'top-0 left-0 h-full w-[6px] cursor-col-resize after:h-10 after:w-[2px]',
            ].join(' ')}
          />
          {panelInner}
        </div>
      </>
    );
  }

  const clampedRect =
    floatingRect && containerSize ? clampFloatingRect(floatingRect, containerSize) : floatingRect;

  return (
    <>
      {dropPreviewOverlay}
      <div
        ref={panelRef}
        data-side={lastDockRef.current}
        data-phase={phase}
        style={
          clampedRect
            ? {
                left: `${clampedRect.x}px`,
                top: `${clampedRect.y}px`,
                width: `${clampedRect.width}px`,
                height: `${clampedRect.height}px`,
              }
            : {
                width: `${dodge.widthPercent}%`,
                maxWidth: `${dodge.maxWidthPx}px`,
                minWidth: `${dodge.minWidthPx}px`,
              }
        }
        className={[
          draggingPanel ? 'transition-none' : 'peek-slide',
          'absolute z-30 flex',
          clampedRect
            ? ''
            : `top-0 bottom-0 ${lastDockRef.current === 'left' ? 'left-0' : 'right-0'}`,
        ].join(' ')}
      >
        {panelInner}
        <div
          role="presentation"
          onMouseDown={(e) => startFloatingResize('n', e)}
          className="top-0 absolute right-2 left-2 z-20 h-[6px] cursor-row-resize"
        />
        <div
          role="presentation"
          onMouseDown={(e) => startFloatingResize('s', e)}
          className="bottom-0 absolute right-2 left-2 z-20 h-[6px] cursor-row-resize"
        />
        <div
          role="presentation"
          onMouseDown={(e) => startFloatingResize('w', e)}
          className="left-0 absolute top-2 bottom-2 z-20 w-[6px] cursor-col-resize"
        />
        <div
          role="presentation"
          onMouseDown={(e) => startFloatingResize('e', e)}
          className="right-0 absolute top-2 bottom-2 z-20 w-[6px] cursor-col-resize"
        />
        <div
          role="presentation"
          onMouseDown={(e) => startFloatingResize('nw', e)}
          className="top-0 left-0 absolute z-20 h-3 w-3 cursor-nwse-resize"
        />
        <div
          role="presentation"
          onMouseDown={(e) => startFloatingResize('ne', e)}
          className="top-0 right-0 absolute z-20 h-3 w-3 cursor-nesw-resize"
        />
        <div
          role="presentation"
          onMouseDown={(e) => startFloatingResize('sw', e)}
          className="bottom-0 left-0 absolute z-20 h-3 w-3 cursor-nesw-resize"
        />
        <div
          role="presentation"
          onMouseDown={(e) => startFloatingResize('se', e)}
          className="right-0 bottom-0 absolute z-20 h-3 w-3 cursor-nwse-resize"
        />
      </div>
    </>
  );
}
