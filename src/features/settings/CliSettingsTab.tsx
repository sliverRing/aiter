import { useState } from 'react';

import type { CliPreset } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { normalizeIpcError, pickExecutableFile } from '@/core/ipc';
import { CliBrandEmblem, SkinIcon } from '@/design-system/icons';
import { Switch } from '@/design-system/primitives';
import { usePresetStore } from '@/features/presets';
import { useDraftStore, useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';

const NEWLINE_OPTIONS = [
  { value: '\x1b[13;2u', labelKey: 'settings.cli.newlineKitty' },
  { value: '\x1b\r', labelKey: 'settings.cli.newlineAltEnter' },
  { value: '\n', labelKey: 'settings.cli.newlineLf' },
] as const;

function hasCodexSidepaneDisableFlag(args: readonly string[]): boolean {
  const idx = args.indexOf('--disable');
  return idx >= 0 && args[idx + 1] === 'tui_workspace';
}

function toggleCodexSidepaneDisableFlag(args: readonly string[], enableDisable: boolean): string[] {
  const cleaned: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--disable' && args[i + 1] === 'tui_workspace') {
      i += 1;
      continue;
    }
    const item = args[i];
    if (item !== undefined) cleaned.push(item);
  }
  return enableDisable ? ['--disable', 'tui_workspace', ...cleaned] : cleaned;
}

export function CliSettingsTab() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const presets = usePresetStore((s) => s.presets);
  const detectMap = usePresetStore((s) => s.detectMap);
  const savePresets = usePresetStore((s) => s.savePresets);
  const rescanPresets = usePresetStore((s) => s.rescanPresets);
  const resetBuiltinPresets = usePresetStore((s) => s.resetBuiltinPresets);
  const openPathRegisterModal = usePresetStore((s) => s.openPathRegisterModal);
  const showToast = useTerminalStore((s) => s.showToast);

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

  const handleLocateBinary = async (preset: CliPreset) => {
    const selected = await pickExecutableFile(t('launcher.locateBinTitle'));
    if (!selected) return;
    try {
      const next = presets.map((p) =>
        p.id === preset.id ? { ...p, command: selected, detectBin: selected } : p,
      );
      await savePresets(next);
      await rescanPresets();
      showToast(t('launcher.binUpdatedToast', { name: preset.name }), 'info');
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err)), 'error');
    }
  };

  const handleResetBuiltins = async () => {
    try {
      await resetBuiltinPresets();
      showToast(t('settings.cli.resetDefaultsToast'), 'info');
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err)), 'error');
    }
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
        <div className="flex items-center justify-between gap-2">
          <div className="font-medium text-primary">{t('settings.cli.presetsTitle')}</div>
          <button
            type="button"
            onClick={() => void handleResetBuiltins()}
            className="glass-pill cursor-pointer rounded-skin-sm px-2.5 py-1 text-[11px] text-secondary hover:text-primary"
          >
            {t('settings.cli.resetDefaultsBtn')}
          </button>
        </div>
        <div className="space-y-1.5">
          {presets.map((preset) => {
            const detect = detectMap[preset.id];
            const installed = preset.id === 'shell' || Boolean(detect?.installed);
            const isOutsidePath = detect?.status === 'foundOutsidePath' && detect.missingPathDir;
            return (
              <div key={preset.id} className="space-y-2 rounded-skin-sm bg-sidebar/75 px-2.5 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <CliBrandEmblem icon={preset.icon} size="sm" muted={!installed} />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate font-medium text-primary">{preset.name}</span>
                        <span
                          className={[
                            'rounded-[4px] px-1.5 py-0.5 text-[10px]',
                            isOutsidePath
                              ? 'bg-active text-accent-alt'
                              : installed
                                ? 'bg-active text-accent-alt'
                                : 'bg-surface/70 text-muted',
                          ].join(' ')}
                        >
                          {isOutsidePath
                            ? t('settings.cli.outsidePathBadge')
                            : installed
                              ? t('settings.cli.installedBadge')
                              : t('settings.cli.missingBadge')}
                        </span>
                      </div>
                      <div className="truncate font-mono text-[10px] text-muted">
                        {detect?.binPath || preset.command || t('settings.cli.defaultLoginShell')}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {isOutsidePath && detect?.missingPathDir ? (
                      <button
                        type="button"
                        onClick={() => openPathRegisterModal(detect.missingPathDir ?? '')}
                        className="glass-pill cursor-pointer rounded-skin-sm px-2 py-0.5 text-[10px] font-medium text-accent-alt hover:text-primary"
                      >
                        {t('launcher.registerPathBtn')}
                      </button>
                    ) : null}
                    {preset.id !== 'shell' ? (
                      <button
                        type="button"
                        onClick={() => void handleLocateBinary(preset)}
                        className="glass-pill cursor-pointer rounded-skin-sm px-2 py-0.5 text-[10px] text-secondary hover:text-primary"
                      >
                        {t('settings.cli.locateBinBtn')}
                      </button>
                    ) : null}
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

                {preset.id === 'codex' ? (
                  <div className="flex items-center justify-between gap-2 border-t border-subtle/40 pt-1.5 text-[11px] text-secondary">
                    <span>{t('settings.cli.codexDisableSidepane')}</span>
                    <Switch
                      checked={hasCodexSidepaneDisableFlag(preset.args)}
                      onCheckedChange={(checked) =>
                        updatePreset(preset, {
                          args: toggleCodexSidepaneDisableFlag(preset.args, checked),
                        })
                      }
                      label={t('settings.cli.codexDisableSidepane')}
                    />
                  </div>
                ) : null}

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
