import type { CliPreset } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { CliBrandEmblem, SkinIcon } from '@/design-system/icons';
import { SkinAmbientStage } from '@/design-system/primitives';
import { useHistoryStore } from '@/features/history';
import { usePresetStore } from '@/features/presets';
import { useSkinStore } from '@/skins';
import { useTerminalStore } from './store';

export interface ResumeSkeletonCardProps {
  paneId: string;
  paneTitle: string;
  preset: CliPreset | null;
  liveCwd?: string | null | undefined;
  aiSessionId?: string | null | undefined;
  ghostTailLines?: string[] | undefined;
}

/**
 * Restored workspace layout placeholder offering safe manual resume,
 * fresh launch, or switching back to the CLI launcher.
 */
export function ResumeSkeletonCard({
  paneId,
  paneTitle,
  preset,
  liveCwd,
  aiSessionId,
  ghostTailLines,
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

  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-auto p-6">
      {hasGhostTail ? (
        <pre
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 flex flex-col justify-end overflow-hidden bg-terminal px-4 py-3 font-mono text-[11px] leading-[1.45] whitespace-pre-wrap break-all text-secondary opacity-35 select-none"
        >
          {ghostText}
        </pre>
      ) : (
        <SkinAmbientStage variant="subtle" chromeStyle={chromeStyle} fxEnabled={fxEnabled} />
      )}
      <div
        className={[
          'relative z-10 flex w-full max-w-[420px] flex-col items-center rounded-skin-lg px-7 py-7 text-center',
          hasGhostTail ? 'glass-surface skin-card-section' : 'skin-card-section',
        ].join(' ')}
      >
        <CliBrandEmblem icon={preset?.icon ?? 'cli-shell'} size="lg" />
        <h2 className="mt-4 max-w-full truncate font-display text-[14px] font-semibold text-primary">
          {hasSessionTitle
            ? paneTitle
            : t('launcher.resumeTitle', { name: preset?.name ?? paneTitle })}
        </h2>
        <p className="mt-1 text-[11px] text-secondary">{t('launcher.resumeSubtitle')}</p>
        {liveCwd || aiSessionId || (hasSessionTitle && preset) ? (
          <div className="mt-2 flex max-w-full flex-wrap items-center justify-center gap-1.5">
            {hasSessionTitle && preset ? (
              <span className="rounded-skin-sm bg-hover px-2 py-0.5 text-[10px] font-medium text-secondary">
                {preset.name}
              </span>
            ) : null}
            {liveCwd ? (
              <span className="max-w-[260px] truncate rounded-skin-sm bg-hover px-2 py-0.5 font-mono text-[10px] text-muted">
                {liveCwd}
              </span>
            ) : null}
            {aiSessionId ? (
              <span className="rounded-skin-sm bg-active px-2 py-0.5 font-mono text-[10px] text-accent-alt">
                {aiSessionId.slice(0, 8)}
              </span>
            ) : null}
          </div>
        ) : null}
        {hasGhostTail ? (
          <p className="mt-2 text-[10px] text-muted">{t('launcher.ghostTailHint')}</p>
        ) : null}

        {preset ? (
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            {hasResume ? (
              <button
                type="button"
                onClick={() => launchPanePreset(paneId, preset, true, detect, aiSessionId)}
                className="skin-btn-primary flex items-center gap-1.5 px-4 py-2 text-[12px] font-medium"
              >
                <SkinIcon name="resume-session" size={14} packId={packId} />
                <span>{t('launcher.resumeAction')}</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => launchPanePreset(paneId, preset, false, detect)}
              className="skin-btn-secondary flex items-center gap-1.5 px-4 py-2 text-[12px] font-medium"
            >
              <span>{t('launcher.freshAction')}</span>
            </button>
          </div>
        ) : null}

        <div className="mt-4 flex flex-wrap items-center justify-center gap-3 text-[11px]">
          <button
            type="button"
            onClick={() => useHistoryStore.getState().setOpen(true, 'sessions')}
            className="cursor-pointer text-accent-alt underline-offset-2 transition-colors hover:underline"
          >
            {t('launcher.pickFromHistoryAction')}
          </button>
          <span className="text-muted">·</span>
          <button
            type="button"
            onClick={() => showPaneLauncher(paneId)}
            className="cursor-pointer text-muted underline-offset-2 transition-colors hover:text-primary hover:underline"
          >
            {t('launcher.chooseOtherAction')}
          </button>
        </div>
      </div>
    </div>
  );
}
