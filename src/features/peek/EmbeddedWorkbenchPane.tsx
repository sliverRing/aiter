import { useEffect, useRef } from 'react';

import type { LayoutDirection } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import {
  PaneSplitButtons,
  type PaneSplitChecks,
  registerPaneFocusTarget,
  useTerminalStore,
} from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { GlassPeekTabBar } from './GlassPeekTabBar';
import { GlassTabContent } from './GlassTabContent';
import { setActiveWorkbenchSurface } from './useActiveWorkbenchTab';
import { useWorkbenchTabActions } from './useWorkbenchTabActions';
import { useWorkbenchPanesStore } from './workbenchPanesStore';

export interface EmbeddedWorkbenchPaneProps {
  paneId: string;
  paneIndex?: number | undefined;
  paneCount: number;
  isFocused: boolean;
  isVisible?: boolean | undefined;
  isZoomed: boolean;
  splitChecks?: PaneSplitChecks | undefined;
}

export function EmbeddedWorkbenchPane({
  paneId,
  paneIndex,
  paneCount,
  isFocused,
  isVisible = true,
  isZoomed,
  splitChecks,
}: EmbeddedWorkbenchPaneProps) {
  const { t } = useI18n();
  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot) ?? '';
  const isRemoteSftp = workspaceKind === 'remote-sftp';
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);

  const focusPane = useTerminalStore((s) => s.focusPane);
  const toggleZoomPane = useTerminalStore((s) => s.toggleZoomPane);
  const closePaneForce = useTerminalStore((s) => s.closePaneForce);

  const wbPane = useWorkbenchPanesStore((s) => s.panes[paneId]);
  const markPaneFocused = useWorkbenchPanesStore((s) => s.markPaneFocused);
  const openFileInPane = useWorkbenchPanesStore((s) => s.openFileInPane);
  const openDbTabInPane = useWorkbenchPanesStore((s) => s.openDbTabInPane);
  const selectTab = useWorkbenchPanesStore((s) => s.selectTab);
  const closeTab = useWorkbenchPanesStore((s) => s.closeTab);
  const reorderTab = useWorkbenchPanesStore((s) => s.reorderTab);
  const removePane = useWorkbenchPanesStore((s) => s.removePane);
  const floatBackToGlass = useWorkbenchPanesStore((s) => s.floatBackToGlass);
  const detachPaneToWindow = useWorkbenchPanesStore((s) => s.detachPaneToWindow);
  const updateTabDraft = useWorkbenchPanesStore((s) => s.updateTabDraft);
  const saveTabById = useWorkbenchPanesStore((s) => s.saveTabById);
  const setViewMode = useWorkbenchPanesStore((s) => s.setViewMode);
  const setDiffLayout = useWorkbenchPanesStore((s) => s.setDiffLayout);
  const setDiffScope = useWorkbenchPanesStore((s) => s.setDiffScope);
  const applyDiffHunk = useWorkbenchPanesStore((s) => s.applyDiffHunk);
  const loadFileChunk = useWorkbenchPanesStore((s) => s.loadFileChunk);
  const toggleTailFollow = useWorkbenchPanesStore((s) => s.toggleTailFollow);
  const refreshTailTab = useWorkbenchPanesStore((s) => s.refreshTailTab);
  const discardFile = useWorkbenchPanesStore((s) => s.discardFile);
  const reloadFromDisk = useWorkbenchPanesStore((s) => s.reloadFromDisk);
  const dismissDiskConflict = useWorkbenchPanesStore((s) => s.dismissDiskConflict);
  const toggleWordWrap = useWorkbenchPanesStore((s) => s.toggleWordWrap);
  const toggleMarkdownSplit = useWorkbenchPanesStore((s) => s.toggleMarkdownSplit);
  const setTabProdUnlocked = useWorkbenchPanesStore((s) => s.setTabProdUnlocked);
  const formatFile = useWorkbenchPanesStore((s) => s.formatFile);
  const updateDbTabMetaByTabId = useWorkbenchPanesStore((s) => s.updateDbTabMetaByTabId);
  const setActiveSelection = useWorkbenchPanesStore((s) => s.setActiveSelection);

  const activeTab = wbPane
    ? (wbPane.tabs.find((tab) => tab.id === wbPane.activeTabId) ?? wbPane.tabs[0] ?? null)
    : null;
  const effectivePaneRoot = activeTab?.projectRoot || wbPane?.projectRoot || projectRoot;
  const paneReady = wbPane !== undefined;

  const {
    gitEntries,
    feedPanes,
    handleApplyHunk,
    handleDiscard,
    handleSendLineRef,
    handleSendSnippet,
    handleSendToLocalAi,
  } = useWorkbenchTabActions({
    projectRoot: effectivePaneRoot,
    activeSelection: wbPane?.activeSelection ?? null,
    primaryTab: activeTab,
    onApplyDiffHunk: async (tabId, patch, action) => applyDiffHunk(paneId, tabId, patch, action),
    onDiscardFile: async (tabId) => discardFile(paneId, tabId),
  });

  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !isVisible || !paneReady) return;
    const focusEditor = () => {
      if (el.contains(el.ownerDocument.activeElement)) return;
      (el.querySelector<HTMLElement>('.cm-content') ?? el).focus({ preventScroll: true });
    };
    if (isFocused) {
      markPaneFocused(paneId);
      setActiveWorkbenchSurface('workbench');
      focusEditor();
    }
    return registerPaneFocusTarget(paneId, focusEditor);
  }, [isVisible, isFocused, paneReady, paneId, markPaneFocused]);

  if (!isVisible) return null;

  if (!wbPane) {
    return (
      <div className="panel-island flex h-full w-full items-center justify-center rounded-skin-md text-[12px] text-muted">
        {t('peek.loading')}
      </div>
    );
  }

  const handleClosePane = () => {
    const dirtyTab = wbPane.tabs.find((tab) => tab.isDirty);
    if (dirtyTab) {
      requestConfirm({
        title: t('peek.unsavedTitle'),
        body: t('peek.unsavedCloseBody', { path: dirtyTab.relPath }),
        confirmLabel: t('confirm.dontSaveAction'),
        onConfirm: () => {
          removePane(paneId);
          closePaneForce(paneId);
        },
      });
      return;
    }
    removePane(paneId);
    closePaneForce(paneId);
  };

  const handleFocusPane = () => {
    focusPane(paneId);
    markPaneFocused(paneId);
    setActiveWorkbenchSurface('workbench');
  };
  const handleSplit = (direction: LayoutDirection) => {
    const newPaneId = useTerminalStore
      .getState()
      .insertWorkbenchPane(paneId, direction === 'horizontal' ? 'right' : 'bottom');
    if (newPaneId) {
      useWorkbenchPanesStore.getState().mountPane(newPaneId, effectivePaneRoot, [], null);
    }
  };

  const activeTabIsSftp = isRemoteSftp || effectivePaneRoot.startsWith('sftp://');
  const canDetachPane =
    activeTab !== null &&
    !isRemoteSftp &&
    workspaceKind !== 'ssh-workbench' &&
    !wbPane.projectRoot.startsWith('sftp://') &&
    !wbPane.tabs.some((tab) => tab.projectRoot?.startsWith('sftp://'));

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      data-embedded-workbench-pane={paneId}
      data-focus-scope="editor"
      data-focused={isFocused ? 'true' : 'false'}
      onMouseDownCapture={handleFocusPane}
      onFocusCapture={handleFocusPane}
      className="panel-island flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-skin-md bg-drawer outline-none transition-colors"
    >
      <GlassPeekTabBar
        tabs={wbPane.tabs}
        activeTabId={wbPane.activeTabId}
        paneIndex={paneIndex}
        isFocused={isFocused}
        onSelectTab={(tabId) => selectTab(paneId, tabId)}
        onCloseTab={(tabId) => closeTab(paneId, tabId)}
        onReorderTab={(fromId, toId) => reorderTab(paneId, fromId, toId)}
        paneSplitButtons={
          splitChecks && <PaneSplitButtons checks={splitChecks} onSplit={handleSplit} />
        }
        onToggleZoom={paneCount > 1 ? () => toggleZoomPane(paneId) : undefined}
        isZoomed={isZoomed}
        onFloatBack={activeTab ? () => floatBackToGlass(paneId) : undefined}
        onDetach={canDetachPane ? () => void detachPaneToWindow(paneId) : undefined}
        onClose={handleClosePane}
        closeLabel={t('workbench.closePaneAria')}
      />
      {activeTab ? (
        <GlassTabContent
          key={activeTab.id}
          tab={activeTab}
          projectRoot={effectivePaneRoot}
          isRemoteSftp={activeTabIsSftp}
          gitEntries={gitEntries}
          markdownSplit={wbPane.markdownSplit}
          wordWrap={wbPane.wordWrap}
          formatting={wbPane.formatting}
          activeSelection={wbPane.activeSelection}
          feedPanes={feedPanes}
          onToggleMarkdownSplit={() => toggleMarkdownSplit(paneId)}
          onSendToLocalAi={activeTabIsSftp ? () => void handleSendToLocalAi(activeTab) : undefined}
          onSetViewMode={(mode) => void setViewMode(paneId, activeTab.id, mode)}
          onSetDiffLayout={(layout) => setDiffLayout(paneId, activeTab.id, layout)}
          onSetDiffScope={(scope) => void setDiffScope(paneId, activeTab.id, scope)}
          onSave={() => void saveTabById(paneId, activeTab.id)}
          onDiscard={() => handleDiscard(activeTab.id, activeTab.relPath)}
          onDraftChange={(next) => updateTabDraft(paneId, activeTab.id, next)}
          onToggleWordWrap={() => toggleWordWrap(paneId)}
          onFormatFile={() => void formatFile(paneId, activeTab.id)}
          onChunkNavigate={(dir) => void loadFileChunk(paneId, activeTab.id, dir)}
          onToggleTailFollow={() => void toggleTailFollow(paneId, activeTab.id)}
          onRefreshTail={() => void refreshTailTab(paneId, activeTab.id)}
          onApplyHunk={(patch, action) =>
            handleApplyHunk(activeTab.id, activeTab.relPath, patch, action)
          }
          onReloadFromDisk={() => void reloadFromDisk(paneId, activeTab.id)}
          onDismissConflict={() => dismissDiskConflict(paneId, activeTab.id)}
          onSelectionChange={(sel) => setActiveSelection(paneId, sel)}
          onSendLineRef={handleSendLineRef}
          onSendSnippet={handleSendSnippet}
          onOpenRelPath={(targetPath, opts) =>
            void openFileInPane(paneId, targetPath, {
              ...opts,
              projectRoot: effectivePaneRoot,
              sftpEnvTag: activeTab.sftpEnvTag,
              sftpHostLabel: activeTab.sftpHostLabel,
            })
          }
          onUpdateDbMeta={(patch) => updateDbTabMetaByTabId(activeTab.id, patch)}
          onToggleProdUnlock={() =>
            setTabProdUnlocked(paneId, activeTab.id, !activeTab.prodUnlocked)
          }
          onOpenDbTab={(req) => {
            openDbTabInPane(paneId, req);
          }}
        />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center px-3 text-center text-[12px] text-muted">
          {t('workbench.emptyFilePane')}
        </div>
      )}
    </div>
  );
}
