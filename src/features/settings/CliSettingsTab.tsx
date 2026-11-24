import { useState } from 'react';

import type { CliPreset } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { CliBrandEmblem, SkinIcon } from '@/design-system/icons';
import { Switch } from '@/design-system/primitives';
import { usePresetStore } from '@/features/presets';
import { useDraftStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';

const NEWLINE_OPTIONS = [
  { value: '\x1b[13;2u', labelKey: 'settings.cli.newlineKitty' },
  { value: '\x1b\r', labelKey: 'settings.cli.newlineAltEnter' },
  { value: '\n', labelKey: 'settings.cli.newlineLf' },
] as const;

export function CliSettingsTab() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const presets = usePresetStore((s) => s.presets);
  const detectMap = usePresetStore((s) => s.detectMap);
  const savePresets = usePresetStore((s) => s.savePresets);

  const snippets = useDraftStore((s) => s.snippets);
  const saveSnippets = useDraftStore((s) => s.saveSnippets);
  const openDraft = useDraftStore((s) => s.openDraft);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot);
  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const closeSettings = useWorkspaceStore((s) => s.closeSettings);
  const isWorkspaceActive = projectRoot !== null || workspaceKind === 'scratch-home';
  const [triggerDrafts, setTriggerDrafts] = useState<Record<string, string>>({});

  const updatePreset = (target: CliPreset, patch: Partial<CliPreset>) => {
    const next = presets.map((p) => (p.id === target.id ? { ...p, ...patch } : p));
    void savePresets(next);
  };

  const addTrigger = (preset: CliPreset, raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (!preset.triggers.includes(trimmed)) {
      updatePreset(preset, { triggers: [...preset.triggers, trimmed] });
    }
    setTriggerDrafts((prev) => ({ ...prev, [preset.id]: '' }));
  };

  const removeTrigger = (preset: CliPreset, target: string) => {
    updatePreset(preset, { triggers: preset.triggers.filter((item) => item !== target) });
  };

  return (
    <div className="space-y-4 text-[12px]">
      <div className="skin-card-section space-y-2 p-3.5">
        <div className="font-medium text-primary">{t('settings.cli.presetsTitle')}</div>
        <div className="space-y-1.5">
          {presets.map((preset) => {
            const installed = preset.id === 'shell' || Boolean(detectMap[preset.id]?.installed);
            return (
              <div key={preset.id} className="space-y-2 rounded-skin-sm bg-sidebar/75 px-2.5 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <CliBrandEmblem icon={preset.icon} size="sm" muted={!installed} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium text-primary">{preset.name}</span>
                        <span
                          className={[
                            'rounded-[4px] px-1.5 py-0.5 text-[10px]',
                            installed ? 'bg-active text-accent-alt' : 'bg-surface/70 text-muted',
                          ].join(' ')}
                        >
                          {installed
                            ? t('settings.cli.installedBadge')
                            : t('settings.cli.missingBadge')}
                        </span>
                      </div>
                      <div className="truncate font-mono text-[10px] text-muted">
                        {preset.command || t('settings.cli.defaultLoginShell')}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <label className="flex items-center gap-1.5 text-[11px] text-secondary">
                      <span>{t('settings.cli.newlineLabel')}</span>
                      <select
                        value={preset.newlineSequence}
                        onChange={(e) => updatePreset(preset, { newlineSequence: e.target.value })}
                        className="skin-input px-2 py-1 text-[11px] text-primary outline-none"
                      >
                        {NEWLINE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {t(opt.labelKey)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <Switch
                      checked={preset.enabled}
                      disabled={preset.id === 'shell'}
                      onCheckedChange={(enabled) => updatePreset(preset, { enabled })}
                      label={preset.name}
                      title={
                        preset.enabled
                          ? t('settings.appearance.toggleOn')
                          : t('settings.appearance.toggleOff')
                      }
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 border-t border-subtle/40 pt-1.5">
                  <span className="text-[10px] text-muted">{t('settings.cli.triggersLabel')}</span>
                  {preset.triggers.map((pattern) => (
                    <span
                      key={pattern}
                      className="glass-pill inline-flex items-center gap-1 rounded-[4px] px-1.5 py-0.5 font-mono text-[10px] text-secondary"
                    >
                      <span>{pattern}</span>
                      <button
                        type="button"
                        aria-label={t('settings.cli.removeTriggerAria')}
                        onClick={() => removeTrigger(preset, pattern)}
                        className="cursor-pointer text-muted hover:text-status-deleted"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  <input
                    type="text"
                    value={triggerDrafts[preset.id] ?? ''}
                    onChange={(e) =>
                      setTriggerDrafts((prev) => ({ ...prev, [preset.id]: e.target.value }))
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addTrigger(preset, triggerDrafts[preset.id] ?? '');
                      }
                    }}
                    placeholder={t('settings.cli.triggerPlaceholder')}
                    className="min-w-[160px] flex-1 bg-transparent font-mono text-[10px] text-primary placeholder:text-muted outline-none"
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="skin-card-section space-y-2 p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="font-medium text-primary">{t('settings.cli.snippetsTitle')}</div>
          {isWorkspaceActive ? (
            <button
              type="button"
              onClick={() => {
                closeSettings();
                openDraft();
              }}
              className="glass-pill rounded-skin-sm px-2.5 py-1 text-[11px] font-medium text-accent-alt"
            >
              {t('settings.cli.openDraftAction')}
            </button>
          ) : null}
        </div>
        {snippets.length === 0 ? (
          <div className="py-3 text-center text-[11px] text-muted">
            {t('settings.cli.emptySnippets')}
          </div>
        ) : (
          <div className="space-y-1.5">
            {snippets.map((snippet) => (
              <div
                key={snippet.id}
                className="flex items-center justify-between gap-2 rounded-skin-sm bg-sidebar/75 px-2.5 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] text-accent-alt">
                      /{snippet.trigger}
                    </span>
                    <span className="truncate font-medium text-primary">{snippet.title}</span>
                  </div>
                  <p className="truncate text-[10px] text-muted">{snippet.body}</p>
                </div>
                <button
                  type="button"
                  aria-label={t('settings.cli.deleteSnippetAria')}
                  data-tooltip={t('settings.cli.deleteSnippetAria')}
                  onClick={() => void saveSnippets(snippets.filter((s) => s.id !== snippet.id))}
                  className="rounded-[4px] p-1 text-muted hover:bg-hover hover:text-status-deleted"
                >
                  <SkinIcon name="trash" size={14} packId={packId} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
