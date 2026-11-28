import { useEffect, useMemo, useState } from 'react';

import type { DockerContainerInfo, SshHostConfig } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { clipboardWriteText, normalizeIpcError } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { Select } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { useRemoteStore } from './store';

export interface SshTunnelsAndDockerPaneProps {
  hosts: readonly SshHostConfig[];
  preferredTunnelHostId?: string | undefined;
  mode: 'tunnels-only' | 'docker-only' | 'combined';
  compact?: boolean | undefined;
  onExecDocker: (container: DockerContainerInfo) => void;
}

export function SshTunnelsAndDockerPane({
  hosts,
  preferredTunnelHostId,
  mode,
  compact = false,
  onExecDocker,
}: SshTunnelsAndDockerPaneProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);

  const tunnels = useRemoteStore((s) => s.tunnels);
  const dockerContainers = useRemoteStore((s) => s.dockerContainers);
  const loadingDocker = useRemoteStore((s) => s.loadingDocker);
  const loadDocker = useRemoteStore((s) => s.loadDocker);
  const acquireTunnel = useRemoteStore((s) => s.acquireTunnel);
  const releaseTunnel = useRemoteStore((s) => s.releaseTunnel);

  const tunnelCapableHosts = useMemo(
    () => hosts.filter((h) => h.role === 'server' || h.role === 'bastion'),
    [hosts],
  );

  const [tunnelHostId, setTunnelHostId] = useState('');
  const [tunnelRemoteHost, setTunnelRemoteHost] = useState('127.0.0.1');
  const [tunnelRemotePort, setTunnelRemotePort] = useState('5432');
  const [tunnelLocalPort, setTunnelLocalPort] = useState('');
  const [acquiringTunnel, setAcquiringTunnel] = useState(false);
  const [portConflictMsg, setPortConflictMsg] = useState<string | null>(null);

  useEffect(() => {
    if (preferredTunnelHostId && tunnelCapableHosts.some((h) => h.id === preferredTunnelHostId)) {
      setTunnelHostId(preferredTunnelHostId);
    } else if (!tunnelHostId && tunnelCapableHosts[0]) {
      setTunnelHostId(tunnelCapableHosts[0].id);
    }
  }, [preferredTunnelHostId, tunnelCapableHosts, tunnelHostId]);

  const startTunnelInternal = async (forceRandomLocalPort: boolean) => {
    const targetHostId = tunnelHostId || tunnelCapableHosts[0]?.id;
    const remotePortNum = Number.parseInt(tunnelRemotePort, 10);
    const localPortNum =
      !forceRandomLocalPort && tunnelLocalPort.trim() ? Number.parseInt(tunnelLocalPort, 10) : null;
    if (!targetHostId || !Number.isFinite(remotePortNum) || remotePortNum <= 0) return;
    setAcquiringTunnel(true);
    setPortConflictMsg(null);
    try {
      const info = await acquireTunnel({
        hostId: targetHostId,
        remoteHost: tunnelRemoteHost.trim() || '127.0.0.1',
        remotePort: remotePortNum,
        localPort: localPortNum && Number.isFinite(localPortNum) ? localPortNum : null,
      });
      showToast(
        t('remote.tunnelAcquiredToast', {
          local: info.localPort,
          remoteHost: info.remoteHost,
          remotePort: info.remotePort,
        }),
        'info',
      );
      setTunnelLocalPort('');
    } catch (err: unknown) {
      const msg = formatAppError(normalizeIpcError(err), t);
      if (localPortNum !== null) {
        setPortConflictMsg(msg);
      }
      showToast(msg, 'error');
    } finally {
      setAcquiringTunnel(false);
    }
  };

  const handleStartTunnel = async (e: React.FormEvent) => {
    e.preventDefault();
    await startTunnelInternal(false);
  };

  const showTunnels = mode === 'tunnels-only' || mode === 'combined';
  const showDocker = mode === 'docker-only' || mode === 'combined';

  return (
    <div className={compact ? 'space-y-3 p-2.5' : 'space-y-3.5 p-4'}>
      {showTunnels ? (
        <section className="space-y-2">
          <form
            onSubmit={(e) => void handleStartTunnel(e)}
            className={
              compact
                ? 'skin-card-section space-y-2 p-2.5'
                : 'skin-card-section grid grid-cols-1 items-end gap-2.5 p-3.5 sm:grid-cols-12'
            }
          >
            <div className={compact ? 'space-y-1' : 'space-y-1 sm:col-span-3'}>
              <span className="block text-[10.5px] text-secondary">
                {t('remote.tunnelHostLabel')}
              </span>
              <Select
                value={tunnelHostId}
                onChange={setTunnelHostId}
                options={tunnelCapableHosts.map((h) => ({ value: h.id, label: h.name }))}
                ariaLabel={t('remote.tunnelHostLabel')}
                className="w-full"
              />
            </div>
            <div className={compact ? 'grid grid-cols-2 gap-1.5' : 'contents'}>
              <label className={compact ? 'space-y-1' : 'space-y-1 sm:col-span-3'}>
                <span className="block text-[10.5px] text-secondary">
                  {t('remote.tunnelRemoteHostLabel')}
                </span>
                <input
                  type="text"
                  value={tunnelRemoteHost}
                  onChange={(e) => setTunnelRemoteHost(e.target.value)}
                  placeholder="127.0.0.1"
                  className="skin-input h-[28px] w-full px-2 font-mono text-[11px] text-primary placeholder:text-muted outline-none"
                />
              </label>
              <label className={compact ? 'space-y-1' : 'space-y-1 sm:col-span-2'}>
                <span className="block text-[10.5px] text-secondary">
                  {t('remote.tunnelRemotePortLabel')}
                </span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={tunnelRemotePort}
                  onChange={(e) => setTunnelRemotePort(e.target.value.replace(/[^\d]/g, ''))}
                  placeholder="5432"
                  className="skin-input h-[28px] w-full px-2 font-mono text-[11px] text-primary placeholder:text-muted outline-none tabular-nums-strict"
                />
              </label>
            </div>
            <div className={compact ? 'flex items-end gap-1.5' : 'contents'}>
              <label className={compact ? 'min-w-0 flex-1 space-y-1' : 'space-y-1 sm:col-span-2'}>
                <span className="block text-[10.5px] text-secondary">
                  {t('remote.tunnelLocalPortLabel')}
                </span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={tunnelLocalPort}
                  onChange={(e) => setTunnelLocalPort(e.target.value.replace(/[^\d]/g, ''))}
                  placeholder={t('remote.tunnelAutoPlaceholder')}
                  className="skin-input h-[28px] w-full px-2 font-mono text-[11px] text-primary placeholder:text-muted outline-none tabular-nums-strict"
                />
              </label>
              <button
                type="submit"
                disabled={acquiringTunnel || tunnelCapableHosts.length === 0}
                className={[
                  'skin-btn-primary h-[28px] shrink-0 cursor-pointer px-2.5 text-[11px] font-medium disabled:opacity-50',
                  compact ? '' : 'sm:col-span-2',
                ].join(' ')}
              >
                {t('remote.tunnelAcquireBtn')}
              </button>
            </div>
            {portConflictMsg ? (
              <div className="col-span-full flex items-center justify-between gap-2 rounded-skin-sm border border-subtle bg-status-modified/10 px-2.5 py-1.5 text-[11px]">
                <span className="truncate text-secondary">{portConflictMsg}</span>
                <button
                  type="button"
                  disabled={acquiringTunnel}
                  onClick={() => void startTunnelInternal(true)}
                  className="skin-btn-secondary h-[24px] shrink-0 cursor-pointer px-2 text-[10.5px] font-medium"
                >
                  {t('remote.tunnelRetryAutoPortBtn')}
                </button>
              </div>
            ) : null}
          </form>

          {tunnels.length === 0 ? (
            <div className="skin-card-section px-3 py-5 text-center text-[11.5px] text-muted">
              {t('remote.tunnelsEmpty')}
            </div>
          ) : (
            <div className="space-y-1.5">
              {tunnels.map((tun) => {
                const localAddr = `${tun.localHost}:${tun.localPort}`;
                return (
                  <div
                    key={tun.tunnelId}
                    className="skin-card-section flex items-center justify-between gap-2 px-3 py-2 text-[11.5px]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <SkinIcon
                          name="tunnel-link"
                          size={14}
                          packId={packId}
                          className="shrink-0 text-accent-alt"
                        />
                        <button
                          type="button"
                          data-tooltip={t('remote.copyTunnelAddrTip')}
                          onClick={() =>
                            void clipboardWriteText(localAddr).then(() =>
                              showToast(
                                t('remote.tunnelAddrCopiedToast', { addr: localAddr }),
                                'info',
                              ),
                            )
                          }
                          className="truncate font-mono text-primary hover:text-accent-alt"
                        >
                          {localAddr} → {tun.remoteHost}:{tun.remotePort}
                        </button>
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-muted">
                        <span>{t(`remote.tunnelStatus.${tun.status}`)}</span>
                        <span>·</span>
                        <span className="font-mono">
                          {t('remote.tunnelRefs', { count: tun.refCount })}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        void releaseTunnel(tun.tunnelId).then(() =>
                          showToast(t('remote.tunnelReleasedToast'), 'info'),
                        )
                      }
                      className="shrink-0 cursor-pointer rounded-skin-sm px-2 py-1 text-[10.5px] text-status-deleted hover:bg-hover"
                    >
                      {t('remote.tunnelReleaseBtn')}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ) : null}

      {showDocker ? (
        <section className="space-y-2">
          <div className="flex items-center justify-between px-0.5">
            <span className="text-[11px] font-semibold text-muted">{t('remote.tabDocker')}</span>
            <button
              type="button"
              disabled={loadingDocker}
              onClick={() => void loadDocker()}
              className="inline-flex cursor-pointer items-center gap-1 rounded-skin-sm px-2 py-0.5 text-[10.5px] text-secondary hover:bg-hover hover:text-primary disabled:opacity-50"
            >
              <SkinIcon
                name="resume-session"
                size={14}
                packId={packId}
                className={loadingDocker ? 'animate-spin' : undefined}
              />
              <span>{t('remote.dockerRefresh')}</span>
            </button>
          </div>
          {dockerContainers.length === 0 ? (
            <div className="skin-card-section px-3 py-5 text-center text-[11.5px] text-muted">
              {t('remote.dockerEmpty')}
            </div>
          ) : (
            <div className="space-y-1.5">
              {dockerContainers.map((ctr) => (
                <button
                  key={ctr.id}
                  type="button"
                  onClick={() => onExecDocker(ctr)}
                  className="skin-card-section skin-list-item flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <SkinIcon
                        name="docker-container"
                        size={14}
                        packId={packId}
                        className="shrink-0 text-accent-alt"
                      />
                      <span className="truncate font-display text-[12px] font-semibold text-primary">
                        {ctr.name}
                      </span>
                      <span className="rounded-[4px] bg-hover px-1 py-0.5 font-mono text-[9.5px] text-secondary">
                        {ctr.shortId}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[10.5px] text-muted">
                      {ctr.image} · {ctr.status}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
