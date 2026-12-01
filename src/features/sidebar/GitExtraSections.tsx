import { useCallback, useEffect, useState } from 'react';

import type { GitLogEntry, GitStashAction, GitStashItem } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { gitLog, gitStashAction, gitStashList, normalizeIpcError } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { openWorkspaceFile } from '@/features/peek';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { GIT_STATUS_BADGE, gitStatusToneClass } from './gitTreeHelpers';

export interface GitExtraSectionsProps {
  projectRoot: string;
  changeCount: number;
  refreshNonce: number;
  onMutated: () => void;
}

export function GitExtraSections({
  projectRoot,
  changeCount,
  refreshNonce,
  onMutated,
}: GitExtraSectionsProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);

  const [stashOpen, setStashOpen] = useState(false);
  const [stashes, setStashes] = useState<GitStashItem[]>([]);
  const [stashLoading, setStashLoading] = useState(false);
  const [creatingStash, setCreatingStash] = useState(false);
  const [stashMsg, setStashMsg] = useState('');

  const [logOpen, setLogOpen] = useState(false);
  const [logs, setLogs] = useState<GitLogEntry[]>([]);
  const [logLoading, setLogLoading] = useState(false);
  const [expandedCommit, setExpandedCommit] = useState<string | null>(null);

  const loadStashes = useCallback(async () => {
    if (!projectRoot) return;
    setStashLoading(true);
    try {
      const items = await gitStashList(projectRoot);
      setStashes(items);
    } catch {
      setStashes([]);
    } finally {
      setStashLoading(false);
    }
  }, [projectRoot]);

  const loadLogs = useCallback(async () => {
    if (!projectRoot) return;
    setLogLoading(true);
    try {
      const entries = await gitLog(projectRoot, 25);
      setLogs(entries);
    } catch {
      setLogs([]);
    } finally {
      setLogLoading(false);
    }
  }, [projectRoot]);

  useEffect(() => {
    if (stashOpen && refreshNonce >= 0) void loadStashes();
  }, [stashOpen, refreshNonce, loadStashes]);

  useEffect(() => {
    if (logOpen && refreshNonce >= 0) void loadLogs();
  }, [logOpen, refreshNonce, loadLogs]);

  const runStashAction = async (
    action: GitStashAction,
    reference: string | null,
    msg: string | null,
  ) => {
    try {
      await gitStashAction(projectRoot, action, reference, msg, true);
      const toastKey =
        action === 'save'
          ? 'git.stashSavedToast'
          : action === 'apply'
            ? 'git.stashAppliedToast'
            : action === 'pop'
              ? 'git.stashPoppedToast'
              : 'git.stashDroppedToast';
      showToast(t(toastKey), 'info');
      setCreatingStash(false);
      setStashMsg('');
      await loadStashes();
      onMutated();
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const confirmDropStash = (item: GitStashItem) => {
    requestConfirm({
      title: t('git.stashDropConfirmTitle'),
      body: t('git.stashDropConfirmBody', { name: item.message || item.reference }),
      confirmLabel: t('confirm.discardAction'),
      onConfirm: () => {
        void runStashAction('drop', item.reference, null);
      },
    });
  };

  return (
    <div className="mt-2 space-y-1 border-t border-subtle px-1.5 pt-1.5">
      <div>
        <div className="flex h-[24px] items-center justify-between px-1">
          <button
            type="button"
            onClick={() => setStashOpen((v) => !v)}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 text-left text-[10.5px] font-semibold uppercase tracking-wide text-muted hover:text-primary"
          >
            <SkinIcon
              name="chevron-right"
              size={14}
              packId={packId}
              className={[
                'transition-transform duration-150',
                stashOpen ? 'rotate-90' : 'rotate-0',
              ].join(' ')}
            />
            <span>{t('git.stashTitle')}</span>
            {stashes.length > 0 ? (
              <span className="rounded-full bg-surface/80 px-1.5 text-[9.5px] font-mono text-secondary tabular-nums-strict">
                {stashes.length}
              </span>
            ) : null}
          </button>
          {changeCount > 0 ? (
            <button
              type="button"
              aria-label={t('git.stashAddAria')}
              data-tooltip={t('git.stashAddAria')}
              onClick={() => {
                setStashOpen(true);
                setCreatingStash((v) => !v);
              }}
              className="cursor-pointer rounded-[4px] p-0.5 text-muted hover:bg-hover hover:text-primary"
            >
              <SkinIcon name="plus" size={14} packId={packId} />
            </button>
          ) : null}
        </div>

        <div
          className={['accordion-grid', !stashOpen ? 'pointer-events-none' : ''].join(' ')}
          data-open={stashOpen ? 'true' : 'false'}
          aria-hidden={!stashOpen}
        >
          <div>
            <div className="space-y-1 pb-1 pl-2">
              {creatingStash ? (
                <div className="flex items-center gap-1 pr-1">
                  <input
                    type="text"
                    value={stashMsg}
                    onChange={(e) => setStashMsg(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void runStashAction('save', null, stashMsg.trim() || null);
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        setCreatingStash(false);
                      }
                    }}
                    placeholder={t('git.stashMsgPlaceholder')}
                    className="skin-input h-[24px] min-w-0 flex-1 px-2 text-[11px] text-primary outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void runStashAction('save', null, stashMsg.trim() || null)}
                    className="skin-btn-primary h-[24px] shrink-0 cursor-pointer px-2 text-[10.5px] font-medium"
                  >
                    {t('git.stashSaveButton')}
                  </button>
                </div>
              ) : null}

              {stashLoading && stashes.length === 0 ? (
                <div className="px-2 py-1 text-[10.5px] text-muted">{t('peek.loading')}</div>
              ) : stashes.length === 0 ? (
                <div className="px-2 py-1 text-[10.5px] text-muted">{t('git.stashEmpty')}</div>
              ) : (
                stashes.map((item) => (
                  <div
                    key={item.reference}
                    className="group relative flex items-center justify-between gap-1 rounded-skin-sm px-1.5 py-1 text-[11px] hover:bg-hover"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-primary">{item.message || item.reference}</div>
                      <div className="truncate font-mono text-[10px] text-muted">
                        {item.relativeTime}
                      </div>
                    </div>
                    <div className="skin-floating-actions pointer-events-none absolute top-1/2 right-1.5 z-10 flex -translate-y-1/2 items-center gap-0.5 rounded-skin-sm px-1 py-0.5 opacity-0 transition-opacity duration-120 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={() => void runStashAction('apply', item.reference, null)}
                        className="cursor-pointer rounded-[3px] px-1 py-0.5 text-[10px] text-secondary hover:bg-active hover:text-primary"
                      >
                        {t('git.stashApply')}
                      </button>
                      <button
                        type="button"
                        onClick={() => void runStashAction('pop', item.reference, null)}
                        className="cursor-pointer rounded-[3px] px-1 py-0.5 text-[10px] text-accent-alt hover:bg-active"
                      >
                        {t('git.stashPop')}
                      </button>
                      <button
                        type="button"
                        onClick={() => confirmDropStash(item)}
                        className="cursor-pointer rounded-[3px] px-1 py-0.5 text-[10px] text-status-deleted hover:bg-active"
                      >
                        {t('git.stashDrop')}
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      <div>
        <button
          type="button"
          onClick={() => setLogOpen((v) => !v)}
          className="flex h-[24px] w-full cursor-pointer items-center gap-1 px-1 text-left text-[10.5px] font-semibold uppercase tracking-wide text-muted hover:text-primary"
        >
          <SkinIcon
            name="chevron-right"
            size={14}
            packId={packId}
            className={[
              'transition-transform duration-150',
              logOpen ? 'rotate-90' : 'rotate-0',
            ].join(' ')}
          />
          <span>{t('git.logTitle')}</span>
        </button>

        <div
          className={['accordion-grid', !logOpen ? 'pointer-events-none' : ''].join(' ')}
          data-open={logOpen ? 'true' : 'false'}
          aria-hidden={!logOpen}
        >
          <div>
            <div className="space-y-0.5 pb-1 pl-2">
              {logLoading && logs.length === 0 ? (
                <div className="px-2 py-1 text-[10.5px] text-muted">{t('peek.loading')}</div>
              ) : logs.length === 0 ? (
                <div className="px-2 py-1 text-[10.5px] text-muted">{t('git.logEmpty')}</div>
              ) : (
                logs.map((entry) => {
                  const isExpanded = expandedCommit === entry.hash;
                  return (
                    <div key={entry.hash} className="space-y-0.5">
                      <button
                        type="button"
                        onClick={() => setExpandedCommit(isExpanded ? null : entry.hash)}
                        className="flex w-full cursor-pointer items-center gap-1.5 rounded-skin-sm px-1.5 py-1 text-left text-[11px] hover:bg-hover"
                      >
                        <span className="shrink-0 font-mono text-[10px] text-accent-alt">
                          {entry.shortHash}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-primary">
                          {entry.subject}
                        </span>
                        <span className="shrink-0 font-mono text-[9.5px] text-muted">
                          {entry.relativeDate}
                        </span>
                      </button>
                      {isExpanded ? (
                        <div className="space-y-0.5 pb-1 pl-3">
                          {entry.files.length === 0 ? (
                            <div className="px-1.5 py-0.5 text-[10px] text-muted">
                              {t('git.logFilesEmpty')}
                            </div>
                          ) : (
                            entry.files.map((file) => {
                              const name = file.relPath.split('/').pop() ?? file.relPath;
                              return (
                                <button
                                  key={`${entry.hash}-${file.relPath}`}
                                  type="button"
                                  data-tooltip={file.relPath}
                                  onClick={() =>
                                    void openWorkspaceFile(file.relPath, {
                                      projectRoot,
                                      revision: { hash: entry.hash, shortHash: entry.shortHash },
                                    })
                                  }
                                  className="flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-[4px] px-1.5 py-0.5 text-left text-[10.5px] text-secondary hover:bg-hover hover:text-primary"
                                >
                                  <span className="min-w-0 flex-1 truncate font-mono">{name}</span>
                                  <span
                                    className={[
                                      'shrink-0 font-mono text-[9.5px] font-semibold',
                                      gitStatusToneClass(file.status),
                                    ].join(' ')}
                                  >
                                    {GIT_STATUS_BADGE[file.status]}
                                  </span>
                                </button>
                              );
                            })
                          )}
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
