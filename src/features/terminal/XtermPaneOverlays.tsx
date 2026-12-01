import type { CliPreset, DetectResult, SkinDefinition } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { SkinIcon } from '@/design-system/icons';
import { IconButton } from '@/design-system/primitives';
import { usePresetStore } from '@/features/presets';

export interface FailedCommandBannerState {
  id: number;
  command: string;
  exitCode: number;
  output: string;
  cwd: string;
}

export interface XtermPaneOverlaysProps {
  paneId: string;
  packId: SkinDefinition['icons']['packId'];
  searchOpen: boolean;
  showThemeMismatchPill: boolean;
  activePreset: CliPreset | null;
  canResumePreset: boolean;
  scrolledUp: boolean;
  hasNewOutput: boolean;
  scrollBottomClass: string;
  failedBlock: FailedCommandBannerState | null;
  exitMessage: string | null;
  isSshPane: boolean;
  isQuickTerminal: boolean;
  onResumePane: (paneId: string, preset: CliPreset, detect?: DetectResult) => void;
  onRestartPane: (paneId: string) => void;
  onDismissThemeMismatch: () => void;
  onScrollToBottom: () => void;
  onCopyFailedOutput: (output: string) => void;
  onDiagnoseFailed: (block: FailedCommandBannerState) => void;
  onDismissFailed: () => void;
}

export function XtermPaneOverlays({
  paneId,
  packId,
  searchOpen,
  showThemeMismatchPill,
  activePreset,
  canResumePreset,
  scrolledUp,
  hasNewOutput,
  scrollBottomClass,
  failedBlock,
  exitMessage,
  isSshPane,
  isQuickTerminal,
  onResumePane,
  onRestartPane,
  onDismissThemeMismatch,
  onScrollToBottom,
  onCopyFailedOutput,
  onDiagnoseFailed,
  onDismissFailed,
}: XtermPaneOverlaysProps) {
  const { t } = useI18n();

  return (
    <>
      {showThemeMismatchPill ? (
        <div
          className={[
            'glass-surface modal-enter absolute right-3 z-20 flex max-w-[calc(100%-24px)] items-center gap-1.5 rounded-skin-md px-2.5 py-1 text-[11px] text-primary',
            searchOpen ? 'top-12' : 'top-2',
          ].join(' ')}
        >
          <span className="truncate text-secondary">{t('terminal.themeMismatchNotice')}</span>
          {activePreset && canResumePreset ? (
            <button
              type="button"
              onClick={() =>
                onResumePane(
                  paneId,
                  activePreset,
                  usePresetStore.getState().detectMap[activePreset.id],
                )
              }
              className="skin-btn-primary shrink-0 cursor-pointer px-2 py-0.5 text-[10px] font-medium"
            >
              {t('terminal.themeMismatchResume')}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onRestartPane(paneId)}
              className="skin-btn-primary shrink-0 cursor-pointer px-2 py-0.5 text-[10px] font-medium"
            >
              {t('terminal.themeMismatchRestart')}
            </button>
          )}
          <button
            type="button"
            aria-label={t('common.close')}
            onClick={onDismissThemeMismatch}
            className="shrink-0 cursor-pointer rounded-[4px] p-0.5 text-muted hover:bg-hover hover:text-primary"
          >
            <SkinIcon name="close" size={14} packId={packId} />
          </button>
        </div>
      ) : null}

      {scrolledUp ? (
        <button
          type="button"
          onClick={onScrollToBottom}
          className={[
            'glass-surface modal-enter absolute right-3 z-20 inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10.5px] font-medium text-primary transition-colors hover:border-strong',
            scrollBottomClass,
          ].join(' ')}
        >
          <SkinIcon name="scroll-bottom" size={14} packId={packId} className="text-accent-alt" />
          <span>{hasNewOutput ? t('terminal.newOutputJump') : t('terminal.scrollToBottom')}</span>
        </button>
      ) : null}

      {failedBlock ? (
        <div
          className={[
            'glass-surface modal-enter absolute right-3 z-20 flex max-w-[calc(100%-24px)] flex-wrap items-center gap-1.5 rounded-skin-md px-2.5 py-1 text-[11px] text-primary',
            exitMessage && !isSshPane ? 'bottom-14' : 'bottom-3',
          ].join(' ')}
        >
          <span className="shrink-0 rounded-[4px] bg-status-deleted/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-status-deleted tabular-nums-strict">
            {t('terminal.failedExitLabel', { code: failedBlock.exitCode })}
          </span>
          {failedBlock.command ? (
            <span className="max-w-[140px] truncate font-mono text-[10px] text-muted">
              {failedBlock.command}
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => onCopyFailedOutput(failedBlock.output)}
            className="glass-pill cursor-pointer rounded-skin-sm px-2 py-0.5 text-[10px] font-medium text-secondary hover:text-primary"
          >
            {t('terminal.copyOutputBtn')}
          </button>
          {!isQuickTerminal ? (
            <button
              type="button"
              onClick={() => onDiagnoseFailed(failedBlock)}
              className="skin-btn-primary inline-flex cursor-pointer items-center gap-1 px-2 py-0.5 text-[10px] font-medium"
            >
              <SkinIcon name="send-to-terminal" size={14} packId={packId} />
              <span>{t('terminal.diagnoseWithAiBtn')}</span>
            </button>
          ) : null}
          <button
            type="button"
            aria-label={t('common.close')}
            onClick={onDismissFailed}
            className="cursor-pointer rounded-[4px] p-0.5 text-muted hover:bg-hover hover:text-primary"
          >
            <SkinIcon name="close" size={14} packId={packId} />
          </button>
        </div>
      ) : null}

      {exitMessage && !isSshPane ? (
        <div className="glass-surface absolute right-3 bottom-3 z-20 flex items-center gap-2 rounded-skin-md px-3 py-1.5 text-[12px] text-primary">
          <span>{exitMessage}</span>
          <IconButton label={t('terminal.restartButton')} onClick={() => onRestartPane(paneId)}>
            <SkinIcon name="resume-session" size={14} packId={packId} />
            <span>{t('terminal.restartButton')}</span>
          </IconButton>
        </div>
      ) : null}
    </>
  );
}
