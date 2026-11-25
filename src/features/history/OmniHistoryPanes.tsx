import type {
  CommandHistoryEntry,
  DraftHistoryEntry,
  SkinDefinition,
} from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { clipboardWriteText } from '@/core/ipc';
import { SkinIcon } from '@/design-system/icons';
import { useDraftStore, useTerminalStore } from '@/features/terminal';

type PackId = SkinDefinition['icons']['packId'];

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export interface CommandHistoryPaneProps {
  packId: PackId;
  commands: CommandHistoryEntry[];
  failedOnly: boolean;
  loading: boolean;
  onToggleFailedOnly: (next: boolean) => void;
  onDelete: (id: string) => void;
  onCloseModal: () => void;
}

export function CommandHistoryPane({
  packId,
  commands,
  failedOnly,
  loading,
  onToggleFailedOnly,
  onDelete,
  onCloseModal,
}: CommandHistoryPaneProps) {
  const { t } = useI18n();
  const writeRawToActivePane = useTerminalStore((s) => s.writeRawToActivePane);
  const showToast = useTerminalStore((s) => s.showToast);

  const handleSend = (command: string, execute: boolean) => {
    const ok = writeRawToActivePane(execute ? `${command}\r` : command);
    if (ok) {
      onCloseModal();
      showToast(t(execute ? 'history.cmdExecutedToast' : 'history.cmdFilledToast'), 'info');
    } else {
      showToast(t('draft.noRunningPane'), 'error');
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => onToggleFailedOnly(!failedOnly)}
          className={[
            'glass-pill cursor-pointer rounded-skin-sm px-2.5 py-1 text-[11px] transition-colors',
            failedOnly
              ? 'bg-active font-medium text-status-deleted'
              : 'text-secondary hover:text-primary',
          ].join(' ')}
        >
          {t('history.failedOnlyFilter')}
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
        {loading && commands.length === 0 ? (
          <div className="py-10 text-center text-[12px] text-muted">{t('peek.loading')}</div>
        ) : commands.length === 0 ? (
          <div className="py-10 text-center text-[12px] text-muted">
            {t('history.emptyCommands')}
          </div>
        ) : (
          commands.map((item) => {
            const failed = item.exitCode !== null && item.exitCode !== 0;
            return (
              <div
                key={item.id}
                className="skin-list-item flex items-center justify-between gap-3 rounded-skin-sm border border-subtle px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <code className="truncate font-mono text-[12px] text-primary">
                      {item.command}
                    </code>
                    {item.exitCode !== null ? (
                      <span
                        className={[
                          'shrink-0 rounded-[4px] px-1.5 py-0.5 font-mono text-[10px] tabular-nums-strict',
                          failed ? 'bg-active text-status-deleted' : 'bg-hover text-secondary',
                        ].join(' ')}
                      >
                        {item.exitCode}
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-0.5 flex items-center gap-2 text-[10px] text-muted">
                    <span>{formatShortTime(item.createdAt)}</span>
                    {item.durationMs !== null ? <span>{item.durationMs}ms</span> : null}
                    {item.cwd ? <span className="truncate font-mono">{item.cwd}</span> : null}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleSend(item.command, false)}
                    className="skin-btn-secondary cursor-pointer px-2 py-1 text-[11px]"
                  >
                    {t('history.cmdFillBtn')}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSend(item.command, true)}
                    className="skin-btn-primary cursor-pointer px-2 py-1 text-[11px] font-medium"
                  >
                    {t('history.cmdRunBtn')}
                  </button>
                  <button
                    type="button"
                    aria-label={t('history.deleteAria')}
                    data-tooltip={t('history.deleteAria')}
                    onClick={() => onDelete(item.id)}
                    className="cursor-pointer rounded-skin-sm p-1 text-muted transition-colors hover:bg-hover hover:text-status-deleted"
                  >
                    <SkinIcon name="trash" size={14} packId={packId} />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

export interface DraftHistoryPaneProps {
  packId: PackId;
  drafts: DraftHistoryEntry[];
  loading: boolean;
  onDelete: (id: string) => void;
  onCloseModal: () => void;
}

export function DraftHistoryPane({
  packId,
  drafts,
  loading,
  onDelete,
  onCloseModal,
}: DraftHistoryPaneProps) {
  const { t } = useI18n();
  const openDraft = useDraftStore((s) => s.openDraft);
  const showToast = useTerminalStore((s) => s.showToast);

  return (
    <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
      {loading && drafts.length === 0 ? (
        <div className="py-10 text-center text-[12px] text-muted">{t('peek.loading')}</div>
      ) : drafts.length === 0 ? (
        <div className="py-10 text-center text-[12px] text-muted">{t('history.emptyDrafts')}</div>
      ) : (
        drafts.map((item) => (
          <div
            key={item.id}
            className="skin-list-item flex items-start justify-between gap-3 rounded-skin-sm border border-subtle px-3 py-2"
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-[10px] text-muted">
                <span className="rounded-[4px] bg-hover px-1.5 py-0.5 text-secondary">
                  {item.targetMode === 'broadcast'
                    ? t('history.targetBroadcastBadge')
                    : t('history.targetActiveBadge')}
                </span>
                <span>{formatShortTime(item.createdAt)}</span>
              </div>
              <pre className="mt-1 line-clamp-3 font-sans text-[12px] leading-snug whitespace-pre-wrap break-words text-primary">
                {item.promptText}
              </pre>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  onCloseModal();
                  openDraft(item.promptText);
                }}
                className="skin-btn-primary cursor-pointer px-2 py-1 text-[11px] font-medium"
              >
                {t('history.loadDraftBtn')}
              </button>
              <button
                type="button"
                onClick={() => {
                  void clipboardWriteText(item.promptText).then(
                    () => showToast(t('history.draftCopiedToast'), 'info'),
                    () => showToast(t('toast.clipboardFailed'), 'error'),
                  );
                }}
                className="skin-btn-secondary cursor-pointer px-2 py-1 text-[11px]"
              >
                {t('history.copyBtn')}
              </button>
              <button
                type="button"
                aria-label={t('history.deleteAria')}
                data-tooltip={t('history.deleteAria')}
                onClick={() => onDelete(item.id)}
                className="cursor-pointer rounded-skin-sm p-1 text-muted transition-colors hover:bg-hover hover:text-status-deleted"
              >
                <SkinIcon name="trash" size={14} packId={packId} />
              </button>
            </div>
          </div>
        ))
      )}
    </div>
  );
}
