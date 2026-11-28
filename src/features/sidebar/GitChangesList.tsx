import { type DragEvent, useState } from 'react';

import type { GitDiffScope, GitFileStatus } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { gitStageFiles, gitUnstageFiles, normalizeIpcError } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { FileTypeIcon, SkinIcon } from '@/design-system/icons';
import {
  buildAdversarialReviewPrompt,
  collectLeafPaneIds,
  pickRivalAiPane,
  useTerminalStore,
} from '@/features/terminal';
import { useSkinStore } from '@/skins';
import { GitCommitSyncBar } from './GitCommitSyncBar';
import { GitExtraSections } from './GitExtraSections';
import {
  GIT_STATUS_BADGE,
  GIT_STATUS_LABEL_KEY,
  type SortedGitChangeItem,
  buildSortedGitChanges,
  gitStatusToneClass,
} from './gitTreeHelpers';

export interface GitChangesListProps {
  projectRoot: string;
  entries: Record<string, GitFileStatus>;
  stagedEntries?: Record<string, GitFileStatus> | undefined;
  unstagedEntries?: Record<string, GitFileStatus> | undefined;
  ahead?: number | undefined;
  behind?: number | undefined;
  upstream?: string | null | undefined;
  pulseMap: Record<string, number>;
  filterQuery: string;
  selectedPath: string | null;
  onSelectChange: (relPath: string, scope?: GitDiffScope) => void;
  onOpenCode: (relPath: string) => void;
  onSendToTerminal: (relPath: string) => void;
  onDiscard: (relPath: string, status: GitFileStatus) => void;
  onMutated?: (() => void) | undefined;
}

