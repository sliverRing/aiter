import type { CliPreset } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { CliBrandEmblem, SkinIcon } from '@/design-system/icons';
import { SkinAmbientStage } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { useTerminalStore } from './store';

export interface ResumeSkeletonCardProps {
  paneId: string;
  paneTitle: string;
  preset: CliPreset | null;
}

/**
 * Restored workspace layout placeholder offering safe manual resume,
 * fresh launch, or switching back to the CLI launcher.
 */
export function ResumeSkeletonCard({ paneId, paneTitle, preset }: ResumeSkeletonCardProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const chromeStyle = useSkinStore((s) => s.activeSkin.meta.chromeStyle);
  const fxEnabled = useSkinStore((s) => s.fxEnabled);
  const launchPanePreset = useTerminalStore((s) => s.launchPanePreset);
  const showPaneLauncher = useTerminalStore((s) => s.showPaneLauncher);
  const hasResume = Boolean(preset?.resumeArgs && preset.resumeArgs.length > 0);

  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-auto p-6">
      <SkinAmbientStage variant="subtle" chromeStyle={chromeStyle} fxEnabled={fxEnabled} />
      <div className="welcome-tonal-card relative z-10 flex w-full max-w-[420px] flex-col items-center rounded-skin-lg px-7 py-7 text-center">
        <CliBrandEmblem icon={preset?.icon ?? 'cli-shell'} size="lg" />
        <h2 className="mt-4 font-display text-[14px] font-semibold text-primary">
          {t('launcher.resumeTitle', { name: preset?.name ?? paneTitle })}
        </h2>
        <p className="mt-1 text-[11px] text-secondary">{t('launcher.resumeSubtitle')}</p>

        {preset ? (
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            {hasResume ? (
              <button
                type="button"
                onClick={() => launchPanePreset(paneId, preset, true)}
                className="flex items-center gap-1.5 rounded-skin-md bg-accent/20 px-4 py-2 text-[12px] font-medium text-accent transition-colors hover:bg-accent/30"
              >
                <SkinIcon name="resume-session" size={14} packId={packId} />
                <span>{t('launcher.resumeAction')}</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => launchPanePreset(paneId, preset, false)}
              className="flex items-center gap-1.5 rounded-skin-md bg-hover px-4 py-2 text-[12px] font-medium text-primary transition-colors hover:bg-active"
            >
              <span>{t('launcher.freshAction')}</span>
            </button>
          </div>
        ) : null}

        <button
          type="button"
          onClick={() => showPaneLauncher(paneId)}
          className="mt-4 text-[11px] text-muted underline-offset-2 transition-colors hover:text-primary hover:underline"
        >
          {t('launcher.chooseOtherAction')}
        </button>
      </div>
    </div>
  );
}
