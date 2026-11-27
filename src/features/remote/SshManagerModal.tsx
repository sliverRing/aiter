import { useEffect, useId, useMemo, useState } from 'react';

import type { DockerContainerInfo, SshHostConfig } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { normalizeIpcError } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { ModalShell, SegmentedControl, Select, usePresence } from '@/design-system/primitives';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { SshHostEditor, type SshHostEditorState } from './SshHostEditor';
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

  const editorFormId = useId();
  const [editingHost, setEditingHost] = useState<SshHostConfig | null>(null);
  const [editorState, setEditorState] = useState<SshHostEditorState>({
    canSubmit: false,
    saving: false,
  });
  const [hostFilter, setHostFilter] = useState('');
  const [tunnelHostId, setTunnelHostId] = useState('');
  const [tunnelRemoteHost, setTunnelRemoteHost] = useState('127.0.0.1');
  const [tunnelRemotePort, setTunnelRemotePort] = useState('5432');
  const [tunnelLocalPort, setTunnelLocalPort] = useState('');
  const [acquiringTunnel, setAcquiringTunnel] = useState(false);

  const filteredHosts = useMemo(() => {
    const q = hostFilter.trim().toLowerCase();
    if (!q) return hosts;
    return hosts.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.host.toLowerCase().includes(q) ||
        (item.group ?? '').toLowerCase().includes(q) ||
        item.username.toLowerCase().includes(q),
    );
  }, [hostFilter, hosts]);

  useEffect(() => {
    if (!open) {
      setEditingHost(null);
      setHostFilter('');
    }
  }, [open]);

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
      const detail = res.serverBanner === 'Git SSH' ? t('remote.gitSshAuthBadge') : res.message;
      showToast(
        res.ok
          ? t('remote.testOkToast', { ms: Number(res.latencyMs), msg: detail })
          : t('remote.testFailToast', { msg: detail }),
        res.ok ? 'info' : 'error',
      );
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const handleDelete = (host: SshHostConfig) => {
    useWorkspaceStore.getState().requestConfirm({
      title: t('confirm.closeTitle'),
      body: `${t('remote.deleteBtn')}: ${host.name}`,
      confirmLabel: t('remote.deleteBtn'),
      onConfirm: () => {
        void deleteHost(host.id).then(
          () => showToast(t('remote.hostDeletedToast', { name: host.name }), 'info'),
          (err: unknown) => showToast(formatAppError(normalizeIpcError(err), t), 'error'),
        );
      },
    });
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

  const isEditing = Boolean(editingHost);
  const editingExistingHost = editingHost?.id ? editingHost : null;

  const editorFooter = isEditing ? (
    <>
      <div className="flex items-center gap-2">
        {editingExistingHost ? (
          <>
            <button
              type="button"
              disabled={testingHostId === editingExistingHost.id}
              onClick={() => void handleTest(editingExistingHost)}
              className="skin-btn-secondary h-[30px] cursor-pointer px-3 text-[11.5px] font-medium disabled:opacity-50"
            >
              {testingHostId === editingExistingHost.id
                ? t('remote.testingBtn')
                : t('remote.testBtn')}
            </button>
            <button
              type="button"
              onClick={() => {
                handleDelete(editingExistingHost);
                setEditingHost(null);
              }}
              className="skin-btn-danger h-[30px] cursor-pointer px-2.5 text-[11.5px]"
            >
              {t('remote.deleteBtn')}
            </button>
          </>
        ) : null}
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setEditingHost(null)}
          className="skin-btn-secondary h-[30px] cursor-pointer px-3 text-[11.5px]"
        >
          {t('confirm.cancel')}
        </button>
        <button
          type="submit"
          form={editorFormId}
          disabled={!editorState.canSubmit || editorState.saving}
          className="skin-btn-primary h-[30px] cursor-pointer px-4 text-[11.5px] font-medium disabled:opacity-50"
        >
          {editorState.saving ? t('remote.savingBtn') : t('remote.saveBtn')}
        </button>
      </div>
    </>
  ) : undefined;

  return (
    <ModalShell
      open
      onClose={() => {
        if (editingHost) setEditingHost(null);
        else close();
      }}
      phase={phase}
      maxWidthClassName="max-w-[740px]"
      sheetClassName="h-[540px] max-h-[86vh]"
      headerIcon={
        <SkinIcon name="remote-server" size={16} packId={packId} className="text-accent-alt" />
      }
      title={
        editingHost
          ? editingHost.id
            ? t('remote.editHostTitle')
            : t('remote.newHostTitle')
          : t('remote.title')
      }
      headerExtra={
        <SegmentedControl
          value={activeTab}
          onChange={(next) => {
            setEditingHost(null);
            setActiveTab(next);
          }}
          ariaLabel={t('remote.title')}
          options={tabs.map((item) => ({
            id: item.id,
            label: item.label,
            badge:
              item.badge !== undefined && item.badge > 0 ? (
                <span className="rounded-full bg-current/15 px-1.5 text-[10px] text-current tabular-nums-strict">
                  {item.badge}
                </span>
              ) : undefined,
          }))}
        />
      }
      footer={editorFooter}
    >
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div
          key={editingHost ? `edit:${editingHost.id || 'new'}` : activeTab}
          className="panel-content-enter"
        >
          {activeTab === 'hosts' && editingHost ? (
            <SshHostEditor
              formId={editorFormId}
              initial={editingHost}
              allHosts={hosts}
              onSaved={() => setEditingHost(null)}
              onStateChange={setEditorState}
            />
          ) : activeTab === 'hosts' ? (
            <div className="space-y-2.5 p-4">
              <div className="flex items-center gap-2">
                <div className="skin-input flex h-[30px] min-w-0 flex-1 items-center gap-2 px-2.5">
                  <SkinIcon
                    name="search"
                    size={14}
                    packId={packId}
                    className="shrink-0 text-muted"
                  />
                  <input
                    type="text"
                    value={hostFilter}
                    onChange={(e) => setHostFilter(e.target.value)}
                    placeholder={t('remote.filterHostsPlaceholder')}
                    className="min-w-0 flex-1 bg-transparent text-[12px] text-primary placeholder:text-muted outline-none"
                  />
                  {hostFilter ? (
                    <button
                      type="button"
                      onClick={() => setHostFilter('')}
                      aria-label={t('common.close')}
                      className="cursor-pointer rounded-skin-sm p-0.5 text-muted hover:text-primary"
                    >
                      <SkinIcon name="close" size={14} packId={packId} />
                    </button>
                  ) : null}
                </div>
                <button
                  type="button"
                  data-ssh-new-host-btn="true"
                  onClick={() => setEditingHost(makeEmptyHost())}
                  className="skin-btn-primary inline-flex h-[30px] shrink-0 cursor-pointer items-center gap-1.5 px-3 text-[11.5px] font-medium"
                >
                  <SkinIcon name="plus" size={14} packId={packId} />
                  <span>{t('remote.newHostBtn')}</span>
                </button>
              </div>

              {filteredHosts.length === 0 ? (
                <div className="skin-card-section px-4 py-12 text-center text-[12px] text-muted">
                  {t('remote.hostsEmpty')}
                </div>
              ) : (
                filteredHosts.map((item) => {
                  const isReadOnly = item.source === 'ssh-config';
                  const testRes = testResults[item.id];
                  const isTesting = testingHostId === item.id;
                  const isGitSshOk = Boolean(testRes?.ok && testRes.serverBanner === 'Git SSH');
                  const testTooltip = testRes
                    ? isGitSshOk
                      ? `${testRes.latencyMs}ms · ${t('remote.gitSshAuthBadge')}`
                      : testRes.ok
                        ? `${testRes.latencyMs}ms · ${testRes.message}`
                        : testRes.message
                    : undefined;
                  return (
                    <div
                      key={item.id}
                      data-ssh-host-card={item.id}
                      className="skin-card-section skin-list-item flex items-center justify-between gap-3 px-3.5 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-1.5">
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
                                'shrink-0 rounded-[4px] px-1.5 py-0.5 font-mono text-[10px] font-semibold',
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
                            <span className="shrink-0 rounded-[4px] bg-hover px-1.5 py-0.5 text-[10px] text-muted">
                              {t('remote.readOnlySshConfigBadge')}
                            </span>
                          ) : item.group ? (
                            <span className="max-w-[120px] shrink-0 truncate rounded-[4px] bg-hover px-1.5 py-0.5 text-[10px] text-secondary">
                              {item.group}
                            </span>
                          ) : null}
                          {testRes ? (
                            <span
                              data-ssh-test-badge={testRes.ok ? 'ok' : 'error'}
                              data-tooltip={testTooltip}
                              className={[
                                'inline-flex max-w-[168px] shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium tabular-nums-strict',
                                testRes.ok
                                  ? 'bg-status-added/15 font-mono text-status-added'
                                  : 'bg-status-deleted/15 text-status-deleted',
                              ].join(' ')}
                            >
                              <span
                                className={[
                                  'h-1.5 w-1.5 shrink-0 rounded-full',
                                  testRes.ok ? 'bg-status-added' : 'bg-status-deleted',
                                ].join(' ')}
                              />
                              <span className="truncate">
                                {testRes.ok
                                  ? isGitSshOk
                                    ? `${testRes.latencyMs}ms · Git SSH`
                                    : `${testRes.latencyMs}ms`
                                  : t('remote.testFailedBadge')}
                              </span>
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 font-mono text-[11px] text-muted">
                          <span className="min-w-0 truncate">{resolveHostDisplayTarget(item)}</span>
                          {item.defaultRemoteDir ? (
                            <span className="max-w-[180px] shrink-0 truncate">
                              · {item.defaultRemoteDir}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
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
            <div className="space-y-3.5 p-4">
              <form
                onSubmit={(e) => void handleStartTunnel(e)}
                className="skin-card-section grid grid-cols-1 items-end gap-2.5 p-3.5 sm:grid-cols-12"
              >
                <div className="space-y-1 sm:col-span-3">
                  <span className="block text-[11px] text-secondary">
                    {t('remote.tunnelHostLabel')}
                  </span>
                  <Select
                    value={tunnelHostId}
                    onChange={setTunnelHostId}
                    options={hosts.map((h) => ({ value: h.id, label: h.name }))}
                    ariaLabel={t('remote.tunnelHostLabel')}
                    className="w-full"
                  />
                </div>
                <label className="space-y-1 sm:col-span-3">
                  <span className="block text-[11px] text-secondary">
                    {t('remote.tunnelRemoteHostLabel')}
                  </span>
                  <input
                    type="text"
                    value={tunnelRemoteHost}
                    onChange={(e) => setTunnelRemoteHost(e.target.value)}
                    placeholder="127.0.0.1"
                    className="skin-input h-[30px] w-full px-2.5 font-mono text-[11.5px] text-primary placeholder:text-muted outline-none"
                  />
                </label>
                <label className="space-y-1 sm:col-span-2">
                  <span className="block text-[11px] text-secondary">
                    {t('remote.tunnelRemotePortLabel')}
                  </span>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={tunnelRemotePort}
                    onChange={(e) => setTunnelRemotePort(e.target.value.replace(/[^\d]/g, ''))}
                    placeholder="5432"
                    className="skin-input h-[30px] w-full px-2.5 font-mono text-[11.5px] text-primary placeholder:text-muted outline-none tabular-nums-strict"
                  />
                </label>
                <label className="space-y-1 sm:col-span-2">
                  <span className="block text-[11px] text-secondary">
                    {t('remote.tunnelLocalPortLabel')}
                  </span>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={tunnelLocalPort}
                    onChange={(e) => setTunnelLocalPort(e.target.value.replace(/[^\d]/g, ''))}
                    placeholder={t('remote.tunnelAutoPlaceholder')}
                    className="skin-input h-[30px] w-full px-2.5 font-mono text-[11.5px] text-primary placeholder:text-muted outline-none tabular-nums-strict"
                  />
                </label>
                <button
                  type="submit"
                  disabled={acquiringTunnel || hosts.length === 0}
                  className="skin-btn-primary h-[30px] cursor-pointer px-2.5 text-[11.5px] font-medium disabled:opacity-50 sm:col-span-2"
                >
                  {t('remote.tunnelAcquireBtn')}
                </button>
              </form>

              {tunnels.length === 0 ? (
                <div className="skin-card-section px-4 py-10 text-center text-[12px] text-muted">
                  {t('remote.tunnelsEmpty')}
                </div>
              ) : (
                <div className="space-y-2">
                  {tunnels.map((tun) => (
                    <div
                      key={tun.tunnelId}
                      className="skin-card-section flex items-center justify-between gap-3 px-3.5 py-2.5 text-[12px]"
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
            <div className="space-y-2.5 p-4">
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={loadingDocker}
                  onClick={() => void loadDocker()}
                  className="skin-btn-secondary inline-flex h-[30px] cursor-pointer items-center gap-1.5 px-3 text-[11.5px] font-medium disabled:opacity-50"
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
                <div className="skin-card-section px-4 py-10 text-center text-[12px] text-muted">
                  {t('remote.dockerEmpty')}
                </div>
              ) : (
                dockerContainers.map((ctr) => (
                  <div
                    key={ctr.id}
                    className="skin-card-section flex items-center justify-between gap-2 px-3 py-2 transition-colors hover:bg-hover"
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
    </ModalShell>
  );
}
