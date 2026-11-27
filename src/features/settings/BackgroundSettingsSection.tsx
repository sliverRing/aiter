import { useEffect, useState } from 'react';

import type { BackgroundCoverage, BackgroundFit } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import {
  normalizeIpcError,
  pickBackgroundMediaFile,
  settingsInspectBackgroundMedia,
} from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { SegmentedControl, Slider, Switch } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';

function formatBytesMb(bytes: number | bigint): string {
  const mb = Number(bytes) / (1024 * 1024);
  if (mb < 0.1) return `${Math.max(1, Math.round(Number(bytes) / 1024))} KB`;
  return `${mb.toFixed(1)} MB`;
}

export function BackgroundSettingsSection() {
  const { t } = useI18n();
  const showToast = useToastStore((s) => s.showToast);
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);

  const enabled = useSkinStore((s) => s.backgroundEnabled);
  const path = useSkinStore((s) => s.backgroundPath);
  const kind = useSkinStore((s) => s.backgroundKind);
  const coverage = useSkinStore((s) => s.backgroundCoverage);
  const fit = useSkinStore((s) => s.backgroundFit);
  const blurPx = useSkinStore((s) => s.backgroundBlurPx);
  const opacity = useSkinStore((s) => s.backgroundOpacity);

  const setEnabled = useSkinStore((s) => s.setBackgroundEnabled);
  const setMedia = useSkinStore((s) => s.setBackgroundMedia);
  const clearMedia = useSkinStore((s) => s.clearBackgroundMedia);
  const setCoverage = useSkinStore((s) => s.setBackgroundCoverage);
  const setFit = useSkinStore((s) => s.setBackgroundFit);
  const setBlurPx = useSkinStore((s) => s.setBackgroundBlurPx);
  const setOpacity = useSkinStore((s) => s.setBackgroundOpacity);

  const [sizeLabel, setSizeLabel] = useState<string | null>(null);

  useEffect(() => {
    if (!path) {
      setSizeLabel(null);
      return;
    }
    let cancelled = false;
    void settingsInspectBackgroundMedia(path)
      .then((meta) => {
        if (!cancelled) setSizeLabel(formatBytesMb(meta.sizeBytes));
      })
      .catch(() => {
        if (!cancelled) setSizeLabel(null);
      });
    return () => {
      cancelled = true;
    };
  }, [path]);

  const handlePickMedia = async () => {
    try {
      const picked = await pickBackgroundMediaFile(t('settings.appearance.bgPickBtn'));
      if (!picked) return;
      const meta = await settingsInspectBackgroundMedia(picked);
      setSizeLabel(formatBytesMb(meta.sizeBytes));
      setMedia(meta.path, meta.kind);
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const fileName = path ? (path.split(/[\\/]/).pop() ?? path) : null;

  return (
    <section className="space-y-2">
      <h3 className="px-0.5 text-[11px] font-semibold text-muted">
        {t('settings.appearance.bgSectionTitle')}
      </h3>

      <div className="skin-card-section overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <div>
            <div className="font-medium text-primary">{t('settings.appearance.bgEnableLabel')}</div>
            <div className="mt-0.5 text-[11px] text-muted">
              {t('settings.appearance.bgEnableDesc')}
            </div>
          </div>
          <Switch
            checked={enabled}
            onCheckedChange={setEnabled}
            label={t('settings.appearance.bgEnableLabel')}
            title={enabled ? t('settings.appearance.toggleOn') : t('settings.appearance.toggleOff')}
          />
        </div>

        <div
          className={['accordion-grid', !enabled ? 'pointer-events-none' : ''].join(' ')}
          data-open={enabled ? 'true' : 'false'}
          aria-hidden={!enabled}
        >
          <div>
            <div className="divide-y divide-subtle/45 border-t border-subtle/45">
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <SkinIcon
                      name="file-image"
                      size={14}
                      packId={packId}
                      className="shrink-0 text-accent-alt"
                    />
                    <span className="truncate font-mono text-[11.5px] font-medium text-primary">
                      {fileName ?? t('settings.appearance.bgMediaNone')}
                    </span>
                    {fileName ? (
                      <span className="shrink-0 rounded-[4px] bg-active px-1.5 py-0.5 font-mono text-[10px] text-accent-alt">
                        {kind === 'video'
                          ? t('settings.appearance.bgKindVideo')
                          : t('settings.appearance.bgKindImage')}
                        {sizeLabel ? ` · ${sizeLabel}` : ''}
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted">
                    {t('settings.appearance.bgMediaHint')}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {path ? (
                    <button
                      type="button"
                      onClick={clearMedia}
                      className="cursor-pointer rounded-skin-sm px-2 py-1 text-[11px] text-muted hover:bg-hover hover:text-status-deleted"
                    >
                      {t('settings.appearance.bgClearBtn')}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    data-bg-pick-btn="true"
                    onClick={() => void handlePickMedia()}
                    className="skin-btn-secondary h-[28px] cursor-pointer px-3 text-[11px] font-medium"
                  >
                    {t('settings.appearance.bgPickBtn')}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <span className="text-secondary">{t('settings.appearance.bgCoverageLabel')}</span>
                <SegmentedControl
                  value={coverage}
                  onChange={(val) => setCoverage(val as BackgroundCoverage)}
                  ariaLabel={t('settings.appearance.bgCoverageLabel')}
                  options={[
                    { id: 'workspace', label: t('settings.appearance.bgCoverageWorkspace') },
                    {
                      id: 'except-workspace',
                      label: t('settings.appearance.bgCoverageExceptWorkspace'),
                    },
                    { id: 'full', label: t('settings.appearance.bgCoverageFull') },
                  ]}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <span className="text-secondary">{t('settings.appearance.bgFitLabel')}</span>
                <SegmentedControl
                  value={fit}
                  onChange={(val) => setFit(val as BackgroundFit)}
                  ariaLabel={t('settings.appearance.bgFitLabel')}
                  options={[
                    { id: 'cover', label: t('settings.appearance.bgFitCover') },
                    { id: 'contain', label: t('settings.appearance.bgFitContain') },
                    { id: 'fill', label: t('settings.appearance.bgFitFill') },
                    { id: 'center', label: t('settings.appearance.bgFitCenter') },
                    { id: 'tile', label: t('settings.appearance.bgFitTile') },
                  ]}
                />
              </div>

              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <span className="shrink-0 text-secondary">
                  {t('settings.appearance.bgBlurLabel')}
                </span>
                <div className="flex w-[240px] max-w-full items-center gap-2.5">
                  <Slider
                    min={0}
                    max={32}
                    step={1}
                    value={blurPx}
                    ariaLabel={t('settings.appearance.bgBlurLabel')}
                    onChange={setBlurPx}
                  />
                  <span className="w-[38px] shrink-0 text-right font-mono text-[11px] text-primary tabular-nums-strict">
                    {blurPx}px
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <span className="shrink-0 text-secondary">
                  {t('settings.appearance.bgOpacityLabel')}
                </span>
                <div className="flex w-[240px] max-w-full items-center gap-2.5">
                  <Slider
                    min={5}
                    max={75}
                    step={1}
                    value={Math.min(75, Math.round(opacity * 100))}
                    ariaLabel={t('settings.appearance.bgOpacityLabel')}
                    onChange={(pct) => setOpacity(pct / 100)}
                  />
                  <span className="w-[38px] shrink-0 text-right font-mono text-[11px] text-primary tabular-nums-strict">
                    {Math.min(75, Math.round(opacity * 100))}%
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
