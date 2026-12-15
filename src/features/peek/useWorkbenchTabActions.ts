import { useMemo } from 'react';

import type { GitHunkAction } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { clipboardWriteText, normalizeIpcError, windowEmitRemoteSendToAi } from '@/core/ipc';
import { parseSftpVirtualRoot, resolveEffectivePathForRoot } from '@/core/sftpVirtualRoot';
import { useToastStore } from '@/core/toast';
import { useTreeStore } from '@/features/sidebar';
import { collectLeafPaneIds, useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import type { FeedTargetPane } from './SelectionFeedCapsule';
import type { PeekSelection } from './store';
import type { GlassTabState } from './tabHelpers';

export interface UseWorkbenchTabActionsOptions {
  projectRoot: string;
  activeSelection: PeekSelection | null;
  primaryTab: GlassTabState | null;
  onApplyDiffHunk: (tabId: string, patch: string, action: GitHunkAction) => Promise<void>;
  onDiscardFile: (tabId: string) => Promise<void>;
  onAfterInject?: (() => void) | undefined;
}

export function useWorkbenchTabActions({
  projectRoot,
  activeSelection,
  primaryTab,
  onApplyDiffHunk,
  onDiscardFile,
  onAfterInject,
}: UseWorkbenchTabActionsOptions) {
  const { t } = useI18n();
  const showToast = useToastStore((s) => s.showToast);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);
  const remoteHostName = useWorkspaceStore((s) => s.remoteHostName) ?? 'remote';
  const gitEntries = useTreeStore((s) => s.gitEntries);

  const feedPanesKey = useTerminalStore((s) => {
    const active = s.tabs.find((tab) => tab.id === s.activeTabId);
    if (!active) return '';
    return collectLeafPaneIds(active.root)
      .map((id, idx) => {
        const pane = s.panes[id];
        if (!pane || pane.mode !== 'terminal') return '';
        return `${id}\0${idx + 1}\0${pane.title}\0${id === active.focusedPaneId ? '1' : '0'}`;
      })
      .filter(Boolean)
      .join('\n');
  });
  const injectLineRefToTarget = useTerminalStore((s) => s.injectLineRefToTarget);
  const injectSnippetToTarget = useTerminalStore((s) => s.injectSnippetToTarget);
  const countActiveTabBroadcastTargets = useTerminalStore((s) => s.countActiveTabBroadcastTargets);

  const feedPanes = useMemo<FeedTargetPane[]>(() => {
    if (!feedPanesKey) return [];
    return feedPanesKey.split('\n').map((row) => {
      const [id = '', idxStr = '1', title = '', focusedStr = '0'] = row.split('\0');
      return {
        id,
        index: Number.parseInt(idxStr, 10) || 1,
        title,
        focused: focusedStr === '1',
      };
    });
  }, [feedPanesKey]);

  const handleApplyHunk = (
    tabId: string,
    tabRelPath: string,
    patch: string,
    action: GitHunkAction,
  ) => {
    const run = () => {
      void onApplyDiffHunk(tabId, patch, action).catch((err: unknown) =>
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
        void onDiscardFile(tabId).catch((err: unknown) =>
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
    onAfterInject?.();
    window.dispatchEvent(new Event('aiter:focus-terminal'));
  };

  const handleSendLineRef = async (target: 'active' | 'all' | string) => {
    if (!activeSelection || !primaryTab) return;
    const effectiveRoot = primaryTab.projectRoot || projectRoot;
    const absPath = resolveEffectivePathForRoot(effectiveRoot, primaryTab.relPath);
    const displayRel = parseSftpVirtualRoot(effectiveRoot) ? absPath : primaryTab.relPath;
    const count = await injectLineRefToTarget(
      target,
      displayRel,
      absPath,
      activeSelection.startLine,
      activeSelection.endLine,
    );
    finalizeInject(count, 'line', target);
  };

  const handleSendSnippet = async (target: 'active' | 'all' | string) => {
    if (!activeSelection || !primaryTab) return;
    const effectiveRoot = primaryTab.projectRoot || projectRoot;
    const displayRel = parseSftpVirtualRoot(effectiveRoot)
      ? resolveEffectivePathForRoot(effectiveRoot, primaryTab.relPath)
      : primaryTab.relPath;
    const count = await injectSnippetToTarget(
      target,
      displayRel,
      activeSelection.startLine,
      activeSelection.endLine,
      activeSelection.text,
    );
    finalizeInject(count, 'snippet', target);
  };

  const handleSendToLocalAi = async (tab: GlassTabState) => {
    const textToSend =
      activeSelection && tab.id === primaryTab?.id ? activeSelection.text : tab.draftContent;
    if (!textToSend.trim()) return;
    const sftpParsed = parseSftpVirtualRoot(tab.projectRoot || projectRoot);
    const hostLabel =
      tab.sftpHostLabel ||
      (sftpParsed ? sftpParsed.hostId.replace(/^ssh-config:/, '') : null) ||
      remoteHostName;
    const remoteDisplayPath = sftpParsed
      ? resolveEffectivePathForRoot(tab.projectRoot || projectRoot, tab.relPath)
      : tab.relPath;
    try {
      const sent = await windowEmitRemoteSendToAi(hostLabel, remoteDisplayPath, textToSend);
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

  return {
    gitEntries,
    feedPanes,
    handleApplyHunk,
    handleDiscard,
    handleSendLineRef,
    handleSendSnippet,
    handleSendToLocalAi,
  };
}
