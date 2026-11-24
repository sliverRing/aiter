import { useEffect, useState } from 'react';

import type { LocalePreference } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { SkinIcon } from '@/design-system/icons';
import { IconButton } from '@/design-system/primitives';
import { usePresetStore } from '@/features/presets';
import { useTerminalStore } from '@/features/terminal';
import { useSkinStore } from '@/skins';

const FONT_OPTIONS = [
  { id: 'default', value: null },
  { id: 'jetbrains', label: 'JetBrains Mono', value: '"JetBrains Mono", ui-monospace, monospace' },
  { id: 'sf-mono', label: 'SF Mono', value: '"SF Mono", ui-monospace, monospace' },
  { id: 'maple', label: 'Maple Mono', value: '"Maple Mono", ui-monospace, monospace' },
  { id: 'menlo', label: 'Menlo', value: 'Menlo, monospace' },
] as const;

export function GeneralSettingsTab() {
  const { t, preference, setPreference } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const monoFont = useSkinStore((s) => s.monoFont);
  const setMonoFont = useSkinStore((s) => s.setMonoFont);
  const saveCurrentSettings = useSkinStore((s) => s.saveCurrentSettings);

  const envSummary = useTerminalStore((s) => s.envSummary);
  const isDetecting = usePresetStore((s) => s.isDetecting);
  const rescanPresets = usePresetStore((s) => s.rescanPresets);
  const [fontDraft, setFontDraft] = useState(monoFont ?? '');

  useEffect(() => {
    setFontDraft(monoFont ?? '');
  }, [monoFont]);

  const langChoices: Array<{ id: LocalePreference; label: string }> = [
    { id: 'system', label: t('settings.general.langSystem') },
    { id: 'zh-CN', label: t('settings.general.langZh') },
    { id: 'en-US', label: t('settings.general.langEn') },
  ];

  const envLine = envSummary
    ? envSummary.source === 'fallback'
      ? t('titlebar.env.fallback', {
          shell: envSummary.shell,
          count: envSummary.pathEntries,
        })
      : t('titlebar.env.summary', {
          shell: envSummary.shell,
          count: envSummary.pathEntries,
          ms: envSummary.durationMs,
        })
    : t('titlebar.env.loading');

  return (
    <div className="space-y-4 text-[12px]">
      <div className="rounded-skin-md bg-terminal/65 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="font-medium text-primary">{t('settings.general.languageLabel')}</div>
            <div className="mt-0.5 text-[11px] text-muted">
              {t('settings.general.languageDesc')}
            </div>
          </div>
          <div className="flex items-center gap-1 rounded-skin-sm bg-sidebar p-0.5 text-[11px]">
            {langChoices.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setPreference(item.id);
                  saveCurrentSettings();
                }}
                className={[
                  'rounded-[5px] px-2.5 py-1 transition-colors',
                  preference === item.id
                    ? 'bg-active font-medium text-primary'
                    : 'text-secondary hover:text-primary',
                ].join(' ')}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="space-y-2.5 rounded-skin-md bg-terminal/65 p-3.5">
        <div>
          <div className="font-medium text-primary">{t('settings.general.fontLabel')}</div>
          <div className="mt-0.5 text-[11px] text-muted">{t('settings.general.fontDesc')}</div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {FONT_OPTIONS.map((opt) => {
            const active = opt.value === null ? monoFont === null : monoFont === opt.value;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => void setMonoFont(opt.value)}
                className={[
                  'glass-pill rounded-skin-sm px-2.5 py-1 text-[11px] transition-colors',
                  active ? 'border-strong bg-active font-medium text-primary' : 'text-secondary',
                ].join(' ')}
              >
                {opt.id === 'default' ? t('settings.general.fontDefault') : opt.label}
              </button>
            );
          })}
        </div>
        <input
          type="text"
          value={fontDraft}
          onChange={(e) => setFontDraft(e.target.value)}
          onBlur={() => void setMonoFont(fontDraft)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void setMonoFont(fontDraft);
          }}
          placeholder={t('settings.general.fontCustomPlaceholder')}
          className="w-full rounded-skin-sm border border-subtle bg-sidebar px-2.5 py-1.5 font-mono text-[11px] text-primary placeholder:text-muted outline-none focus:border-strong"
        />
      </div>

      <div className="flex items-center justify-between gap-3 rounded-skin-md bg-terminal/65 p-3.5">
        <div className="min-w-0">
          <div className="font-medium text-primary">{t('settings.general.envLabel')}</div>
          <div className="mt-0.5 text-[11px] text-muted">{t('settings.general.envDesc')}</div>
          <div className="mt-1.5 truncate font-mono text-[11px] text-accent-alt">{envLine}</div>
        </div>
        <IconButton
          label={t('settings.general.envRescan')}
          disabled={isDetecting}
          onClick={() => void rescanPresets()}
        >
          <SkinIcon name="resume-session" size={14} packId={packId} />
          <span>{t('settings.general.envRescan')}</span>
        </IconButton>
      </div>
    </div>
  );
}
