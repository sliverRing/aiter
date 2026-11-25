import { useEffect, useRef, useState } from 'react';

import type { GitBranchOverview } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { gitBranches, gitCheckout, normalizeIpcError, windowOpenProject } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { useSkinStore } from '@/skins';

export interface GitBranchPopoverProps {
  projectRoot: string;
  currentBranch: string | null;
  onClose: () => void;
  onBranchChanged: () => void;
}

export function GitBranchPopover({
  projectRoot,
  currentBranch,
  onClose,
  onBranchChanged,
}: GitBranchPopoverProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);
  const boxRef = useRef<HTMLDivElement | null>(null);

  const [overview, setOverview] = useState<GitBranchOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [newBranch, setNewBranch] = useState('');

  useEffect(() => {
    let cancelled = false;
    void gitBranches(projectRoot).then(
      (res) => {
        if (!cancelled) {
          setOverview(res);
          setLoading(false);
        }
      },
      (err: unknown) => {
        if (!cancelled) {
          setLoading(false);
          showToast(formatAppError(normalizeIpcError(err), t), 'error');
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [projectRoot, showToast, t]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('mousedown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mousedown', onPointerDown, true);
    };
  }, [onClose]);

  const checkout = async (branch: string, create: boolean) => {
    const name = branch.trim();
    if (!name || busy) return;
    setBusy(true);
    try {
      await gitCheckout(projectRoot, name, create);
      showToast(t('git.branchSwitchedToast', { branch: name }), 'info');
      onBranchChanged();
      onClose();
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
      setBusy(false);
    }
  };

  return (
    <div
      ref={boxRef}
      className="glass-surface skin-modal absolute right-2 bottom-[38px] left-2 z-40 flex max-h-[340px] flex-col overflow-hidden rounded-skin-md border border-strong shadow-lg"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-subtle px-2.5 py-1.5">
        <span className="font-display text-[11px] font-semibold text-primary">
          {t('git.branchPopoverTitle')}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="cursor-pointer rounded-[4px] p-0.5 text-muted hover:bg-hover hover:text-primary"
        >
          <SkinIcon name="close" size={14} packId={packId} />
        </button>
      </div>

      <div className="flex shrink-0 items-center gap-1 border-b border-subtle p-2">
        <input
          type="text"
          value={newBranch}
          disabled={busy}
          onChange={(e) => setNewBranch(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter' && newBranch.trim()) {
              e.preventDefault();
              void checkout(newBranch, true);
            }
          }}
          placeholder={t('git.newBranchPlaceholder')}
          className="skin-input h-[24px] min-w-0 flex-1 px-2 text-[11px] text-primary outline-none"
        />
        <button
          type="button"
          disabled={busy || !newBranch.trim()}
          onClick={() => void checkout(newBranch, true)}
          className="skin-btn-primary h-[24px] shrink-0 cursor-pointer px-2 text-[10.5px] font-medium disabled:opacity-45"
        >
          {t('git.createBranchButton')}
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {loading ? (
          <div className="px-2 py-3 text-center text-[11px] text-muted">{t('peek.loading')}</div>
        ) : (
          <div className="space-y-2">
            <div className="space-y-0.5">
              {(overview?.branches ?? []).map((b) => {
                const isCur = b.isCurrent || b.name === currentBranch;
                return (
                  <button
                    key={b.name}
                    type="button"
                    disabled={busy || isCur}
                    onClick={() => void checkout(b.name, false)}
                    className={[
                      'flex w-full cursor-pointer items-center gap-1.5 rounded-skin-sm px-2 py-1 text-left text-[11px] transition-colors disabled:cursor-default',
                      isCur
                        ? 'bg-active text-primary'
                        : 'text-secondary hover:bg-hover hover:text-primary',
                    ].join(' ')}
                  >
                    <span
                      className={[
                        'h-1.5 w-1.5 shrink-0 rounded-full',
                        isCur ? 'bg-accent-alt' : 'bg-transparent',
                      ].join(' ')}
                    />
                    <span className="min-w-0 flex-1 truncate font-mono">{b.name}</span>
                    {b.upstream ? (
                      <span className="shrink-0 truncate font-mono text-[9.5px] text-muted">
                        {b.upstream}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>

            {overview && overview.worktrees.length > 0 ? (
              <div className="border-t border-subtle pt-1.5">
                <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wide text-muted">
                  {t('git.worktreesTitle')}
                </div>
                <div className="space-y-0.5">
                  {overview.worktrees.map((wt) => {
                    const folderName = wt.path.split('/').filter(Boolean).pop() ?? wt.path;
                    return (
                      <button
                        key={wt.path}
                        type="button"
                        disabled={wt.isCurrent}
                        data-tooltip={wt.isCurrent ? wt.path : t('git.worktreeOpenHint')}
                        onClick={() => {
                          void windowOpenProject(wt.path, null).then(
                            () => onClose(),
                            (err: unknown) =>
                              showToast(formatAppError(normalizeIpcError(err), t), 'error'),
                          );
                        }}
                        className={[
                          'flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-skin-sm px-2 py-1 text-left text-[11px] transition-colors disabled:cursor-default',
                          wt.isCurrent
                            ? 'bg-active/60 text-primary'
                            : 'text-secondary hover:bg-hover hover:text-primary',
                        ].join(' ')}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium">{folderName}</div>
                          <div className="truncate font-mono text-[9.5px] text-muted">
                            {wt.branch ?? wt.headShort}
                          </div>
                        </div>
                        {wt.isCurrent ? (
                          <span className="shrink-0 rounded-[3px] bg-surface/80 px-1 py-0.5 text-[9.5px] text-accent-alt">
                            {t('git.worktreeCurrent')}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
