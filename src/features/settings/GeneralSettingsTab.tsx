import { useEffect, useState } from 'react';

import type { LocalePreference, TerminalCursorStyle } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { isImeComposing } from '@/core/shortcuts/ime';
import { isMacPlatform } from '@/core/shortcuts/registry';
import { SkinIcon } from '@/design-system/icons';
import { SegmentedControl, Switch } from '@/design-system/primitives';
import { lspClient } from '@/features/peek';
import { usePresetStore } from '@/features/presets';
import { useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { DEFAULT_TERMINAL_FONT_SIZE, useSkinStore } from '@/skins';
import { SystemEntrySettingsSection } from './SystemEntrySettingsSection';

const LINE_HEIGHT_OPTIONS = [1.15, 1.25, 1.35, 1.5] as const;
const SCROLLBACK_OPTIONS = [
  { value: 5_000, label: '5k' },
  { value: 10_000, label: '10k' },
  { value: 25_000, label: '25k' },
  { value: 50_000, label: '50k' },
] as const;

const MAC_FONT_OPTIONS = [
  { id: 'default', value: null },
  {
    id: 'jetbrains',
    label: 'JetBrains Mono',
    value: '"JetBrains Mono", "Cascadia Mono", Consolas, ui-monospace, monospace',
  },
  { id: 'sf-mono', label: 'SF Mono', value: '"SF Mono", ui-monospace, monospace' },
  {
    id: 'maple',
    label: 'Maple Mono',
    value: '"Maple Mono", "Cascadia Mono", Consolas, ui-monospace, monospace',
  },
  { id: 'menlo', label: 'Menlo', value: 'Menlo, monospace' },
] as const;

const NON_MAC_FONT_OPTIONS = [
  { id: 'default', value: null },
  {
    id: 'jetbrains',
    label: 'JetBrains Mono',
    value: '"JetBrains Mono", "Cascadia Mono", Consolas, ui-monospace, monospace',
  },
  {
    id: 'cascadia-mono',
    label: 'Cascadia Mono',
    value: '"Cascadia Mono", "Cascadia Code", Consolas, ui-monospace, monospace',
  },
  {
    id: 'cascadia-code',
    label: 'Cascadia Code',
    value: '"Cascadia Code", "Cascadia Mono", Consolas, ui-monospace, monospace',
  },
  {
    id: 'consolas',
    label: 'Consolas',
    value: 'Consolas, "Cascadia Mono", ui-monospace, monospace',
  },
  {
    id: 'maple',
    label: 'Maple Mono',
    value: '"Maple Mono", "Cascadia Mono", Consolas, ui-monospace, monospace',
  },
] as const;

export function GeneralSettingsTab() {
  const { t, preference, setPreference } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const monoFont = useSkinStore((s) => s.monoFont);
  const setMonoFont = useSkinStore((s) => s.setMonoFont);
  const terminalFontSize = useSkinStore((s) => s.terminalFontSize);
  const terminalLineHeight = useSkinStore((s) => s.terminalLineHeight);
  const terminalScrollback = useSkinStore((s) => s.terminalScrollback);
  const terminalCursorStyle = useSkinStore((s) => s.terminalCursorStyle);
  const terminalCursorBlink = useSkinStore((s) => s.terminalCursorBlink);
  const copyOnSelect = useSkinStore((s) => s.copyOnSelect);
  const inheritPaneCwd = useSkinStore((s) => s.inheritPaneCwd);
  const allowScrollbackClear = useSkinStore((s) => s.allowScrollbackClear);
  const macOptionIsMeta = useSkinStore((s) => s.macOptionIsMeta);
  const terminalMinContrast = useSkinStore((s) => s.terminalMinContrast);
  const stepTerminalFontSize = useSkinStore((s) => s.stepTerminalFontSize);
  const resetTerminalFontSize = useSkinStore((s) => s.resetTerminalFontSize);
  const setTerminalLineHeight = useSkinStore((s) => s.setTerminalLineHeight);
  const setTerminalScrollback = useSkinStore((s) => s.setTerminalScrollback);
  const setTerminalCursorStyle = useSkinStore((s) => s.setTerminalCursorStyle);
  const setTerminalCursorBlink = useSkinStore((s) => s.setTerminalCursorBlink);
  const setCopyOnSelect = useSkinStore((s) => s.setCopyOnSelect);
  const setInheritPaneCwd = useSkinStore((s) => s.setInheritPaneCwd);
  const setAllowScrollbackClear = useSkinStore((s) => s.setAllowScrollbackClear);
  const setMacOptionIsMeta = useSkinStore((s) => s.setMacOptionIsMeta);
  const setTerminalMinContrast = useSkinStore((s) => s.setTerminalMinContrast);
  const formatOnSave = useSkinStore((s) => s.formatOnSave);
  const editorVimMode = useSkinStore((s) => s.editorVimMode);
  const lspEnabled = useSkinStore((s) => s.lspEnabled);
  const lspIdleTimeoutSecs = useSkinStore((s) => s.lspIdleTimeoutSecs);
  const setFormatOnSave = useSkinStore((s) => s.setFormatOnSave);
  const setEditorVimMode = useSkinStore((s) => s.setEditorVimMode);
  const setLspEnabled = useSkinStore((s) => s.setLspEnabled);
  const setLspIdleTimeoutSecs = useSkinStore((s) => s.setLspIdleTimeoutSecs);
  const saveCurrentSettings = useSkinStore((s) => s.saveCurrentSettings);

  const envSummary = useTerminalStore((s) => s.envSummary);
  const projectConfig = useWorkspaceStore((s) => s.projectConfig);
  const setTrustLocalBinaries = useWorkspaceStore((s) => s.setTrustLocalBinaries);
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
    <div className="space-y-5 text-[12px]">
      <section className="space-y-1.5">
        <h3 className="px-0.5 text-[11px] font-semibold text-muted">
          {t('settings.general.languageLabel')}
        </h3>
        <div className="skin-card-section px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="font-medium text-primary">{t('settings.general.languageLabel')}</div>
            <SegmentedControl
              value={preference}
              onChange={(next) => {
                setPreference(next);
                saveCurrentSettings();
              }}
              ariaLabel={t('settings.general.languageLabel')}
              options={langChoices}
            />
          </div>
        </div>
      </section>

      <section className="space-y-1.5">
        <h3 className="px-0.5 text-[11px] font-semibold text-muted">
          {t('settings.general.fontLabel')}
        </h3>
        <div className="skin-card-section space-y-2.5 px-4 py-3">
          <div className="flex flex-wrap gap-1.5">
            {(isMacPlatform() ? MAC_FONT_OPTIONS : NON_MAC_FONT_OPTIONS).map((opt) => {
              const active = opt.value === null ? monoFont === null : monoFont === opt.value;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-active={active ? 'true' : 'false'}
                  onClick={() => void setMonoFont(opt.value)}
                  className={[
                    'glass-pill h-[26px] rounded-skin-sm px-2.5 text-[11px] transition-colors',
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
              if (!isImeComposing(e) && e.key === 'Enter') void setMonoFont(fontDraft);
            }}
            placeholder={t('settings.general.fontCustomPlaceholder')}
            className="skin-input h-[28px] w-full px-2.5 font-mono text-[11px] text-primary placeholder:text-muted outline-none"
          />
        </div>
      </section>

      <section className="space-y-1.5">
        <h3 className="px-0.5 text-[11px] font-semibold text-muted">
          {t('settings.general.terminalSectionTitle')}
        </h3>
        <div className="skin-card-section divide-y divide-subtle/45 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <span className="text-secondary">{t('settings.general.fontSizeLabel')}</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => stepTerminalFontSize(-1)}
                className="glass-pill h-[24px] w-[26px] cursor-pointer rounded-skin-sm font-mono text-primary"
              >
                -
              </button>
              <span className="min-w-[44px] text-center font-mono text-[11px] text-primary tabular-nums-strict">
                {terminalFontSize}px
              </span>
              <button
                type="button"
                onClick={() => stepTerminalFontSize(1)}
                className="glass-pill h-[24px] w-[26px] cursor-pointer rounded-skin-sm font-mono text-primary"
              >
                +
              </button>
              {terminalFontSize !== DEFAULT_TERMINAL_FONT_SIZE ? (
                <button
                  type="button"
                  onClick={() => resetTerminalFontSize()}
                  className="glass-pill cursor-pointer rounded-skin-sm px-2 py-0.5 text-[11px] text-secondary hover:text-primary"
                >
                  {t('settings.general.fontSizeReset')}
                </button>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <span className="text-secondary">{t('settings.general.lineHeightLabel')}</span>
            <div className="flex items-center gap-1">
              {LINE_HEIGHT_OPTIONS.map((val) => {
                const active = Math.abs(terminalLineHeight - val) < 0.01;
                return (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setTerminalLineHeight(val)}
                    className={[
                      'glass-pill cursor-pointer rounded-skin-sm px-2 py-0.5 font-mono text-[11px] tabular-nums-strict',
                      active
                        ? 'border-strong bg-active font-medium text-primary'
                        : 'text-secondary',
                    ].join(' ')}
                  >
                    {val.toFixed(2)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <span className="text-secondary">{t('settings.general.scrollbackLabel')}</span>
            <div className="flex items-center gap-1">
              {SCROLLBACK_OPTIONS.map((opt) => {
                const active = terminalScrollback === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setTerminalScrollback(opt.value)}
                    className={[
                      'glass-pill cursor-pointer rounded-skin-sm px-2 py-0.5 font-mono text-[11px] tabular-nums-strict',
                      active
                        ? 'border-strong bg-active font-medium text-primary'
                        : 'text-secondary',
                    ].join(' ')}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <span className="text-secondary">{t('settings.general.cursorStyleLabel')}</span>
            <div className="flex items-center gap-1">
              {(
                ['block', 'bar', 'underline'] as const satisfies readonly TerminalCursorStyle[]
              ).map((style) => {
                const active = terminalCursorStyle === style;
                const labelKey =
                  style === 'block'
                    ? 'settings.general.cursorBlock'
                    : style === 'bar'
                      ? 'settings.general.cursorBar'
                      : 'settings.general.cursorUnderline';
                return (
                  <button
                    key={style}
                    type="button"
                    onClick={() => setTerminalCursorStyle(style)}
                    className={[
                      'glass-pill cursor-pointer rounded-skin-sm px-2.5 py-0.5 text-[11px]',
                      active
                        ? 'border-strong bg-active font-medium text-primary'
                        : 'text-secondary',
                    ].join(' ')}
                  >
                    {t(labelKey)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-secondary">{t('settings.general.cursorBlinkLabel')}</span>
            <Switch
              checked={terminalCursorBlink}
              onCheckedChange={setTerminalCursorBlink}
              label={t('settings.general.cursorBlinkLabel')}
            />
          </div>

          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-secondary">{t('settings.general.copyOnSelectLabel')}</span>
            <Switch
              checked={copyOnSelect}
              onCheckedChange={setCopyOnSelect}
              label={t('settings.general.copyOnSelectLabel')}
            />
          </div>

          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-secondary">{t('settings.general.inheritCwdLabel')}</span>
            <Switch
              checked={inheritPaneCwd}
              onCheckedChange={setInheritPaneCwd}
              label={t('settings.general.inheritCwdLabel')}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <span className="text-secondary">{t('settings.general.minContrastLabel')}</span>
            <div className="flex items-center gap-1">
              {(
                [
                  { value: 1, labelKey: 'settings.general.minContrastFaithful' },
                  { value: 3, labelKey: 'settings.general.minContrastBalanced' },
                  { value: 4.5, labelKey: 'settings.general.minContrastHigh' },
                ] as const
              ).map((opt) => {
                const active = Math.abs(terminalMinContrast - opt.value) < 0.1;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setTerminalMinContrast(opt.value)}
                    className={[
                      'glass-pill cursor-pointer rounded-skin-sm px-2.5 py-0.5 text-[11px]',
                      active
                        ? 'border-strong bg-active font-medium text-primary'
                        : 'text-secondary',
                    ].join(' ')}
                  >
                    {t(opt.labelKey)}
                  </button>
                );
              })}
            </div>
          </div>

          {isMacPlatform() ? (
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <span className="text-secondary">{t('settings.general.macOptionIsMetaLabel')}</span>
              <Switch
                checked={macOptionIsMeta}
                onCheckedChange={setMacOptionIsMeta}
                label={t('settings.general.macOptionIsMetaLabel')}
              />
            </div>
          ) : null}

          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-secondary">{t('settings.general.scrollbackShieldLabel')}</span>
            <Switch
              checked={!allowScrollbackClear}
              onCheckedChange={(protect) => setAllowScrollbackClear(!protect)}
              label={t('settings.general.scrollbackShieldLabel')}
            />
          </div>
        </div>
      </section>

      <section className="space-y-1.5">
        <h3 className="px-0.5 text-[11px] font-semibold text-muted">
          {t('settings.editor.sectionTitle')}
        </h3>
        <div className="skin-card-section divide-y divide-subtle/45 overflow-hidden">
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-secondary">{t('settings.editor.formatOnSaveLabel')}</span>
            <Switch
              checked={formatOnSave}
              onCheckedChange={setFormatOnSave}
              label={t('settings.editor.formatOnSaveLabel')}
            />
          </div>
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-secondary">{t('settings.editor.vimModeLabel')}</span>
            <Switch
              checked={editorVimMode}
              onCheckedChange={setEditorVimMode}
              label={t('settings.editor.vimModeLabel')}
            />
          </div>
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-secondary">{t('settings.editor.lspEnabledLabel')}</span>
            <Switch
              checked={lspEnabled}
              onCheckedChange={(checked) => {
                setLspEnabled(checked);
                if (!checked) lspClient.shutdownAll();
              }}
              label={t('settings.editor.lspEnabledLabel')}
            />
          </div>
          {lspEnabled ? (
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <span className="text-secondary">{t('settings.editor.lspIdleTimeoutLabel')}</span>
              <div className="flex items-center gap-1">
                {([120, 300, 600, 1800] as const).map((secs) => {
                  const active = lspIdleTimeoutSecs === secs;
                  return (
                    <button
                      key={secs}
                      type="button"
                      onClick={() => setLspIdleTimeoutSecs(secs)}
                      className={[
                        'glass-pill cursor-pointer rounded-skin-sm px-2 py-0.5 font-mono text-[11px] tabular-nums-strict',
                        active
                          ? 'border-strong bg-active font-medium text-primary'
                          : 'text-secondary',
                      ].join(' ')}
                    >
                      {secs / 60}m
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
          {projectConfig ? (
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <span className="text-secondary">{t('settings.editor.trustLocalBinariesLabel')}</span>
              <Switch
                checked={projectConfig.trustLocalBinaries}
                onCheckedChange={(checked) => void setTrustLocalBinaries(checked)}
                label={t('settings.editor.trustLocalBinariesLabel')}
              />
            </div>
          ) : null}
        </div>
      </section>

      <SystemEntrySettingsSection />

      <section className="space-y-1.5">
        <h3 className="px-0.5 text-[11px] font-semibold text-muted">
          {t('settings.general.envLabel')}
        </h3>
        <div className="skin-card-section flex items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <div className="text-[11px] text-muted">{t('settings.general.envDesc')}</div>
            <div className="mt-1 truncate font-mono text-[11px] text-accent-alt">{envLine}</div>
          </div>
          <button
            type="button"
            disabled={isDetecting}
            onClick={() => void rescanPresets()}
            className="glass-pill inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-skin-sm px-2.5 text-[11px] font-medium text-secondary hover:text-primary disabled:opacity-50"
          >
            <SkinIcon
              name="resume-session"
              size={14}
              packId={packId}
              className={isDetecting ? 'animate-spin' : undefined}
            />
            <span>{t('settings.general.envRescan')}</span>
          </button>
        </div>
      </section>
    </div>
  );
}
