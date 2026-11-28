import { useState } from 'react';

import type { GitSyncAction } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { gitCommit, gitLog, gitStageFiles, gitSync, normalizeIpcError } from '@/core/ipc';
import { getPrimaryModPrefix } from '@/core/shortcuts/registry';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { Checkbox } from '@/design-system/primitives';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';

export interface GitCommitSyncBarProps {
  projectRoot: string;
  stagedCount: number;
  totalChangeCount: number;
  ahead: number;
  behind: number;
  upstream?: string | null | undefined;
  onMutated: () => void;
}

export function isNonFastForwardPushError(rawMessage: string): boolean {
  return /(non-fast-forward|fetch first|stale info|\[rejected\]|tip of your current branch is behind)/i.test(
    rawMessage,
  );
}

export function GitCommitSyncBar({
  projectRoot,
  stagedCount,
  totalChangeCount,
  ahead,
  behind,
  upstream = null,
  onMutated,
}: GitCommitSyncBarProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);

  const [message, setMessage] = useState('');
  const [amend, setAmend] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [syncingAction, setSyncingAction] = useState<GitSyncAction | null>(null);

  const handleToggleAmend = (checked: boolean) => {
    setAmend(checked);
    if (checked && !message.trim()) {
      void gitLog(projectRoot, 1).then(
        (entries) => {
          const latest = entries[0]?.subject;
          if (latest && !message.trim()) {
            setMessage(latest);
          }
        },
        () => {},
      );
    }
  };

  const executeCommit = async (trimmed: string) => {
    if (committing || syncingAction !== null) return;
    setCommitting(true);
    try {
      if (stagedCount === 0 && totalChangeCount > 0) {
        await gitStageFiles(projectRoot, []);
      }
      const res = await gitCommit(projectRoot, trimmed, amend);
      setMessage('');
      setAmend(false);
      showToast(t('git.commitSuccessToast', { hash: res.hash || 'HEAD' }), 'info');
      onMutated();
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    } finally {
      setCommitting(false);
    }
  };

  const handleCommit = async () => {
    const trimmed = message.trim();
    if (!trimmed) {
      showToast(t('git.commitEmptyHint'), 'info');
      return;
    }
    if (stagedCount === 0 && totalChangeCount === 0 && !amend) {
      showToast(t('git.commitNoChangesHint'), 'info');
      return;
    }
    if (committing || syncingAction !== null) return;
    if (amend && ahead === 0 && Boolean(upstream)) {
      requestConfirm({
        title: t('git.amendPushedConfirmTitle'),
        body: t('git.amendPushedConfirmBody'),
        confirmLabel: t('git.amendPushedAction'),
        onConfirm: () => {
          void executeCommit(trimmed);
        },
      });
      return;
    }
    await executeCommit(trimmed);
  };

  const handleSync = async (action: GitSyncAction) => {
    if (syncingAction !== null || committing) return;
    setSyncingAction(action);
    try {
      const res = await gitSync(projectRoot, action);
      const fallbackLabel = action === 'pushForceWithLease' ? 'PUSH' : action.toUpperCase();
      showToast(t('git.syncSuccessToast', { summary: res.summary || fallbackLabel }), 'info');
      onMutated();
    } catch (err: unknown) {
      const ipcErr = normalizeIpcError(err);
      if (action === 'push' && isNonFastForwardPushError(ipcErr.message)) {
        requestConfirm({
          title: t('git.forcePushConfirmTitle'),
          body: t('git.forcePushConfirmBody'),
          confirmLabel: t('git.forcePushAction'),
          onConfirm: () => {
            void handleSync('pushForceWithLease');
          },
        });
      } else {
        showToast(formatAppError(ipcErr, t), 'error');
      }
    } finally {
      setSyncingAction(null);
    }
  };

  const syncBusy = syncingAction !== null;
  const canCommit =
    Boolean(message.trim()) &&
    (stagedCount > 0 || totalChangeCount > 0 || amend) &&
    !committing &&
    !syncBusy;
  const isPushing = syncingAction === 'push' || syncingAction === 'pushForceWithLease';
  const commitLabel = committing
    ? t('git.committing')
    : stagedCount === 0 && totalChangeCount > 0
      ? `${amend ? t('git.stageAndAmendButton') : t('git.stageAndCommitButton')} (${totalChangeCount})`
      : stagedCount > 0
        ? `${t('git.commitButton')} (${stagedCount})`
        : t('git.commitButton');

  return (
    <div className="space-y-1.5 border-b border-subtle px-2 pb-2">
      <textarea
        rows={2}
        value={message}
        disabled={committing}
        onChange={(e) => setMessage(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            void handleCommit();
          }
        }}
        placeholder={t('git.commitPlaceholder', { mod: getPrimaryModPrefix() })}
        className="skin-input w-full resize-none px-2 py-1.5 text-[11px] leading-snug text-primary placeholder:text-muted outline-none"
      />

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[10.5px] text-secondary select-none hover:text-primary">
          <Checkbox
            checked={amend}
            disabled={committing || syncBusy}
            onCheckedChange={handleToggleAmend}
            label={t('git.amendLabel')}
          />
          <button
            type="button"
            disabled={committing || syncBusy}
            onClick={() => handleToggleAmend(!amend)}
            className="cursor-pointer disabled:cursor-not-allowed"
          >
            {t('git.amendLabel')}
          </button>
        </div>

        <button
          type="button"
          disabled={!canCommit}
          onClick={() => void handleCommit()}
          className="skin-btn-primary inline-flex h-[24px] cursor-pointer items-center gap-1 px-2.5 text-[11px] font-medium disabled:cursor-default disabled:opacity-45"
        >
          {committing ? (
            <SkinIcon
              name="resume-session"
              size={14}
              packId={packId}
              className="shrink-0 animate-spin"
            />
          ) : null}
          <span>{commitLabel}</span>
        </button>
      </div>

      <div className="grid grid-cols-3 gap-1">
        <button
          type="button"
          disabled={syncBusy || committing}
          onClick={() => void handleSync('pull')}
          className="flex h-[22px] cursor-pointer items-center justify-center gap-1 rounded-skin-sm border border-subtle bg-surface/55 px-1 text-[10.5px] text-secondary transition-colors hover:border-strong hover:text-primary disabled:opacity-45"
        >
          {syncingAction === 'pull' ? (
            <SkinIcon
              name="resume-session"
              size={14}
              packId={packId}
              className="shrink-0 animate-spin"
            />
          ) : null}
          <span className="truncate">
            {syncingAction === 'pull' ? t('git.pulling') : t('git.pullButton')}
          </span>
          {behind > 0 && syncingAction !== 'pull' ? (
            <span className="font-mono text-[9.5px] text-status-modified tabular-nums-strict">
              ↓{behind}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          disabled={syncBusy || committing}
          onClick={() => void handleSync('push')}
          className="flex h-[22px] cursor-pointer items-center justify-center gap-1 rounded-skin-sm border border-subtle bg-surface/55 px-1 text-[10.5px] text-secondary transition-colors hover:border-strong hover:text-primary disabled:opacity-45"
        >
          {isPushing ? (
            <SkinIcon
              name="resume-session"
              size={14}
              packId={packId}
              className="shrink-0 animate-spin"
            />
          ) : null}
          <span className="truncate">{isPushing ? t('git.pushing') : t('git.pushButton')}</span>
          {ahead > 0 && !isPushing ? (
            <span className="font-mono text-[9.5px] text-accent-alt tabular-nums-strict">
              ↑{ahead}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          disabled={syncBusy || committing}
          onClick={() => void handleSync('fetch')}
          className="flex h-[22px] cursor-pointer items-center justify-center gap-1 rounded-skin-sm border border-subtle bg-surface/55 px-1 text-[10.5px] text-secondary transition-colors hover:border-strong hover:text-primary disabled:opacity-45"
        >
          {syncingAction === 'fetch' ? (
            <SkinIcon
              name="resume-session"
              size={14}
              packId={packId}
              className="shrink-0 animate-spin"
            />
          ) : null}
          <span className="truncate">
            {syncingAction === 'fetch' ? t('git.fetching') : t('git.fetchButton')}
          </span>
        </button>
      </div>
    </div>
  );
}
