import { useEffect, useRef } from 'react';

import type { CliPreset } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { CliBrandEmblem, SkinIcon } from '@/design-system/icons';
import { SkinAmbientStage } from '@/design-system/primitives';
import { useHistoryStore } from '@/features/history';
import { usePresetStore } from '@/features/presets';
import { useSkinStore } from '@/skins';
import { useTerminalStore } from './store';
import type { ResumeFallbackReason } from './storeHelpers';
import { registerPaneFocusTarget } from './xtermHelpers';

export interface ResumeSkeletonCardProps {
  paneId: string;
  paneTitle: string;
  preset: CliPreset | null;
  liveCwd?: string | null | undefined;
  aiSessionId?: string | null | undefined;
  ghostTailLines?: string[] | undefined;
  fallbackReason?: ResumeFallbackReason | null | undefined;
}

/**
 * Slim top fallback bar rendered over unobstructed ghost tail output when a
 * restored pane cannot auto-resume cleanly (missing session ID, CLI missing,
 * or early resume failure).
 */
export function ResumeSkeletonCard({
  paneId,
  paneTitle,
  preset,
  liveCwd,
  aiSessionId,
  ghostTailLines,
  fallbackReason,
}: ResumeSkeletonCardProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const chromeStyle = useSkinStore((s) => s.activeSkin.meta.chromeStyle);
  const fxEnabled = useSkinStore((s) => s.fxEnabled);
  const launchPanePreset = useTerminalStore((s) => s.launchPanePreset);
  const showPaneLauncher = useTerminalStore((s) => s.showPaneLauncher);
  const detect = usePresetStore((s) => (preset ? s.detectMap[preset.id] : undefined));
  const hasResume = Boolean(aiSessionId || (preset?.resumeArgs && preset.resumeArgs.length > 0));
  const hasSessionTitle = Boolean(
    paneTitle.trim() && paneTitle !== preset?.name && paneTitle !== preset?.shortLabel,
  );
  const hasGhostTail = Boolean(ghostTailLines && ghostTailLines.length > 0);
  const ghostText = hasGhostTail ? (ghostTailLines?.slice(-200).join('\n') ?? '') : '';
  const preferFresh = fallbackReason === 'missing-session-id' || fallbackReason === 'resume-failed';

  const reasonLabel =
    fallbackReason === 'resume-failed'
      ? t('launcher.fallbackResumeFailed')
      : fallbackReason === 'cli-missing'
        ? t('launcher.fallbackCliMissing', { name: preset?.name ?? paneTitle })
        : fallbackReason === 'missing-session-id'
          ? t('launcher.fallbackMissingSession')
          : t('launcher.fallbackPaused');

  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return registerPaneFocusTarget(paneId, () => {
      const el = containerRef.current;
      if (!el) return;
      if (typeof document !== 'undefined' && el.contains(document.activeElement)) return;
      el.focus({ preventScroll: true });
    });
  }, [paneId]);

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      className="relative flex h-full w-full flex-col overflow-hidden bg-terminal outline-none"
    >
      <div className="glass-surface relative z-10 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-subtle px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <CliBrandEmblem icon={preset?.icon ?? 'cli-shell'} size="sm" />
          <span className="max-w-[200px] truncate font-display text-[12px] font-semibold text-primary">
            {hasSessionTitle ? paneTitle : (preset?.name ?? paneTitle)}
          </span>
          <span
            className={[
              'rounded-skin-sm px-2 py-0.5 text-[10px] font-medium',
              fallbackReason === 'resume-failed' || fallbackReason === 'cli-missing'
                ? 'bg-status-deleted/15 text-status-deleted'
                : 'bg-hover text-secondary',
            ].join(' ')}
          >
            {reasonLabel}
          </span>
          {liveCwd ? (
            <span className="max-w-[180px] truncate rounded-skin-sm bg-hover px-1.5 py-0.5 font-mono text-[10px] text-muted">
              {liveCwd}
            </span>
          ) : null}
          {aiSessionId ? (
            <span className="rounded-skin-sm bg-active px-1.5 py-0.5 font-mono text-[10px] text-accent-alt">
              {aiSessionId.slice(0, 8)}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {preset ? (
            <>
              <button
                type="button"
                onClick={() => launchPanePreset(paneId, preset, false, detect)}
                className={[
                  preferFresh ? 'skin-btn-primary' : 'skin-btn-secondary',
                  'flex cursor-pointer items-center gap-1 px-2.5 py-1 text-[11px] font-medium',
                ].join(' ')}
              >
                <span>{t('launcher.freshAction')}</span>
              </button>
              {hasResume && fallbackReason !== 'cli-missing' ? (
                <button
                  type="button"
                  onClick={() => launchPanePreset(paneId, preset, true, detect, aiSessionId)}
                  className={[
                    !preferFresh ? 'skin-btn-primary' : 'skin-btn-secondary',
                    'flex cursor-pointer items-center gap-1 px-2.5 py-1 text-[11px] font-medium',
                  ].join(' ')}
                >
                  <SkinIcon name="resume-session" size={14} packId={packId} />
                  <span>
                    {fallbackReason === 'resume-failed'
                      ? t('launcher.retryResumeAction')
                      : t('launcher.resumeAction')}
                  </span>
                </button>
              ) : null}
            </>
          ) : null}
          <button
            type="button"
            onClick={() => useHistoryStore.getState().setOpen(true, 'sessions')}
            className="cursor-pointer rounded-skin-sm px-2 py-1 text-[11px] text-accent-alt transition-colors hover:bg-hover"
          >
            {t('launcher.pickFromHistoryAction')}
          </button>
          <button
            type="button"
            onClick={() => showPaneLauncher(paneId)}
            className="cursor-pointer rounded-skin-sm px-2 py-1 text-[11px] text-muted transition-colors hover:bg-hover hover:text-primary"
          >
            {t('launcher.chooseOtherAction')}
          </button>
        </div>
      </div>

      {hasGhostTail ? (
        <pre className="min-h-0 flex-1 overflow-auto px-4 py-3 font-mono text-[11px] leading-[1.45] whitespace-pre-wrap break-all text-secondary opacity-55 select-text">
          {ghostText}
        </pre>
      ) : (
        <div className="relative flex min-h-0 flex-1 items-center justify-center">
          <SkinAmbientStage variant="subtle" chromeStyle={chromeStyle} fxEnabled={fxEnabled} />
        </div>
      )}
    </div>
  );
}
