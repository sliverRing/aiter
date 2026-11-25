import { useMemo } from 'react';

import type { GitHunkAction } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { clipboardWriteText, normalizeIpcError, windowEmitRemoteSendToAi } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { useTreeStore } from '@/features/sidebar';
import { collectLeafPaneIds, useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { GlassPeekTabBar } from './GlassPeekTabBar';
import { GlassTabContent } from './GlassTabContent';
import type { FeedTargetPane } from './SelectionFeedCapsule';
import { useWorkbenchPanesStore } from './workbenchPanesStore';

export interface EmbeddedWorkbenchPaneProps {
  paneId: string;
  paneCount: number;
  isFocused: boolean;
  isZoomed: boolean;
}

export function EmbeddedWorkbenchPane({
  paneId,
  paneCount,
  isFocused,
  isZoomed,
}: EmbeddedWorkbenchPaneProps) {
  const { t } = useI18n();
  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot) ?? '';
  const remoteHostName = useWorkspaceStore((s) => s.remoteHostName) ?? 'remote';
  const isRemoteSftp = workspaceKind === 'remote-sftp';
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);
  const gitEntries = useTreeStore((s) => s.gitEntries);
  const showToast = useToastStore((s) => s.showToast);

  const tabs = useTerminalStore((s) => s.tabs);
  const activeTabId = useTerminalStore((s) => s.activeTabId);
  const panes = useTerminalStore((s) => s.panes);
  const focusPane = useTerminalStore((s) => s.focusPane);
  const toggleZoomPane = useTerminalStore((s) => s.toggleZoomPane);
  const closePaneForce = useTerminalStore((s) => s.closePaneForce);
  const injectLineRefToTarget = useTerminalStore((s) => s.injectLineRefToTarget);
  const injectSnippetToTarget = useTerminalStore((s) => s.injectSnippetToTarget);
  const countActiveTabBroadcastTargets = useTerminalStore((s) => s.countActiveTabBroadcastTargets);

  const wbPane = useWorkbenchPanesStore((s) => s.panes[paneId]);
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
  const formatFile = useWorkbenchPanesStore((s) => s.formatFile);
  const setActiveSelection = useWorkbenchPanesStore((s) => s.setActiveSelection);

  const activeViewTab = tabs.find((tab) => tab.id === activeTabId);
  const feedPanes = useMemo<FeedTargetPane[]>(() => {
    if (!activeViewTab) return [];
    return collectLeafPaneIds(activeViewTab.root)
      .map((id, idx) => {
        const p = panes[id];
        if (!p || p.mode !== 'terminal') return null;
        return {
          id,
          index: idx + 1,
          title: p.title,
          focused: id === activeViewTab.focusedPaneId,
        };
      })
      .filter((item): item is FeedTargetPane => item !== null);
  }, [activeViewTab, panes]);

  if (!wbPane) {
    return (
      <div className="panel-island flex h-full w-full items-center justify-center rounded-skin-md text-[12px] text-muted">
        {t('peek.loading')}
      </div>
    );
  }

  const activeTab =
    wbPane.tabs.find((tab) => tab.id === wbPane.activeTabId) ?? wbPane.tabs[0] ?? null;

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

  const handleApplyHunk = (
    tabId: string,
    tabRelPath: string,
    patch: string,
    action: GitHunkAction,
  ) => {
    const run = () => {
      void applyDiffHunk(paneId, tabId, patch, action).catch((err: unknown) =>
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
        void discardFile(paneId, tabId).catch((err: unknown) =>
          showToast(formatAppError(normalizeIpcError(err), t), 'error'),
        );
      },
    });
  };

  const finalizeInject = (count: number, kind: 'line' | 'snippet', target: string) => {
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
  };

  const handleSendLineRef = (target: 'active' | 'all' | string) => {
    const sel = wbPane.activeSelection;
    if (!sel || !activeTab) return;
    const absPath = `${projectRoot}/${activeTab.relPath}`;
    const count = injectLineRefToTarget(
      target,
      activeTab.relPath,
      absPath,
      sel.startLine,
      sel.endLine,
    );
    finalizeInject(count, 'line', target);
  };

  const handleSendSnippet = (target: 'active' | 'all' | string) => {
    const sel = wbPane.activeSelection;
    if (!sel || !activeTab) return;
    const count = injectSnippetToTarget(
      target,
      activeTab.relPath,
      sel.startLine,
      sel.endLine,
      sel.text,
    );
    finalizeInject(count, 'snippet', target);
  };

  const handleSendToLocalAi = async (tab: (typeof wbPane.tabs)[number]) => {
    const textToSend =
      wbPane.activeSelection && tab.id === activeTab?.id
        ? wbPane.activeSelection.text
        : tab.draftContent;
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

  return (
    <div
      data-embedded-workbench-pane={paneId}
      data-focus-scope="editor"
      data-focused={isFocused ? 'true' : 'false'}
      onMouseDown={() => focusPane(paneId)}
      className={[
        'panel-island flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-skin-md transition-colors',
        isFocused ? 'ring-1 ring-inset ring-accent/45' : '',
      ].join(' ')}
    >
      <GlassPeekTabBar
        tabs={wbPane.tabs}
        activeTabId={wbPane.activeTabId}
        onSelectTab={(tabId) => selectTab(paneId, tabId)}
        onCloseTab={(tabId) => closeTab(paneId, tabId)}
        onReorderTab={(fromId, toId) => reorderTab(paneId, fromId, toId)}
        onToggleZoom={paneCount > 1 ? () => toggleZoomPane(paneId) : undefined}
        isZoomed={isZoomed}
        onFloatBack={() => floatBackToGlass(paneId)}
        onDetach={() => void detachPaneToWindow(paneId)}
        onClose={handleClosePane}
        closeLabel={t('workbench.closePaneAria')}
      />
      {activeTab ? (
        <GlassTabContent
          tab={activeTab}
          projectRoot={wbPane.projectRoot || projectRoot}
          isRemoteSftp={isRemoteSftp}
          gitEntries={gitEntries}
          markdownSplit={wbPane.markdownSplit}
          wordWrap={wbPane.wordWrap}
          formatting={wbPane.formatting}
          activeSelection={wbPane.activeSelection}
          feedPanes={feedPanes}
          onToggleMarkdownSplit={() => toggleMarkdownSplit(paneId)}
          onSendToLocalAi={isRemoteSftp ? () => void handleSendToLocalAi(activeTab) : undefined}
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
        />
      ) : null}
    </div>
  );
}
