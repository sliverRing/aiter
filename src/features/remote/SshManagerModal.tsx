import { useEffect, useState } from 'react';

import type { DockerContainerInfo, SshHostConfig } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { normalizeIpcError } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { usePresence } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { SshHostEditor } from './SshHostEditor';
import { resolveHostDisplayTarget } from './sshCommandParser';
import { type RemoteManagerTab, useRemoteStore } from './store';

export interface SshManagerModalProps {
  onConnectSsh: (host: SshHostConfig, mode: 'tab' | 'split-right') => void;
  onExecDocker: (container: DockerContainerInfo) => void;
}

function makeEmptyHost(): SshHostConfig {
  return {
    id: '',
    name: '',
    group: null,
    host: '',
    port: 22,
    username: 'root',
    authMethod: 'agent',
    privateKeyPath: null,
    secretRefId: null,
    jumpHostId: null,
    defaultRemoteDir: null,
    envTag: null,
    env: null,
    source: 'aiter',
  };
}

export function SshManagerModal({ onConnectSsh, onExecDocker }: SshManagerModalProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);

  const open = useRemoteStore((s) => s.managerOpen);
  const activeTab = useRemoteStore((s) => s.activeTab);
  const hosts = useRemoteStore((s) => s.hosts);
  const dockerContainers = useRemoteStore((s) => s.dockerContainers);
  const loadingDocker = useRemoteStore((s) => s.loadingDocker);
  const tunnels = useRemoteStore((s) => s.tunnels);
  const testingHostId = useRemoteStore((s) => s.testingHostId);
  const testResults = useRemoteStore((s) => s.testResults);
  const setManagerOpen = useRemoteStore((s) => s.setManagerOpen);
  const setActiveTab = useRemoteStore((s) => s.setActiveTab);
  const deleteHost = useRemoteStore((s) => s.deleteHost);
  const testHost = useRemoteStore((s) => s.testHost);
  const loadDocker = useRemoteStore((s) => s.loadDocker);
  const acquireTunnel = useRemoteStore((s) => s.acquireTunnel);
  const releaseTunnel = useRemoteStore((s) => s.releaseTunnel);
  const openSftpWindow = useRemoteStore((s) => s.openSftpWindow);

  const [editingHost, setEditingHost] = useState<SshHostConfig | null>(null);
  const [tunnelHostId, setTunnelHostId] = useState('');
  const [tunnelRemoteHost, setTunnelRemoteHost] = useState('127.0.0.1');
  const [tunnelRemotePort, setTunnelRemotePort] = useState('5432');
  const [tunnelLocalPort, setTunnelLocalPort] = useState('');
  const [acquiringTunnel, setAcquiringTunnel] = useState(false);

  useEffect(() => {
    if (!open) {
      setEditingHost(null);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (editingHost) setEditingHost(null);
        else setManagerOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, editingHost, setManagerOpen]);

  useEffect(() => {
    if (!tunnelHostId && hosts[0]) {
      setTunnelHostId(hosts[0].id);
    }
  }, [hosts, tunnelHostId]);

  const { mounted, phase } = usePresence(open, 150);
  if (!mounted) return null;

  const close = () => setManagerOpen(false);

  const handleTest = async (host: SshHostConfig) => {
    try {
      const res = await testHost(host.id);
      showToast(
        res.ok
          ? t('remote.testOkToast', { ms: Number(res.latencyMs), msg: res.message })
          : t('remote.testFailToast', { msg: res.message }),
        res.ok ? 'info' : 'error',
      );
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const handleDelete = async (host: SshHostConfig) => {
    try {
      await deleteHost(host.id);
      showToast(t('remote.hostDeletedToast', { name: host.name }), 'info');
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const handleOpenSftp = async (host: SshHostConfig) => {
    try {
      await openSftpWindow(host.id, host.defaultRemoteDir);
      close();
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const handleStartTunnel = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetHostId = tunnelHostId || hosts[0]?.id;
    const remotePortNum = Number.parseInt(tunnelRemotePort, 10);
    const localPortNum = tunnelLocalPort.trim() ? Number.parseInt(tunnelLocalPort, 10) : null;
    if (!targetHostId || !Number.isFinite(remotePortNum) || remotePortNum <= 0) return;
    setAcquiringTunnel(true);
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
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    } finally {
      setAcquiringTunnel(false);
    }
  };

  const tabs: Array<{ id: RemoteManagerTab; label: string; badge?: number }> = [
    { id: 'hosts', label: t('remote.tabHosts'), badge: hosts.length },
    { id: 'tunnels', label: t('remote.tabTunnels'), badge: tunnels.length },
    { id: 'docker', label: t('remote.tabDocker'), badge: dockerContainers.length },
  ];

  return (
    <div
      data-phase={phase}
      className="overlay-backdrop fixed inset-0 z-50 flex items-center justify-center bg-app/55 px-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        data-phase={phase}
        className="overlay-sheet glass-surface skin-modal flex h-[560px] max-h-[84vh] w-[760px] max-w-[94vw] flex-col overflow-hidden rounded-skin-md"
      >
        <div className="flex items-center justify-between gap-3 border-b border-subtle px-4 py-3 select-none">
          <div className="flex items-center gap-2 font-display text-[13px] font-semibold text-primary">
            <SkinIcon name="remote-server" size={16} packId={packId} className="text-accent-alt" />
            <span>{t('remote.title')}</span>
          </div>
          <div className="flex items-center gap-1 rounded-skin-sm bg-terminal p-0.5 text-[11px]">
            {tabs.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setEditingHost(null);
                  setActiveTab(item.id);
                }}
                className={[
                  'inline-flex cursor-pointer items-center gap-1.5 rounded-[5px] px-2.5 py-1 transition-colors',
                  activeTab === item.id
                    ? 'bg-active font-medium text-primary'
                    : 'text-secondary hover:text-primary',
                ].join(' ')}
              >
                <span>{item.label}</span>
                {item.badge !== undefined && item.badge > 0 ? (
                  <span className="rounded-full bg-surface/80 px-1.5 text-[10px] tabular-nums-strict">
                    {item.badge}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            {activeTab === 'hosts' && !editingHost ? (
              <button
                type="button"
                onClick={() => setEditingHost(makeEmptyHost())}
                className="skin-btn-primary inline-flex cursor-pointer items-center gap-1 px-2.5 py-1 text-[11px] font-medium"
              >
                <SkinIcon name="plus" size={14} packId={packId} />
                <span>{t('remote.newHostBtn')}</span>
              </button>
            ) : null}
            <button
              type="button"
              aria-label={t('common.close')}
              data-tooltip={t('common.close')}
              data-tooltip-keys="Esc"
              onClick={close}
              className="inline-flex cursor-pointer items-center justify-center rounded-skin-sm p-1 text-muted hover:bg-hover hover:text-primary"
            >
              <SkinIcon name="close" size={14} packId={packId} />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {activeTab === 'hosts' && editingHost ? (
            <SshHostEditor
              initial={editingHost}
              allHosts={hosts}
              onSaved={() => setEditingHost(null)}
              onCancel={() => setEditingHost(null)}
            />
          ) : activeTab === 'hosts' ? (
            <div className="space-y-1.5 p-3">
              {hosts.length === 0 ? (
                <div className="px-4 py-12 text-center text-[12px] text-muted">
                  {t('remote.hostsEmpty')}
                </div>
              ) : (
                hosts.map((item) => {
                  const isReadOnly = item.source === 'ssh-config';
                  const testRes = testResults[item.id];
                  const isTesting = testingHostId === item.id;
                  return (
                    <div
                      key={item.id}
                      className="skin-list-item flex flex-wrap items-center justify-between gap-2 rounded-skin-md border border-subtle/60 bg-surface/55 px-3 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <SkinIcon
                            name="remote-server"
                            size={14}
                            packId={packId}
                            className="shrink-0 text-accent-alt"
                          />
                          <span className="truncate font-display text-[13px] font-semibold text-primary">
                            {item.name}
                          </span>
                          {item.envTag ? (
                            <span
                              className={[
                                'rounded-[4px] px-1.5 py-0.5 font-mono text-[10px] font-semibold',
                                item.envTag === 'prod'
                                  ? 'bg-status-deleted/15 text-status-deleted'
                                  : item.envTag === 'staging'
                                    ? 'bg-status-modified/15 text-status-modified'
                                    : 'bg-status-added/15 text-status-added',
                              ].join(' ')}
                            >
                              {item.envTag.toUpperCase()}
                            </span>
                          ) : null}
                          {isReadOnly ? (
                            <span className="rounded-[4px] bg-hover px-1.5 py-0.5 text-[10px] text-muted">
                              {t('remote.readOnlySshConfigBadge')}
                            </span>
                          ) : item.group ? (
                            <span className="rounded-[4px] bg-hover px-1.5 py-0.5 text-[10px] text-secondary">
                              {item.group}
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted">
                          <span className="truncate">{resolveHostDisplayTarget(item)}</span>
                          {item.defaultRemoteDir ? <span>· {item.defaultRemoteDir}</span> : null}
                          {testRes ? (
                            <span
                              className={testRes.ok ? 'text-status-added' : 'text-status-deleted'}
                            >
                              · {testRes.ok ? `${testRes.latencyMs}ms` : testRes.message}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            onConnectSsh(item, 'tab');
                            close();
                          }}
                          className="skin-btn-primary cursor-pointer px-2.5 py-1 text-[11px] font-medium"
                        >
                          {t('remote.connectTabBtn')}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onConnectSsh(item, 'split-right');
                            close();
                          }}
                          className="glass-pill cursor-pointer rounded-skin-sm px-2 py-1 text-[11px] text-secondary hover:text-primary"
                        >
                          {t('remote.connectSplitBtn')}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleOpenSftp(item)}
                          className="glass-pill cursor-pointer rounded-skin-sm px-2 py-1 text-[11px] text-accent-alt hover:text-primary"
                        >
                          {t('remote.openSftpBtn')}
                        </button>
                        <button
                          type="button"
                          disabled={isTesting}
                          onClick={() => void handleTest(item)}
                          className="glass-pill cursor-pointer rounded-skin-sm px-2 py-1 text-[11px] text-secondary hover:text-primary disabled:opacity-50"
                        >
                          {isTesting ? t('remote.testingBtn') : t('remote.testBtn')}
                        </button>
                        {!isReadOnly ? (
                          <>
                            <button
                              type="button"
                              onClick={() => setEditingHost(item)}
                              className="cursor-pointer rounded-skin-sm px-2 py-1 text-[11px] text-secondary hover:bg-hover hover:text-primary"
                            >
                              {t('remote.editBtn')}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDelete(item)}
                              className="cursor-pointer rounded-skin-sm px-2 py-1 text-[11px] text-status-deleted hover:bg-hover"
                            >
                              {t('remote.deleteBtn')}
                            </button>
                          </>
                        ) : null}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          ) : activeTab === 'tunnels' ? (
            <div className="space-y-4 p-4">
              <form
                onSubmit={(e) => void handleStartTunnel(e)}
                className="grid grid-cols-1 gap-2 rounded-skin-md border border-subtle bg-terminal/55 p-3 sm:grid-cols-4"
              >
                <select
                  value={tunnelHostId}
                  onChange={(e) => setTunnelHostId(e.target.value)}
                  className="skin-input px-2 py-1.5 text-[11px] text-primary outline-none"
                >
                  {hosts.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={tunnelRemoteHost}
                  onChange={(e) => setTunnelRemoteHost(e.target.value)}
                  placeholder={t('remote.tunnelRemoteHostLabel')}
                  className="skin-input px-2 py-1.5 font-mono text-[11px] text-primary outline-none"
                />
                <div className="flex gap-1.5">
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={tunnelRemotePort}
                    onChange={(e) => setTunnelRemotePort(e.target.value)}
                    placeholder={t('remote.tunnelRemotePortLabel')}
                    className="skin-input w-1/2 px-2 py-1.5 font-mono text-[11px] text-primary outline-none"
                  />
                  <input
                    type="number"
                    min={0}
                    max={65535}
                    value={tunnelLocalPort}
                    onChange={(e) => setTunnelLocalPort(e.target.value)}
                    placeholder={t('remote.tunnelLocalPortLabel')}
                    className="skin-input w-1/2 px-2 py-1.5 font-mono text-[11px] text-primary outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={acquiringTunnel || hosts.length === 0}
                  className="skin-btn-primary cursor-pointer px-2.5 py-1.5 text-[11px] font-medium disabled:opacity-50"
                >
                  {t('remote.tunnelAcquireBtn')}
                </button>
              </form>

              {tunnels.length === 0 ? (
                <div className="px-4 py-10 text-center text-[12px] text-muted">
                  {t('remote.tunnelsEmpty')}
                </div>
              ) : (
                <div className="space-y-1.5">
                  {tunnels.map((tun) => (
                    <div
                      key={tun.tunnelId}
                      className="flex items-center justify-between gap-3 rounded-skin-md border border-subtle/60 bg-surface/55 px-3 py-2 text-[12px]"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <SkinIcon
                          name="tunnel-link"
                          size={14}
                          packId={packId}
                          className="shrink-0 text-accent-alt"
                        />
                        <span className="truncate font-mono text-primary">
                          {tun.localHost}:{tun.localPort} → {tun.remoteHost}:{tun.remotePort}
                        </span>
                        <span className="rounded-[4px] bg-hover px-1.5 py-0.5 text-[10px] text-secondary">
                          {t(`remote.tunnelStatus.${tun.status}`)}
                        </span>
                        <span className="rounded-[4px] bg-hover px-1.5 py-0.5 font-mono text-[10px] text-muted">
                          {t('remote.tunnelRefs', { count: tun.refCount })}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          void releaseTunnel(tun.tunnelId).then(() =>
                            showToast(t('remote.tunnelReleasedToast'), 'info'),
                          )
                        }
                        className="cursor-pointer rounded-skin-sm px-2 py-1 text-[11px] text-status-deleted hover:bg-hover"
                      >
                        {t('remote.tunnelReleaseBtn')}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2 p-3">
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={loadingDocker}
                  onClick={() => void loadDocker()}
                  className="glass-pill inline-flex cursor-pointer items-center gap-1 rounded-skin-sm px-2.5 py-1 text-[11px] text-secondary hover:text-primary"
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
                <div className="px-4 py-10 text-center text-[12px] text-muted">
                  {t('remote.dockerEmpty')}
                </div>
              ) : (
                dockerContainers.map((ctr) => (
                  <div
                    key={ctr.id}
                    className="skin-list-item flex items-center justify-between gap-2 rounded-skin-md border border-subtle/60 bg-surface/55 px-3 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <SkinIcon
                          name="docker-container"
                          size={14}
                          packId={packId}
                          className="shrink-0 text-accent-alt"
                        />
                        <span className="truncate font-display text-[13px] font-semibold text-primary">
                          {ctr.name}
                        </span>
                        <span className="rounded-[4px] bg-hover px-1.5 py-0.5 font-mono text-[10px] text-secondary">
                          {ctr.shortId}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-muted">
                        {ctr.image} · {ctr.status}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onExecDocker(ctr);
                        close();
                      }}
                      className="skin-btn-primary shrink-0 cursor-pointer px-2.5 py-1 text-[11px] font-medium"
                    >
                      {t('remote.dockerExecBtn')}
                    </button>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
