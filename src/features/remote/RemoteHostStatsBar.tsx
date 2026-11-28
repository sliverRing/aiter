import { useEffect } from 'react';

import { useI18n } from '@/core/i18n';
import { SkinIcon } from '@/design-system/icons';
import { useSkinStore } from '@/skins';
import { useRemoteStore } from './store';

export interface RemoteHostStatsBarProps {
  enabled: boolean;
  hostId?: string | null | undefined;
  requireLiveSocket?: boolean | undefined;
  intervalMs?: number | undefined;
  onToggle: () => void;
}

export function RemoteHostStatsBar({
  enabled,
  hostId = null,
  requireLiveSocket = false,
  intervalMs = 5000,
  onToggle,
}: RemoteHostStatsBarProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const stats = useRemoteStore((s) => s.remoteStats);
  const refreshRemoteStats = useRemoteStore((s) => s.refreshRemoteStats);
  const clearRemoteStats = useRemoteStore((s) => s.clearRemoteStats);

  useEffect(() => {
    if (!enabled) {
      clearRemoteStats();
      return;
    }
    let cancelled = false;
    const poll = () => {
      if (cancelled || document.visibilityState === 'hidden') return;
      void refreshRemoteStats(hostId, requireLiveSocket);
    };
    poll();
    const timer = setInterval(poll, intervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [enabled, hostId, requireLiveSocket, intervalMs, refreshRemoteStats, clearRemoteStats]);

  return (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        onClick={onToggle}
        data-tooltip={t('sftp.statsToggleAria')}
        aria-label={t('sftp.statsToggleAria')}
        className={[
          'glass-pill inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-skin-sm px-2 font-mono text-[10px] transition-colors',
          enabled ? 'border-strong text-accent-alt' : 'text-muted hover:text-primary',
        ].join(' ')}
      >
        <SkinIcon name="remote-server" size={14} packId={packId} />
        {enabled && stats ? (
          <span className="flex items-center gap-2 tabular-nums-strict">
            {stats.cpuPercent !== null ? (
              <span>{t('sftp.statsCpu', { pct: stats.cpuPercent.toFixed(0) })}</span>
            ) : stats.loadAvg ? (
              <span>{t('sftp.statsLoad', { load: stats.loadAvg })}</span>
            ) : null}
            {stats.memUsedMb !== null && stats.memTotalMb !== null ? (
              <span>
                {t('sftp.statsMem', {
                  used: Number(stats.memUsedMb),
                  total: Number(stats.memTotalMb),
                })}
              </span>
            ) : null}
            {stats.diskUsedPercent !== null ? (
              <span>{t('sftp.statsDisk', { pct: stats.diskUsedPercent })}</span>
            ) : null}
          </span>
        ) : (
          <span>{t('sftp.badge')}</span>
        )}
      </button>
    </div>
  );
}
