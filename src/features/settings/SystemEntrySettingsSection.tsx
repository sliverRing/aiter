import { useCallback, useEffect, useState } from 'react';

import type { PlatformStatus, StartupBehavior } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import {
  clipboardWriteText,
  normalizeIpcError,
  platformGetStatus,
  platformInstallCli,
  platformInstallFinderAction,
  platformQuickTerminalToggle,
  platformUninstallCli,
  platformUninstallFinderAction,
} from '@/core/ipc';
import { Switch } from '@/design-system/primitives';
import { useTerminalStore } from '@/features/terminal';
import { useSkinStore } from '@/skins';

const STARTUP_CHOICES: Array<{
  id: StartupBehavior;
  key:
    | 'settings.general.startupWelcome'
    | 'settings.general.startupRestoreLast'
    | 'settings.general.startupScratchHome';
}> = [
  { id: 'welcome', key: 'settings.general.startupWelcome' },
  { id: 'restore-last', key: 'settings.general.startupRestoreLast' },
  { id: 'scratch-home', key: 'settings.general.startupScratchHome' },
];

const HOTKEY_PRESETS = ['Alt+Space', 'Ctrl+`', 'Alt+`', 'CmdOrCtrl+Shift+Space'] as const;
const QUICK_SIZE_PRESETS = [
  { width: 720, height: 380, label: '720×380' },
  { width: 860, height: 460, label: '860×460' },
  { width: 1040, height: 540, label: '1040×540' },
] as const;