export function GitChangesList({
  projectRoot,
  entries,
  stagedEntries,
  unstagedEntries,
  ahead = 0,
  behind = 0,
  upstream = null,
  pulseMap,
  filterQuery,
  selectedPath,
  onSelectChange,
  onOpenCode,
  onSendToTerminal,
  onDiscard,
  onMutated,
}: GitChangesListProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);

  const [stagedOpen, setStagedOpen] = useState(true);
  const [unstagedOpen, setUnstagedOpen] = useState(true);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const now = Date.now();
  const resolvedStaged = stagedEntries ?? {};
  const resolvedUnstaged =
    unstagedEntries ??
    (Object.keys(resolvedStaged).length === 0 && Object.keys(entries).length > 0 ? entries : {});
  const stagedItems = buildSortedGitChanges(resolvedStaged, pulseMap, now, filterQuery);
  const unstagedItems = buildSortedGitChanges(resolvedUnstaged, pulseMap, now, filterQuery);
  const totalCount = Object.keys(entries).length;

  const notifyMutated = () => {
    setRefreshNonce((n) => n + 1);
    onMutated?.();
  };

  const handleSendAllForReview = () => {
    const changed = Object.keys(entries);
    if (changed.length === 0) return;
    const term = useTerminalStore.getState();
    const activeTab = term.tabs.find((tab) => tab.id === term.activeTabId);
    const candidateIds = activeTab ? collectLeafPaneIds(activeTab.root) : Object.keys(term.panes);
    const target = pickRivalAiPane(
      term.panes,
      candidateIds,
      activeTab?.focusedPaneId ?? null,
      true,
    );
    if (!target) {
      showToast(t('review.noRunningPaneToast'), 'info');
      return;
    }
    const prompt = buildAdversarialReviewPrompt(changed);
    const sent = term.injectDraftToTarget(target.id, prompt);
    if (sent > 0) {
      term.focusPane(target.id);
      showToast(t('review.sentToPaneToast', { name: target.title }), 'info');
    }
  };

  const handleStage = async (paths: string[]) => {
    try {
      await gitStageFiles(projectRoot, paths);
      if (paths.length === 0) {
        showToast(t('git.stagedToast', { count: unstagedItems.length || totalCount }), 'info');
      }
      notifyMutated();
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const handleUnstage = async (paths: string[]) => {
    try {
      await gitUnstageFiles(projectRoot, paths);
      if (paths.length === 0) {
        showToast(t('git.unstagedToast', { count: stagedItems.length }), 'info');
      }
      notifyMutated();
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const handleDragStart = (e: DragEvent<HTMLDivElement>, relPath: string) => {
    const absPath = `${projectRoot}/${relPath}`;
    e.dataTransfer.setData('application/x-aiter-path', JSON.stringify({ relPath, absPath }));
    e.dataTransfer.effectAllowed = 'copy';
  };

  const renderRow = (item: SortedGitChangeItem, group: 'staged' | 'worktree') => {
    const selected = selectedPath === item.relPath;
    return (
      <div
        key={`${group}-${item.relPath}`}
        draggable
        data-selected={selected ? 'true' : 'false'}
        onDragStart={(e) => handleDragStart(e, item.relPath)}
        className={[
          'skin-tree-row group relative flex h-[28px] items-center gap-1.5 rounded-skin-sm pr-1.5 pl-2 text-[12px] select-none',
          selected ? 'bg-active text-primary' : 'text-secondary hover:bg-hover hover:text-primary',
        ].join(' ')}
      >
        <button
          type="button"
          onClick={() => onSelectChange(item.relPath, group)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
          data-tooltip={item.relPath}
        >
          <FileTypeIcon fileName={item.fileName} size={14} />
          <span className="truncate font-medium text-primary">{item.fileName}</span>
          {item.dirPath ? (
            <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-muted">
              {item.dirPath}
            </span>
          ) : null}
        </button>

        <div className="skin-floating-actions pointer-events-none absolute top-1/2 right-6 z-10 flex -translate-y-1/2 items-center gap-0.5 rounded-skin-sm px-1 py-0.5 opacity-0 transition-opacity duration-120 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
          {group === 'staged' ? (
            <button
              type="button"
              aria-label={t('git.unstageFileAria')}
              data-tooltip={t('git.unstageFileAria')}
              onClick={() => void handleUnstage([item.relPath])}
              className="cursor-pointer rounded-[4px] px-1 font-mono text-[11px] font-bold text-muted hover:bg-hover hover:text-primary"
            >
              -
            </button>
          ) : (
            <button
              type="button"
              aria-label={t('git.stageFileAria')}
              data-tooltip={t('git.stageFileAria')}
              onClick={() => void handleStage([item.relPath])}
              className="cursor-pointer rounded-[4px] p-0.5 text-muted hover:bg-hover hover:text-status-added"
            >
              <SkinIcon name="plus" size={14} packId={packId} />
            </button>
          )}
          <button
            type="button"
            aria-label={t('sidebar.menu.sendToTerminal')}
            data-tooltip={t('sidebar.menu.sendToTerminal')}
            onClick={() => onSendToTerminal(item.relPath)}
            className="cursor-pointer rounded-[4px] p-0.5 text-muted hover:bg-hover hover:text-primary"
          >
            <SkinIcon name="send-to-terminal" size={14} packId={packId} />
          </button>
          <button
            type="button"
            aria-label={t('peek.viewCodeAria')}
            data-tooltip={t('peek.viewCodeAria')}
            onClick={() => onOpenCode(item.relPath)}
            className="cursor-pointer rounded-[4px] p-0.5 text-muted hover:bg-hover hover:text-primary"
          >
            <SkinIcon name="view-code" size={14} packId={packId} />
          </button>
          {group === 'worktree' ? (
            <button
              type="button"
              aria-label={t('peek.discardAria')}
              data-tooltip={t('peek.discardAria')}
              onClick={() => onDiscard(item.relPath, item.status)}
              className="cursor-pointer rounded-[4px] p-0.5 text-muted hover:bg-hover hover:text-status-deleted"
            >
              <SkinIcon name="discard" size={14} packId={packId} />
            </button>
          ) : null}
        </div>

        {item.pulsing ? <span className="fs-pulse-dot h-1.5 w-1.5 shrink-0 rounded-full" /> : null}

        <span
          data-tooltip={t(GIT_STATUS_LABEL_KEY[item.status])}
          className={[
            'w-[14px] shrink-0 text-right font-mono text-[10px] font-semibold',
            gitStatusToneClass(item.status),
          ].join(' ')}
        >
          {GIT_STATUS_BADGE[item.status]}
        </span>
      </div>
    );
  };

  return (
    <div className="space-y-1.5 py-0.5">
      <GitCommitSyncBar
        projectRoot={projectRoot}
        stagedCount={Object.keys(resolvedStaged).length}
        totalChangeCount={totalCount}
        ahead={ahead}
        behind={behind}
        upstream={upstream}
        onMutated={notifyMutated}
      />

      {totalCount > 0 ? (
        <div className="flex justify-end px-2">
          <button
            type="button"
            onClick={handleSendAllForReview}
            aria-label={t('review.sendAllAria')}
            data-tooltip={t('review.sendAllAria')}
            className="glass-pill inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-skin-sm px-2 text-[10.5px] font-medium text-accent-alt hover:border-strong hover:text-primary"
          >
            <SkinIcon name="send-to-terminal" size={14} packId={packId} />
            <span>{t('review.sendBtn')}</span>
          </button>
        </div>
      ) : null}

      {stagedItems.length === 0 && unstagedItems.length === 0 ? (
        <div className="px-3 py-4 text-center text-[11px] text-muted">
          {filterQuery.trim()
            ? t('sidebar.emptyFilter', { query: filterQuery.trim() })
            : t('sidebar.changesEmpty')}
        </div>
      ) : (
        <div className="space-y-1.5 px-1.5">
          {stagedItems.length > 0 ? (
            <div className="space-y-0.5">
              <div className="flex h-[22px] items-center justify-between px-1">
                <button
                  type="button"
                  onClick={() => setStagedOpen((v) => !v)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 text-left text-[10.5px] font-semibold uppercase tracking-wide text-status-added"
                >
                  <SkinIcon
                    name="chevron-right"
                    size={14}
                    packId={packId}
                    className={[
                      'transition-transform duration-150',
                      stagedOpen ? 'rotate-90' : 'rotate-0',
                    ].join(' ')}
                  />
                  <span>{t('git.stagedGroupTitle')}</span>
                  <span className="font-mono text-[10px] tabular-nums-strict">
                    ({stagedItems.length})
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={t('git.unstageAllAria')}
                  data-tooltip={t('git.unstageAllAria')}
                  onClick={() => void handleUnstage([])}
                  className="cursor-pointer rounded-[4px] px-1.5 font-mono text-[11px] font-bold text-muted hover:bg-hover hover:text-primary"
                >
                  -
                </button>
              </div>
              <div
                className={['accordion-grid', !stagedOpen ? 'pointer-events-none' : ''].join(' ')}
                data-open={stagedOpen ? 'true' : 'false'}
                aria-hidden={!stagedOpen}
              >
                <div className="space-y-0.5">
                  {stagedItems.map((item) => renderRow(item, 'staged'))}
                </div>
              </div>
            </div>
          ) : null}

          {unstagedItems.length > 0 ? (
            <div className="space-y-0.5">
              <div className="flex h-[22px] items-center justify-between px-1">
                <button
                  type="button"
                  onClick={() => setUnstagedOpen((v) => !v)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 text-left text-[10.5px] font-semibold uppercase tracking-wide text-muted hover:text-primary"
                >
                  <SkinIcon
                    name="chevron-right"
                    size={14}
                    packId={packId}
                    className={[
                      'transition-transform duration-150',
                      unstagedOpen ? 'rotate-90' : 'rotate-0',
                    ].join(' ')}
                  />
                  <span>{t('git.unstagedGroupTitle')}</span>
                  <span className="font-mono text-[10px] tabular-nums-strict">
                    ({unstagedItems.length})
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={t('git.stageAllAria')}
                  data-tooltip={t('git.stageAllAria')}
                  onClick={() => void handleStage([])}
                  className="cursor-pointer rounded-[4px] p-0.5 text-muted hover:bg-hover hover:text-status-added"
                >
                  <SkinIcon name="plus" size={14} packId={packId} />
                </button>
              </div>
              <div
                className={['accordion-grid', !unstagedOpen ? 'pointer-events-none' : ''].join(' ')}
                data-open={unstagedOpen ? 'true' : 'false'}
                aria-hidden={!unstagedOpen}
              >
                <div className="space-y-0.5">
                  {unstagedItems.map((item) => renderRow(item, 'worktree'))}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      )}

      <GitExtraSections
        projectRoot={projectRoot}
        changeCount={totalCount}
        refreshNonce={refreshNonce}
        onMutated={notifyMutated}
      />
    </div>
  );
}
