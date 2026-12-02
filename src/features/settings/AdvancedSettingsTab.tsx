import { useEffect } from 'react';

import { useI18n } from '@/core/i18n';
import { useLoginStartupStore } from '@/core/platform/loginStartup';
import { Switch } from '@/design-system/primitives';

export function AdvancedSettingsTab() {
  const { t } = useI18n();
  const { status, saving, readFailed, refresh, change, openSystemSettings } =
    useLoginStartupStore();
  useEffect(() => {
    const sync = () => void refresh();
    sync();
    window.addEventListener('focus', sync);
    return () => window.removeEventListener('focus', sync);
  }, [refresh]);
  return (
    <div className="flex flex-col gap-3">
      <section className="skin-card-section flex items-center justify-between gap-3 px-4 py-3 text-[12px]">
        <div className="min-w-0">
          <div className="text-secondary">{t('settings.advanced.loginStartup')}</div>
          <p className="mt-0.5 text-[11px] text-muted">
            {t(
              readFailed
                ? 'settings.advanced.readFailed'
                : status === 'requires-approval'
                  ? 'settings.advanced.needsApproval'
                  : status === 'configured'
                    ? 'settings.advanced.configured'
                    : 'settings.advanced.loginHint',
            )}
          </p>
        </div>
        {readFailed || status === 'requires-approval' ? (
          <button
            type="button"
            className="glass-pill h-[26px] shrink-0 cursor-pointer rounded-skin-sm px-2.5 text-[11px] text-primary"
            onClick={() => void (readFailed ? refresh() : openSystemSettings())}
          >
            {t(readFailed ? 'settings.advanced.retry' : 'peerLink.kvmOpenSettings')}
          </button>
        ) : (
          <Switch
            checked={status === 'enabled' || status === 'configured'}
            disabled={saving || status === null}
            label={t('settings.advanced.loginStartup')}
            onCheckedChange={(enabled) => void change(enabled)}
          />
        )}
      </section>
    </div>
  );
}