export function SystemEntrySettingsSection() {
  const { t } = useI18n();
  const startupBehavior = useSkinStore((s) => s.startupBehavior);
  const trayEnabled = useSkinStore((s) => s.trayEnabled);
  const quickTerminalEnabled = useSkinStore((s) => s.quickTerminalEnabled);
  const quickTerminalHotkey = useSkinStore((s) => s.quickTerminalHotkey);
  const quickTerminalHideOnBlur = useSkinStore((s) => s.quickTerminalHideOnBlur);
  const quickTerminalWidth = useSkinStore((s) => s.quickTerminalWidth);
  const quickTerminalHeight = useSkinStore((s) => s.quickTerminalHeight);
  const setStartupBehavior = useSkinStore((s) => s.setStartupBehavior);
  const setTrayEnabled = useSkinStore((s) => s.setTrayEnabled);
  const setQuickTerminalEnabled = useSkinStore((s) => s.setQuickTerminalEnabled);
  const setQuickTerminalHotkey = useSkinStore((s) => s.setQuickTerminalHotkey);
  const setQuickTerminalHideOnBlur = useSkinStore((s) => s.setQuickTerminalHideOnBlur);
  const setQuickTerminalSize = useSkinStore((s) => s.setQuickTerminalSize);
  const showToast = useTerminalStore((s) => s.showToast);

  const [hotkeyDraft, setHotkeyDraft] = useState(quickTerminalHotkey);
  const [status, setStatus] = useState<PlatformStatus | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  const refreshStatus = useCallback(() => {
    void platformGetStatus().then(setStatus, () => {});
  }, []);

  const syncPlatformSetting = useCallback(
    (op: Promise<void>) => {
      void op.then(refreshStatus, (err: unknown) => {
        showToast(formatAppError(normalizeIpcError(err), t), 'error');
        refreshStatus();
      });
    },
    [refreshStatus, showToast, t],
  );

  useEffect(() => {
    setHotkeyDraft(quickTerminalHotkey);
  }, [quickTerminalHotkey]);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus]);

  const runPlatformOp = async <T,>(op: () => Promise<T>, onSuccess: (res: T) => void) => {
    setBusyAction(true);
    try {
      onSuccess(await op());
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <section className="space-y-1.5">
      <h3 className="px-0.5 text-[11px] font-semibold text-muted">
        {t('settings.general.systemSectionTitle')}
      </h3>
      <div className="skin-card-section divide-y divide-subtle/45 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <span className="text-secondary">{t('settings.general.startupBehaviorLabel')}</span>
          <div className="flex items-center gap-1 rounded-skin-sm bg-sidebar p-0.5 text-[11px]">
            {STARTUP_CHOICES.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setStartupBehavior(opt.id)}
                className={[
                  'h-[24px] rounded-[5px] px-2.5 transition-colors',
                  startupBehavior === opt.id
                    ? 'bg-active font-medium text-primary'
                    : 'text-secondary hover:text-primary',
                ].join(' ')}
              >
                {t(opt.key)}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <span className="text-secondary">{t('settings.general.trayEnabledLabel')}</span>
          <Switch
            checked={trayEnabled}
            onCheckedChange={(enabled) => syncPlatformSetting(setTrayEnabled(enabled))}
            label={t('settings.general.trayEnabledLabel')}
          />
        </div>

        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <span className="text-secondary">{t('settings.general.quickTerminalEnabledLabel')}</span>
          <Switch
            checked={quickTerminalEnabled}
            onCheckedChange={(enabled) => syncPlatformSetting(setQuickTerminalEnabled(enabled))}
            label={t('settings.general.quickTerminalEnabledLabel')}
          />
        </div>

        <div className="space-y-2 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-secondary">{t('settings.general.quickTerminalHotkeyLabel')}</span>
            <div className="flex flex-wrap gap-1">
              {HOTKEY_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    setHotkeyDraft(preset);
                    syncPlatformSetting(setQuickTerminalHotkey(preset));
                  }}
                  className={[
                    'glass-pill cursor-pointer rounded-skin-sm px-2 py-0.5 font-mono text-[11px]',
                    quickTerminalHotkey === preset
                      ? 'border-strong bg-active font-medium text-primary'
                      : 'text-secondary',
                  ].join(' ')}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={hotkeyDraft}
              onChange={(e) => setHotkeyDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') syncPlatformSetting(setQuickTerminalHotkey(hotkeyDraft));
              }}
              className="skin-input min-w-0 flex-1 px-2.5 py-1 font-mono text-[11px] text-primary outline-none"
            />
            <button
              type="button"
              onClick={() => syncPlatformSetting(setQuickTerminalHotkey(hotkeyDraft))}
              className="glass-pill h-[26px] shrink-0 cursor-pointer rounded-skin-sm px-2.5 text-[11px] text-primary"
            >
              {t('settings.general.quickTerminalHotkeyApply')}
            </button>
            <button
              type="button"
              onClick={() => void platformQuickTerminalToggle()}
              className="glass-pill h-[26px] shrink-0 cursor-pointer rounded-skin-sm px-2.5 text-[11px] text-secondary hover:text-primary"
            >
              {t('settings.general.quickTerminalToggleNow')}
            </button>
          </div>
          {status?.quickTerminalHotkeyError ? (
            <div className="text-[11px] text-status-deleted">
              {t('settings.general.quickTerminalHotkeyError', {
                reason: status.quickTerminalHotkeyError,
              })}
            </div>
          ) : quickTerminalEnabled && status?.quickTerminalHotkeyActive ? (
            <div className="text-[11px] text-accent-alt">
              {t('settings.general.quickTerminalHotkeyActive')}
            </div>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <span className="text-secondary">
            {t('settings.general.quickTerminalHideOnBlurLabel')}
          </span>
          <Switch
            checked={quickTerminalHideOnBlur}
            onCheckedChange={setQuickTerminalHideOnBlur}
            label={t('settings.general.quickTerminalHideOnBlurLabel')}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <span className="text-secondary">{t('settings.general.quickTerminalSizeLabel')}</span>
          <div className="flex items-center gap-1">
            {QUICK_SIZE_PRESETS.map((sz) => {
              const active = quickTerminalWidth === sz.width && quickTerminalHeight === sz.height;
              return (
                <button
                  key={sz.label}
                  type="button"
                  onClick={() => setQuickTerminalSize(sz.width, sz.height)}
                  className={[
                    'glass-pill cursor-pointer rounded-skin-sm px-2 py-0.5 font-mono text-[11px] tabular-nums-strict',
                    active ? 'border-strong bg-active font-medium text-primary' : 'text-secondary',
                  ].join(' ')}
                >
                  {sz.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-1.5 px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-secondary">{t('settings.general.cliCommandLabel')}</div>
              <div className="truncate font-mono text-[11px] text-muted">
                {status?.cli.installed
                  ? (status.cli.installedPath ?? t('settings.general.cliInstalled'))
                  : t('settings.general.cliNotInstalled')}
              </div>
            </div>
            <button
              type="button"
              disabled={busyAction}
              onClick={() =>
                void runPlatformOp(
                  () => (status?.cli.installed ? platformUninstallCli() : platformInstallCli()),
                  (cli) => setStatus((prev) => (prev ? { ...prev, cli } : prev)),
                )
              }
              className="glass-pill h-[26px] shrink-0 cursor-pointer rounded-skin-sm px-2.5 text-[11px] font-medium text-primary disabled:opacity-50"
            >
              {status?.cli.installed
                ? t('settings.general.cliUninstallBtn')
                : t('settings.general.cliInstallBtn')}
            </button>
          </div>
          {status?.cli.installed && !status.cli.inPath && status.cli.pathHint ? (
            <div className="flex items-center justify-between gap-2 rounded-skin-sm bg-sidebar px-2.5 py-1.5 font-mono text-[10px] text-secondary">
              <span className="truncate">{status.cli.pathHint}</span>
              <button
                type="button"
                onClick={() => {
                  const hint = status.cli.pathHint;
                  if (!hint) return;
                  void clipboardWriteText(hint).then(() =>
                    showToast(t('settings.general.cliPathCopied'), 'info'),
                  );
                }}
                className="shrink-0 cursor-pointer text-accent-alt hover:underline"
              >
                {t('settings.general.cliCopyPathHint')}
              </button>
            </div>
          ) : null}
        </div>

        {status?.finderAction.supported ? (
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <div className="min-w-0">
              <div className="text-secondary">{t('settings.general.finderActionLabel')}</div>
              <div className="truncate text-[11px] text-muted">
                {status.finderAction.installed
                  ? t('settings.general.finderInstalled')
                  : t('settings.general.finderNotInstalled')}
              </div>
            </div>
            <button
              type="button"
              disabled={busyAction}
              onClick={() =>
                void runPlatformOp(
                  () =>
                    status.finderAction.installed
                      ? platformUninstallFinderAction()
                      : platformInstallFinderAction(),
                  (finderAction) => setStatus((prev) => (prev ? { ...prev, finderAction } : prev)),
                )
              }
              className="glass-pill h-[26px] shrink-0 cursor-pointer rounded-skin-sm px-2.5 text-[11px] font-medium text-primary disabled:opacity-50"
            >
              {status.finderAction.installed
                ? t('settings.general.finderUninstallBtn')
                : t('settings.general.finderInstallBtn')}
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
