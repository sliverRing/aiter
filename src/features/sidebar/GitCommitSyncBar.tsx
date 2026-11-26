import { useState } from 'react';

import type { GitSyncAction } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { gitCommit, gitLog, gitSync, normalizeIpcError } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { Checkbox } from '@/design-system/primitives';

export interface GitCommitSyncBarProps {
  projectRoot: string;
  stagedCount: number;
  totalChangeCount: number;
  ahead: number;
  behind: number;
  onMutated: () => void;
}

export function GitCommitSyncBar({
  projectRoot,
  stagedCount,
  totalChangeCount,
  ahead,
  behind,
  onMutated,
}: GitCommitSyncBarProps) {
  const { t } = useI18n();
  const showToast = useToastStore((s) => s.showToast);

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

  const handleCommit = async () => {
    const trimmed = message.trim();
    if (!trimmed) {
      showToast(t('git.commitEmptyHint'), 'info');
      return;
    }
    if (committing) return;
    setCommitting(true);
    try {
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

  const handleSync = async (action: GitSyncAction) => {
    if (syncingAction !== null) return;
    setSyncingAction(action);
    try {
      const res = await gitSync(projectRoot, action);
      showToast(
        t('git.syncSuccessToast', { summary: res.summary || action.toUpperCase() }),
        'info',
      );
      onMutated();
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    } finally {
      setSyncingAction(null);
    }
  };

  const canCommit = Boolean(message.trim()) && (stagedCount > 0 || amend) && !committing;
  const syncBusy = syncingAction !== null;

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
        placeholder={t('git.commitPlaceholder')}
        className="skin-input w-full resize-none px-2 py-1.5 text-[11px] leading-snug text-primary placeholder:text-muted outline-none"
      />

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[10.5px] text-secondary select-none hover:text-primary">
          <Checkbox
            checked={amend}
            disabled={committing}
            onCheckedChange={handleToggleAmend}
            label={t('git.amendLabel')}
          />
          <button
            type="button"
            disabled={committing}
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
          data-tooltip={
            stagedCount === 0 && !amend && totalChangeCount > 0 ? t('git.stageAllAria') : undefined
          }
          className="skin-btn-primary h-[24px] cursor-pointer px-2.5 text-[11px] font-medium disabled:cursor-default disabled:opacity-45"
        >
          {committing ? t('git.committing') : t('git.commitButton')}
        </button>
      </div>

      <div className="grid grid-cols-3 gap-1">
        <button
          type="button"
          disabled={syncBusy}
          onClick={() => void handleSync('pull')}
          className="flex h-[22px] cursor-pointer items-center justify-center gap-1 rounded-skin-sm border border-subtle bg-surface/55 px-1 text-[10.5px] text-secondary transition-colors hover:border-strong hover:text-primary disabled:opacity-45"
        >
          <span>{t('git.pullButton')}</span>
          {behind > 0 ? (
            <span className="font-mono text-[9.5px] text-status-modified tabular-nums-strict">
              ↓{behind}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          disabled={syncBusy}
          onClick={() => void handleSync('push')}
          className="flex h-[22px] cursor-pointer items-center justify-center gap-1 rounded-skin-sm border border-subtle bg-surface/55 px-1 text-[10.5px] text-secondary transition-colors hover:border-strong hover:text-primary disabled:opacity-45"
        >
          <span>{t('git.pushButton')}</span>
          {ahead > 0 ? (
            <span className="font-mono text-[9.5px] text-accent-alt tabular-nums-strict">
              ↑{ahead}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          disabled={syncBusy}
          onClick={() => void handleSync('fetch')}
          className="flex h-[22px] cursor-pointer items-center justify-center gap-1 rounded-skin-sm border border-subtle bg-surface/55 px-1 text-[10.5px] text-secondary transition-colors hover:border-strong hover:text-primary disabled:opacity-45"
        >
          <span>{t('git.fetchButton')}</span>
        </button>
      </div>
    </div>
  );
}
