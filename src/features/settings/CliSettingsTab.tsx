import { useState } from 'react';

import type { CliPreset, PromptSnippet } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { envUndoPathRegister, normalizeIpcError } from '@/core/ipc';
import { isImeComposing } from '@/core/shortcuts/ime';
import { useToastStore } from '@/core/toast';
import { CliBrandEmblem, SkinIcon } from '@/design-system/icons';
import { Select, Switch } from '@/design-system/primitives';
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

function hasAiderWatchFilesFlag(args: readonly string[]): boolean {
  return args.includes('--watch-files');
}

function toggleAiderWatchFilesFlag(args: readonly string[], enableWatch: boolean): string[] {
  const cleaned = args.filter((arg) => arg !== '--watch-files');
  return enableWatch ? ['--watch-files', ...cleaned] : cleaned;
}

function togglePresetEnvVar(
  env: Record<string, string> | null,
  key: string,
  value: string,
  enabled: boolean,
): Record<string, string> | null {
  const next = { ...(env ?? {}) };
  if (enabled) {
    next[key] = value;
  } else {
    delete next[key];
  }
  return Object.keys(next).length > 0 ? next : null;
}

export function CliSettingsTab() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const presets = usePresetStore((s) => s.presets);
  const detectMap = usePresetStore((s) => s.detectMap);
  const installRecipes = usePresetStore((s) => s.installRecipes);
  const isDetecting = usePresetStore((s) => s.isDetecting);
  const savePresets = usePresetStore((s) => s.savePresets);
  const rescanPresets = usePresetStore((s) => s.rescanPresets);
  const resetBuiltinPresets = usePresetStore((s) => s.resetBuiltinPresets);
  const openPathRegisterModal = usePresetStore((s) => s.openPathRegisterModal);
  const openInstallModal = usePresetStore((s) => s.openInstallModal);
  const showToast = useToastStore((s) => s.showToast);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);

  const snippets = useDraftStore((s) => s.snippets);
  const saveSnippets = useDraftStore((s) => s.saveSnippets);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const registeredDirs = usePresetStore((s) => s.registeredPathDirs);
  const handleLocateBinary = usePresetStore((s) => s.locatePresetBinary);
  const [triggerDrafts, setTriggerDrafts] = useState<Record<string, string>>({});
  const [titleDrafts, setTitleDrafts] = useState<Record<string, string>>({});
  const [editingSnippetId, setEditingSnippetId] = useState<string | null>(null);
  const [snippetTrigger, setSnippetTrigger] = useState('');
  const [snippetTitle, setSnippetTitle] = useState('');
  const [snippetBody, setSnippetBody] = useState('');

  const startNewSnippet = () => {
    setEditingSnippetId('__new__');
    setSnippetTrigger('');
    setSnippetTitle('');
    setSnippetBody('');
  };

  const startEditSnippet = (snippet: PromptSnippet) => {
    setEditingSnippetId(snippet.id);
    setSnippetTrigger(snippet.trigger);
    setSnippetTitle(snippet.title);
    setSnippetBody(snippet.body);
  };

  const cancelSnippetEdit = () => {
    setEditingSnippetId(null);
    setSnippetTrigger('');
    setSnippetTitle('');
    setSnippetBody('');
  };

  const submitSnippetEdit = async () => {
    const cleanTrigger = snippetTrigger.trim().replace(/^\/+/, '');
    const cleanTitle = snippetTitle.trim();
    const cleanBody = snippetBody.trim();
    if (!cleanTrigger || !cleanTitle || !cleanBody || !editingSnippetId) return;
    if (editingSnippetId === '__new__') {
      await saveSnippets([
        ...snippets,
        {
          id: `custom-${Date.now()}`,
          trigger: cleanTrigger,
          title: cleanTitle,
          body: cleanBody,
        },
      ]);
    } else {
      await saveSnippets(
        snippets.map((item) =>
          item.id === editingSnippetId
            ? { ...item, trigger: cleanTrigger, title: cleanTitle, body: cleanBody }
            : item,
        ),
      );
    }
    cancelSnippetEdit();
  };

  const sortedPresets = [...presets].sort((a, b) => a.order - b.order);
  const installedPresets = sortedPresets.filter(
    (p) => p.id === 'shell' || Boolean(detectMap[p.id]?.installed),
  );
  const uninstalledPresets = sortedPresets.filter(
    (p) => p.id !== 'shell' && !detectMap[p.id]?.installed,
  );

  const updatePreset = (target: CliPreset, patch: Partial<CliPreset>) => {
    const next = presets.map((p) => (p.id === target.id ? { ...p, ...patch } : p));
    void savePresets(next);
  };

  const handleResetBuiltins = () => {
    requestConfirm({
      title: t('settings.cli.resetConfirmTitle'),
      body: t('settings.cli.resetConfirmBody'),
      confirmLabel: t('settings.cli.resetDefaultsBtn'),
      onConfirm: () => {
        void resetBuiltinPresets().then(
          () => showToast(t('settings.cli.resetDefaultsToast'), 'info'),
          (err: unknown) => showToast(formatAppError(normalizeIpcError(err)), 'error'),
        );
      },
    });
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
    <div className="space-y-5 text-[12px]">
      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
          <h3 className="text-[11px] font-semibold text-muted">
            {t('settings.cli.installedSectionTitle')} ({installedPresets.length})
          </h3>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={isDetecting}
              onClick={() => void rescanPresets()}
              className="glass-pill inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-skin-sm px-2 text-[11px] text-secondary hover:text-primary disabled:opacity-50"
            >
              <SkinIcon
                name="resume-session"
                size={14}
                packId={packId}
                className={isDetecting ? 'animate-spin' : undefined}
              />
              <span>{t('settings.cli.rescanBtn')}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleResetBuiltins()}
              className="glass-pill inline-flex h-[24px] cursor-pointer items-center rounded-skin-sm px-2 text-[11px] text-secondary hover:text-primary"
            >
              {t('settings.cli.resetDefaultsBtn')}
            </button>
          </div>
        </div>

        <div className="skin-card-section divide-y divide-subtle/45 overflow-hidden">
          {installedPresets.map((preset) => {
            const detect = detectMap[preset.id];
            const isOutsidePath = detect?.status === 'foundOutsidePath' && detect.missingPathDir;
            const expanded = expandedId === preset.id;
            const resolvedPath =
              detect?.binPath || preset.command || t('settings.cli.defaultLoginShell');
            return (
              <div key={preset.id} className="px-4 py-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <div data-cli-brand={preset.icon} className="shrink-0">
                      <CliBrandEmblem icon={preset.icon} size="sm" showReadyDot={!isOutsidePath} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-medium text-primary">
                          {preset.name}
                        </span>
                        {isOutsidePath ? (
                          <span className="shrink-0 rounded-[4px] bg-active px-1.5 py-0.5 text-[10px] font-medium text-accent-alt">
                            {t('settings.cli.outsidePathBadge')}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-muted">
                        {resolvedPath}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {isOutsidePath && detect?.missingPathDir ? (
                      <button
                        type="button"
                        onClick={() => openPathRegisterModal(detect.missingPathDir ?? '')}
                        className="glass-pill h-[26px] cursor-pointer rounded-skin-sm px-2.5 text-[11px] font-medium text-accent-alt hover:text-primary"
                      >
                        {t('launcher.registerPathBtn')}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      data-active={expanded ? 'true' : 'false'}
                      onClick={() =>
                        setExpandedId((prev) => (prev === preset.id ? null : preset.id))
                      }
                      className="glass-pill inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-skin-sm px-2.5 text-[11px] text-secondary hover:text-primary"
                    >
                      <span>{t('settings.cli.configureBtn')}</span>
                      <SkinIcon
                        name="chevron-right"
                        size={14}
                        packId={packId}
                        className={[
                          'transition-transform duration-150',
                          expanded ? 'rotate-90' : 'rotate-0',
                        ].join(' ')}
                      />
                    </button>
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

                {expanded ? (
                  <div className="-mx-4 mt-3 -mb-3 space-y-3 border-t border-subtle/40 bg-sidebar/40 px-4 py-3">
                    {preset.id !== 'shell' ? (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[11px] text-secondary">
                          {t('settings.cli.paneTitleLabel')}
                        </span>
                        <input
                          type="text"
                          value={titleDrafts[preset.id] ?? preset.shortLabel}
                          onChange={(e) =>
                            setTitleDrafts((prev) => ({
                              ...prev,
                              [preset.id]: e.target.value,
                            }))
                          }
                          onBlur={() => {
                            const raw = (titleDrafts[preset.id] ?? preset.shortLabel).trim();
                            const nextLabel = raw || preset.name;
                            setTitleDrafts((prev) => {
                              const copy = { ...prev };
                              delete copy[preset.id];
                              return copy;
                            });
                            if (nextLabel !== preset.shortLabel) {
                              updatePreset(preset, { shortLabel: nextLabel });
                              useTerminalStore
                                .getState()
                                .syncPresetDefaultTitle(preset.id, nextLabel, [
                                  preset.shortLabel,
                                  preset.name,
                                ]);
                            }
                          }}
                          onKeyDown={(e) => {
                            if (!isImeComposing(e) && e.key === 'Enter') {
                              e.preventDefault();
                              e.currentTarget.blur();
                            }
                          }}
                          placeholder={t('settings.cli.paneTitlePlaceholder')}
                          className="skin-input h-[28px] w-[180px] px-2.5 text-[11px] text-primary placeholder:text-muted outline-none"
                        />
                      </div>
                    ) : null}

                    {preset.id !== 'shell' ? (
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="text-[11px] text-secondary">
                            {t('settings.cli.binaryPathLabel')}
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[11px] text-muted">
                            {resolvedPath}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleLocateBinary(preset)}
                          className="glass-pill h-[26px] shrink-0 cursor-pointer rounded-skin-sm px-2.5 text-[11px] text-secondary hover:text-primary"
                        >
                          {t('settings.cli.changePathBtn')}
                        </button>
                      </div>
                    ) : null}

                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[11px] text-secondary">
                        {t('settings.cli.newlineLabel')}
                      </span>
                      <Select
                        value={preset.newlineSequence}
                        onChange={(val) => updatePreset(preset, { newlineSequence: val })}
                        size="sm"
                        ariaLabel={t('settings.cli.newlineLabel')}
                        options={NEWLINE_OPTIONS.map((opt) => ({
                          value: opt.value,
                          label: t(opt.labelKey),
                        }))}
                      />
                    </div>

                    {preset.id === 'codex' ? (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[11px] text-secondary">
                          {t('settings.cli.codexDisableSidepane')}
                        </span>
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

                    {preset.id === 'claude' ? (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[11px] text-secondary">
                          {t('settings.cli.claudeNoFlicker')}
                        </span>
                        <Switch
                          checked={preset.env?.CLAUDE_CODE_NO_FLICKER === '1'}
                          onCheckedChange={(checked) =>
                            updatePreset(preset, {
                              env: togglePresetEnvVar(
                                preset.env,
                                'CLAUDE_CODE_NO_FLICKER',
                                '1',
                                checked,
                              ),
                            })
                          }
                          label={t('settings.cli.claudeNoFlicker')}
                        />
                      </div>
                    ) : null}

                    {preset.id === 'opencode' ? (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[11px] text-secondary">
                          {t('settings.cli.opencodeDisableMouse')}
                        </span>
                        <Switch
                          checked={preset.env?.OPENCODE_DISABLE_MOUSE === '1'}
                          onCheckedChange={(checked) =>
                            updatePreset(preset, {
                              env: togglePresetEnvVar(
                                preset.env,
                                'OPENCODE_DISABLE_MOUSE',
                                '1',
                                checked,
                              ),
                            })
                          }
                          label={t('settings.cli.opencodeDisableMouse')}
                        />
                      </div>
                    ) : null}

                    {preset.id === 'aider' ? (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[11px] text-secondary">
                          {t('settings.cli.aiderWatchFiles')}
                        </span>
                        <Switch
                          checked={hasAiderWatchFilesFlag(preset.args)}
                          onCheckedChange={(checked) =>
                            updatePreset(preset, {
                              args: toggleAiderWatchFilesFlag(preset.args, checked),
                            })
                          }
                          label={t('settings.cli.aiderWatchFiles')}
                        />
                      </div>
                    ) : null}

                    <div className="space-y-1.5">
                      <div className="text-[11px] text-secondary">
                        {t('settings.cli.triggersLabel')}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {preset.triggers.map((pattern) => (
                          <span
                            key={pattern}
                            className="glass-pill inline-flex items-center gap-1 rounded-[4px] px-2 py-0.5 font-mono text-[10px] text-secondary"
                          >
                            <span>{pattern}</span>
                            <button
                              type="button"
                              aria-label={t('settings.cli.removeTriggerAria')}
                              onClick={() => removeTrigger(preset, pattern)}
                              className="inline-flex cursor-pointer items-center text-muted hover:text-status-deleted"
                            >
                              <SkinIcon name="close" size={14} packId={packId} />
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
                            if (!isImeComposing(e) && e.key === 'Enter') {
                              e.preventDefault();
                              addTrigger(preset, triggerDrafts[preset.id] ?? '');
                            }
                          }}
                          placeholder={t('settings.cli.triggerPlaceholder')}
                          className="skin-input h-[28px] min-w-[180px] flex-1 px-2.5 font-mono text-[11px] text-primary placeholder:text-muted outline-none"
                        />
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>

      {registeredDirs.length > 0 ? (
        <section className="space-y-2">
          <h3 className="px-0.5 text-[11px] font-semibold text-muted">
            {t('pathRegister.manage')}
          </h3>
          <div className="skin-card-section divide-y divide-subtle/45">
            {registeredDirs.map((dir) => (
              <div key={dir} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <span
                  className="min-w-0 truncate font-mono text-[11px] text-secondary"
                  data-tooltip={dir}
                >
                  {dir}
                </span>
                <button
                  type="button"
                  className="glass-pill shrink-0 px-2.5 py-1 text-[11px] text-secondary hover:text-primary"
                  onClick={() =>
                    requestConfirm({
                      title: t('pathRegister.undoDir'),
                      body: dir,
                      confirmLabel: t('pathRegister.undoDir'),
                      onConfirm: () => {
                        void envUndoPathRegister(dir).then(
                          (res) => {
                            if (res.applied) {
                              showToast(t('pathRegister.undoneToast', { path: dir }), 'info');
                            }
                            void rescanPresets();
                          },
                          (err: unknown) =>
                            showToast(formatAppError(normalizeIpcError(err)), 'error'),
                        );
                      },
                    })
                  }
                >
                  {t('pathRegister.undoDir')}
                </button>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {uninstalledPresets.length > 0 ? (
        <section className="space-y-2">
          <h3 className="px-0.5 text-[11px] font-semibold text-muted">
            {t('settings.cli.uninstalledSectionTitle')} ({uninstalledPresets.length})
          </h3>

          <div className="skin-card-section divide-y divide-subtle/45 overflow-hidden">
            {uninstalledPresets.map((preset) => {
              const hasRecipe = preset.builtin || Boolean(installRecipes[preset.id]);
              return (
                <div
                  key={preset.id}
                  className="flex items-center justify-between gap-3 px-4 py-2.5"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3 opacity-80">
                    <CliBrandEmblem icon={preset.icon} size="sm" muted />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12.5px] font-medium text-secondary">
                        {preset.name}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-muted">
                        {preset.command}
                      </div>
                    </div>
                  </div>
                  <div className="shrink-0">
                    {hasRecipe ? (
                      <button
                        type="button"
                        onClick={() => openInstallModal(null, preset)}
                        className="skin-btn-primary h-[26px] cursor-pointer px-3 text-[11px] font-medium"
                      >
                        {t('launcher.installBtn')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleLocateBinary(preset)}
                        className="glass-pill h-[26px] cursor-pointer rounded-skin-sm px-2.5 text-[11px] text-secondary hover:text-primary"
                      >
                        {t('settings.cli.changePathBtn')}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <h3 className="text-[11px] font-semibold text-muted">
            {t('settings.cli.snippetsTitle')}
          </h3>
          <button
            type="button"
            onClick={startNewSnippet}
            className="glass-pill inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-skin-sm px-2.5 text-[11px] font-medium text-accent-alt hover:text-primary"
          >
            <SkinIcon name="plus" size={14} packId={packId} />
            <span>{t('draft.snippetNewToggle')}</span>
          </button>
        </div>
        <div className="skin-card-section divide-y divide-subtle/45 overflow-hidden">
          {editingSnippetId === '__new__' ? (
            <div
              className="space-y-2 bg-sidebar/35 px-4 py-3"
              onKeyDown={(e) => {
                if (!isImeComposing(e) && e.key === 'Escape') {
                  e.stopPropagation();
                  cancelSnippetEdit();
                }
              }}
            >
              <div className="flex items-center gap-2">
                <div className="skin-input flex h-[28px] w-[150px] items-center px-2.5 text-[11px]">
                  <span className="mr-0.5 font-mono text-muted">/</span>
                  <input
                    type="text"
                    value={snippetTrigger}
                    onChange={(e) => setSnippetTrigger(e.target.value)}
                    placeholder={t('draft.snippetTriggerPlaceholder')}
                    className="min-w-0 flex-1 bg-transparent font-mono text-primary placeholder:text-muted outline-none"
                  />
                </div>
                <input
                  type="text"
                  value={snippetTitle}
                  onChange={(e) => setSnippetTitle(e.target.value)}
                  placeholder={t('draft.snippetTitlePlaceholder')}
                  className="skin-input h-[28px] min-w-0 flex-1 px-2.5 text-[11px] text-primary placeholder:text-muted outline-none"
                />
              </div>
              <textarea
                rows={3}
                value={snippetBody}
                onChange={(e) => setSnippetBody(e.target.value)}
                placeholder={t('draft.snippetBodyPlaceholder')}
                className="skin-input w-full resize-y px-2.5 py-1.5 text-[11px] leading-relaxed text-primary placeholder:text-muted outline-none"
              />
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={cancelSnippetEdit}
                  className="glass-pill h-[26px] cursor-pointer rounded-skin-sm px-2.5 text-[11px] text-secondary hover:text-primary"
                >
                  {t('confirm.cancel')}
                </button>
                <button
                  type="button"
                  disabled={
                    !snippetTrigger.trim().replace(/^\/+/, '') ||
                    !snippetTitle.trim() ||
                    !snippetBody.trim()
                  }
                  onClick={() => void submitSnippetEdit()}
                  className="skin-btn-primary h-[26px] cursor-pointer px-3 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {t('draft.snippetSave')}
                </button>
              </div>
            </div>
          ) : null}
          {snippets.length === 0 && editingSnippetId !== '__new__' ? (
            <div className="px-4 py-4 text-center text-[11px] text-muted">
              {t('settings.cli.emptySnippets')}
            </div>
          ) : (
            snippets.map((snippet) =>
              editingSnippetId === snippet.id ? (
                <div
                  key={snippet.id}
                  className="space-y-2 bg-sidebar/35 px-4 py-3"
                  onKeyDown={(e) => {
                    if (!isImeComposing(e) && e.key === 'Escape') {
                      e.stopPropagation();
                      cancelSnippetEdit();
                    }
                  }}
                >
                  <div className="flex items-center gap-2">
                    <div className="skin-input flex h-[28px] w-[150px] items-center px-2.5 text-[11px]">
                      <span className="mr-0.5 font-mono text-muted">/</span>
                      <input
                        type="text"
                        value={snippetTrigger}
                        onChange={(e) => setSnippetTrigger(e.target.value)}
                        placeholder={t('draft.snippetTriggerPlaceholder')}
                        className="min-w-0 flex-1 bg-transparent font-mono text-primary placeholder:text-muted outline-none"
                      />
                    </div>
                    <input
                      type="text"
                      value={snippetTitle}
                      onChange={(e) => setSnippetTitle(e.target.value)}
                      placeholder={t('draft.snippetTitlePlaceholder')}
                      className="skin-input h-[28px] min-w-0 flex-1 px-2.5 text-[11px] text-primary placeholder:text-muted outline-none"
                    />
                  </div>
                  <textarea
                    rows={3}
                    value={snippetBody}
                    onChange={(e) => setSnippetBody(e.target.value)}
                    placeholder={t('draft.snippetBodyPlaceholder')}
                    className="skin-input w-full resize-y px-2.5 py-1.5 text-[11px] leading-relaxed text-primary placeholder:text-muted outline-none"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={cancelSnippetEdit}
                      className="glass-pill h-[26px] cursor-pointer rounded-skin-sm px-2.5 text-[11px] text-secondary hover:text-primary"
                    >
                      {t('confirm.cancel')}
                    </button>
                    <button
                      type="button"
                      disabled={
                        !snippetTrigger.trim().replace(/^\/+/, '') ||
                        !snippetTitle.trim() ||
                        !snippetBody.trim()
                      }
                      onClick={() => void submitSnippetEdit()}
                      className="skin-btn-primary h-[26px] cursor-pointer px-3 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {t('draft.snippetSave')}
                    </button>
                  </div>
                </div>
              ) : (
                <div
                  key={snippet.id}
                  className="flex items-center justify-between gap-3 px-4 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] text-accent-alt">
                        /{snippet.trigger}
                      </span>
                      <span className="truncate font-medium text-primary">{snippet.title}</span>
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-muted">{snippet.body}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => startEditSnippet(snippet)}
                      className="glass-pill h-[24px] cursor-pointer rounded-skin-sm px-2 text-[11px] text-secondary hover:text-primary"
                    >
                      {t('settings.cli.editSnippetBtn')}
                    </button>
                    <button
                      type="button"
                      aria-label={t('settings.cli.deleteSnippetAria')}
                      data-tooltip={t('settings.cli.deleteSnippetAria')}
                      onClick={() =>
                        requestConfirm({
                          title: t('settings.cli.deleteSnippetConfirmTitle'),
                          body: t('settings.cli.deleteSnippetConfirmBody', {
                            trigger: snippet.trigger,
                            title: snippet.title,
                          }),
                          confirmLabel: t('remote.deleteBtn'),
                          onConfirm: () => {
                            void saveSnippets(snippets.filter((s) => s.id !== snippet.id));
                          },
                        })
                      }
                      className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-status-deleted"
                    >
                      <SkinIcon name="trash" size={14} packId={packId} />
                    </button>
                  </div>
                </div>
              ),
            )
          )}
        </div>
      </section>
    </div>
  );
}
