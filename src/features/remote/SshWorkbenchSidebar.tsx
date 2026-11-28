import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type { DockerContainerInfo, SshHostConfig } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { normalizeIpcError } from '@/core/ipc';
import type { SshSplitRightGuard } from '@/core/sftpVirtualRoot';
import { isImeComposing } from '@/core/shortcuts/ime';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { AdaptiveTabBar, Select, useResizeDrag } from '@/design-system/primitives';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { SshHostRow } from './SshHostRow';
import { SshTunnelsAndDockerPane } from './SshTunnelsAndDockerPane';
import { resolveAndSavePastedSshCommand } from './sshCommandParser';
import { type SshWorkbenchSidebarTab, useRemoteStore } from './store';

export interface SshWorkbenchSidebarProps {
  splitRightGuard: SshSplitRightGuard;
  activeSessionCounts: Readonly<Record<string, number>>;
  sftpTreeSlot: ReactNode;
  onConnectSsh: (host: SshHostConfig, mode: 'tab' | 'split-right') => void;
  onSelectSftpHost: (hostId: string, lockManual?: boolean) => void;
  onUploadSftpFiles: (hostId: string) => void;
  onEditHost: (host: SshHostConfig | null) => void;
  onExecDocker: (container: DockerContainerInfo) => void;
}

export function SshWorkbenchSidebar({
  splitRightGuard,
  activeSessionCounts,
  sftpTreeSlot,
  onConnectSsh,
  onSelectSftpHost,
  onUploadSftpFiles,
  onEditHost,
  onExecDocker,
}: SshWorkbenchSidebarProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);
  const trackResize = useResizeDrag();

  const sidebarWidth = useWorkspaceStore((s) => s.sidebarWidth);
  const sidebarCollapsed = useWorkspaceStore((s) => s.sidebarCollapsed);
  const sidebarResizing = useWorkspaceStore((s) => s.sidebarResizing);
  const setSidebarWidth = useWorkspaceStore((s) => s.setSidebarWidth);
  const setSidebarResizing = useWorkspaceStore((s) => s.setSidebarResizing);
  const followTerminalCwd = useWorkspaceStore((s) => s.followTerminalCwd);
  const toggleFollowTerminalCwd = useWorkspaceStore((s) => s.toggleFollowTerminalCwd);

  const workbenchTab = useRemoteStore((s) => s.workbenchTab);
  const setWorkbenchTab = useRemoteStore((s) => s.setWorkbenchTab);
  const focusNonce = useRemoteStore((s) => s.workbenchSearchFocusNonce);
  const sftpBinding = useRemoteStore((s) => s.workbenchSftpBinding);
  const hosts = useRemoteStore((s) => s.hosts);
  const tunnels = useRemoteStore((s) => s.tunnels);
  const testingHostId = useRemoteStore((s) => s.testingHostId);
  const testResults = useRemoteStore((s) => s.testResults);
  const lockedSftpHostId = useRemoteStore((s) => s.workbenchSftpLockedHostId);
  const saveHost = useRemoteStore((s) => s.saveHost);
  const deleteHost = useRemoteStore((s) => s.deleteHost);
  const testHost = useRemoteStore((s) => s.testHost);
  const openSftpWindow = useRemoteStore((s) => s.openSftpWindow);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [queryOrPaste, setQueryOrPaste] = useState('');
  const [gitFoldOpen, setGitFoldOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [preferredTunnelHostId, setPreferredTunnelHostId] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (focusNonce > 0) {
      searchInputRef.current?.focus();
    }
  }, [focusNonce]);

  const { serverHosts, gitHosts, sftpCapableHosts } = useMemo(() => {
    const q = queryOrPaste.trim().toLowerCase();
    const isPasteCmd = q.startsWith('ssh ');
    const matchFn = (h: SshHostConfig) =>
      !q ||
      isPasteCmd ||
      h.name.toLowerCase().includes(q) ||
      h.host.toLowerCase().includes(q) ||
      (h.group ?? '').toLowerCase().includes(q) ||
      h.username.toLowerCase().includes(q);
    return {
      serverHosts: hosts.filter((h) => h.role !== 'git-identity' && matchFn(h)),
      gitHosts: hosts.filter((h) => h.role === 'git-identity' && matchFn(h)),
      sftpCapableHosts: hosts.filter((h) => h.role === 'server' || h.role === 'sftp-only'),
    };
  }, [hosts, queryOrPaste]);

  const totalServerAssetCount = useMemo(
    () => hosts.filter((h) => h.role !== 'git-identity').length,
    [hosts],
  );

  const tunnelCountsByHost = useMemo(() => {
    const map: Record<string, number> = {};
    for (const tun of tunnels) {
      if (tun.status === 'active' || tun.status === 'connecting') {
        map[tun.hostId] = (map[tun.hostId] ?? 0) + 1;
      }
    }
    return map;
  }, [tunnels]);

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

  const handleDeleteHost = (host: SshHostConfig) => {
    useWorkspaceStore.getState().requestConfirm({
      title: t('remote.deleteConfirmTitle'),
      body: t('remote.deleteConfirmBody', { name: host.name }),
      confirmLabel: t('remote.deleteBtn'),
      onConfirm: () => {
        void deleteHost(host.id).then(
          () => showToast(t('remote.hostDeletedToast', { name: host.name }), 'info'),
          (err: unknown) => showToast(formatAppError(normalizeIpcError(err), t), 'error'),
        );
      },
    });
  };

  const groupedServerHosts = useMemo(() => {
    const hasNamedGroups = serverHosts.some((h) => Boolean(h.group?.trim()));
    if (!hasNamedGroups) {
      return [{ key: '', label: '', items: serverHosts }];
    }
    const buckets = new Map<string, SshHostConfig[]>();
    for (const h of serverHosts) {
      const g = h.group?.trim() ?? '';
      const arr = buckets.get(g) ?? [];
      arr.push(h);
      buckets.set(g, arr);
    }
    return [...buckets.entries()].map(([key, items]) => ({
      key: key || '__ungrouped__',
      label: key || t('remote.tunnelUngroupedTitle'),
      items,
    }));
  }, [serverHosts, t]);

  const handleEnterInput = async () => {
    const raw = queryOrPaste.trim();
    if (!raw) return;
    if (!raw.toLowerCase().startsWith('ssh ') && serverHosts.length === 1 && serverHosts[0]) {
      const target = serverHosts[0];
      if (target.role === 'sftp-only') {
        onSelectSftpHost(target.id, true);
        setWorkbenchTab('sftp');
      } else {
        onConnectSsh(target, 'tab');
      }
      return;
    }
    if (!raw.toLowerCase().startsWith('ssh ') && !raw.includes('@')) return;
    try {
      const target = await resolveAndSavePastedSshCommand(raw, hosts, saveHost);
      if (!target) return;
      setQueryOrPaste('');
      if (target.role === 'git-identity') {
        await handleTest(target);
      } else if (target.role === 'sftp-only') {
        onSelectSftpHost(target.id, true);
        setWorkbenchTab('sftp');
      } else {
        onConnectSsh(target, 'tab');
      }
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const startResize = (e: ReactMouseEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const initialW = sidebarWidth;
    let latestW = initialW;
    setSidebarResizing(true);
    trackResize(
      'col-resize',
      (moveEvt) => {
        latestW = initialW + (moveEvt.clientX - startX);
        setSidebarWidth(latestW, false);
      },
      () => {
        setSidebarResizing(false);
        setSidebarWidth(latestW, true);
      },
    );
  };

  return (
    <div
      data-ssh-workbench-sidebar="true"
      data-collapsed={sidebarCollapsed ? 'true' : 'false'}
      data-resizing={sidebarResizing ? 'true' : 'false'}
      aria-hidden={sidebarCollapsed}
      style={{ width: sidebarCollapsed ? '0px' : `${sidebarWidth}px` }}
      className="sidebar-shell relative flex h-full shrink-0"
    >
      <div className="h-full w-full overflow-hidden">
        <aside
          data-focus-scope="sidebar"
          style={{ minWidth: `${sidebarWidth}px` }}
          className="panel-island flex h-full w-full flex-col overflow-hidden rounded-skin-md bg-sidebar select-none"
        >
          <div className="flex h-pane-header shrink-0 items-center justify-between px-2.5">
            <div className="flex min-w-0 items-center gap-1.5 font-display text-[11.5px] font-semibold text-primary">
              <SkinIcon
                name="remote-server"
                size={14}
                packId={packId}
                className="shrink-0 text-accent-alt"
              />
              <span className="truncate">{t('titlebar.sshWorkbenchTitle')}</span>
              {totalServerAssetCount > 0 ? (
                <span className="rounded-full bg-hover px-1.5 text-[10px] font-medium text-muted tabular-nums-strict">
                  {totalServerAssetCount}
                </span>
              ) : null}
            </div>
            <button
              type="button"
              aria-label={t('remote.newHostBtn')}
              data-tooltip={t('remote.newHostBtn')}
              onClick={() => onEditHost(null)}
              className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
            >
              <SkinIcon name="plus" size={14} packId={packId} />
            </button>
          </div>

          <div className="shrink-0 px-2 pb-1.5">
            <AdaptiveTabBar
              value={workbenchTab}
              packId={packId}
              ariaLabel={t('titlebar.sshWorkbenchTitle')}
              onChange={(next) => setWorkbenchTab(next as SshWorkbenchSidebarTab)}
              tabs={[
                {
                  id: 'hosts',
                  icon: 'remote-server',
                  label: t('remote.workbenchTabHosts'),
                },
                {
                  id: 'sftp',
                  icon: 'folder-open',
                  label: t('remote.workbenchTabSftp'),
                },
                {
                  id: 'net',
                  icon: 'tunnel-link',
                  label: t('remote.workbenchTabNet'),
                  tooltip:
                    tunnels.length > 0
                      ? `${t('remote.workbenchTabNet')} (${tunnels.length})`
                      : t('remote.workbenchTabNet'),
                  badge: tunnels.length > 0 ? tunnels.length : null,
                },
              ]}
            />
          </div>

          {workbenchTab === 'hosts' ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="shrink-0 px-2 pb-1.5">
                <div className="skin-input flex h-[26px] items-center gap-1.5 px-2.5">
                  <SkinIcon
                    name="search"
                    size={14}
                    packId={packId}
                    className="shrink-0 text-muted"
                  />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={queryOrPaste}
                    onChange={(e) => setQueryOrPaste(e.target.value)}
                    onKeyDown={(e) => {
                      if (isImeComposing(e)) return;
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleEnterInput();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        setQueryOrPaste('');
                      }
                    }}
                    placeholder={t('remote.pasteOrSearchPlaceholder')}
                    className="w-full min-w-0 bg-transparent text-[11px] text-primary placeholder:text-muted outline-none"
                  />
                  {queryOrPaste ? (
                    <button
                      type="button"
                      aria-label={t('common.close')}
                      onClick={() => setQueryOrPaste('')}
                      className="cursor-pointer rounded-[3px] p-0.5 text-muted hover:text-primary"
                    >
                      <SkinIcon name="close" size={14} packId={packId} />
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-2 pb-2">
                {serverHosts.length === 0 ? (
                  <div className="skin-card-section px-3 py-6 text-center text-[11.5px] text-muted">
                    {t('remote.hostsEmpty')}
                  </div>
                ) : (
                  groupedServerHosts.map((grp) => {
                    const isCollapsed = Boolean(grp.key && collapsedGroups[grp.key]);
                    return (
                      <div key={grp.key || '__flat__'} className="space-y-1">
                        {grp.label ? (
                          <button
                            type="button"
                            onClick={() =>
                              setCollapsedGroups((prev) => ({
                                ...prev,
                                [grp.key]: !prev[grp.key],
                              }))
                            }
                            className="flex w-full cursor-pointer items-center gap-1 rounded-skin-sm px-1.5 py-0.5 text-[10.5px] font-semibold text-muted hover:bg-hover hover:text-secondary"
                          >
                            <SkinIcon
                              name="chevron-right"
                              size={14}
                              packId={packId}
                              className={[
                                'transition-transform duration-150',
                                isCollapsed ? 'rotate-0' : 'rotate-90',
                              ].join(' ')}
                            />
                            <span className="truncate">{grp.label}</span>
                            <span className="ml-auto font-mono text-[10px] tabular-nums-strict">
                              {grp.items.length}
                            </span>
                          </button>
                        ) : null}
                        {!isCollapsed
                          ? grp.items.map((host) => (
                              <SshHostRow
                                key={host.id}
                                host={host}
                                splitRightGuard={splitRightGuard}
                                activeSessionCount={
                                  (activeSessionCounts[host.id] ?? 0) +
                                  (tunnelCountsByHost[host.id] ?? 0)
                                }
                                isTesting={testingHostId === host.id}
                                testResult={testResults[host.id]}
                                onConnectSsh={onConnectSsh}
                                onOpenSftp={(target) => {
                                  onSelectSftpHost(target.id, true);
                                  setWorkbenchTab('sftp');
                                }}
                                onSelectBastionTunnel={(target) => {
                                  setPreferredTunnelHostId(target.id);
                                  setWorkbenchTab('net');
                                }}
                                onTestHost={(target) => void handleTest(target)}
                                onEditHost={(target) => onEditHost(target)}
                                onDeleteHost={handleDeleteHost}
                              />
                            ))
                          : null}
                      </div>
                    );
                  })
                )}

                {gitHosts.length > 0 ? (
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => setGitFoldOpen((v) => !v)}
                      className="flex w-full cursor-pointer items-center gap-1.5 rounded-skin-sm px-1.5 py-1 text-[11px] font-medium text-muted hover:bg-hover hover:text-secondary"
                    >
                      <SkinIcon
                        name="chevron-right"
                        size={14}
                        packId={packId}
                        className={[
                          'transition-transform duration-150',
                          gitFoldOpen ? 'rotate-90' : 'rotate-0',
                        ].join(' ')}
                      />
                      <span>{t('remote.gitFoldTitle', { count: gitHosts.length })}</span>
                    </button>
                    {gitFoldOpen ? (
                      <div className="mt-1 space-y-1">
                        {gitHosts.map((gitHost) => (
                          <SshHostRow
                            key={gitHost.id}
                            host={gitHost}
                            splitRightGuard={{ status: 'hidden' }}
                            isTesting={testingHostId === gitHost.id}
                            testResult={testResults[gitHost.id]}
                            onConnectSsh={onConnectSsh}
                            onOpenSftp={() => {}}
                            onSelectBastionTunnel={() => {}}
                            onTestHost={(target) => void handleTest(target)}
                            onEditHost={(target) => onEditHost(target)}
                            onDeleteHost={handleDeleteHost}
                          />
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          ) : workbenchTab === 'sftp' ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="shrink-0 space-y-1.5 border-b border-subtle px-2 pb-2">
                <div className="flex items-center gap-1">
                  <div className="min-w-0 flex-1">
                    <Select
                      value={lockedSftpHostId ?? '__auto__'}
                      onChange={(hid) => {
                        if (hid === '__auto__') {
                          onSelectSftpHost('__auto__', false);
                        } else if (hid) {
                          onSelectSftpHost(hid, true);
                        }
                      }}
                      ariaLabel={t('remote.workbenchTabSftp')}
                      className="w-full"
                      options={[
                        {
                          value: '__auto__',
                          label:
                            sftpBinding && !lockedSftpHostId
                              ? `${t('remote.sftpAutoFollowOption')} · ${sftpBinding.hostName}`
                              : t('remote.sftpAutoFollowOption'),
                        },
                        ...sftpCapableHosts.map((h) => ({
                          value: h.id,
                          label: `${h.name} (${h.host})`,
                        })),
                      ]}
                    />
                  </div>
                  {sftpBinding ? (
                    <>
                      <button
                        type="button"
                        aria-label={t('sftp.followCwdLabel')}
                        data-tooltip={t('sftp.followCwdLabel')}
                        onClick={toggleFollowTerminalCwd}
                        className={[
                          'cursor-pointer rounded-[4px] p-1 hover:bg-hover',
                          followTerminalCwd
                            ? 'bg-active text-accent-alt'
                            : 'text-muted hover:text-primary',
                        ].join(' ')}
                      >
                        <SkinIcon name="pin" size={14} packId={packId} />
                      </button>
                      <button
                        type="button"
                        aria-label={t('sftp.uploadBtn')}
                        data-tooltip={t('sftp.uploadBtn')}
                        onClick={() => onUploadSftpFiles(sftpBinding.hostId)}
                        className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
                      >
                        <SkinIcon name="plus" size={14} packId={packId} />
                      </button>
                      <button
                        type="button"
                        aria-label={t('remote.sftpOpenWindowAction')}
                        data-tooltip={t('remote.sftpOpenWindowAction')}
                        onClick={() =>
                          void openSftpWindow(sftpBinding.hostId, sftpBinding.remoteRoot).catch(
                            (err: unknown) =>
                              showToast(formatAppError(normalizeIpcError(err), t), 'error'),
                          )
                        }
                        className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
                      >
                        <SkinIcon name="detach-window" size={14} packId={packId} />
                      </button>
                    </>
                  ) : null}
                </div>
                {sftpBinding ? (
                  <div className="flex items-center justify-between gap-1.5 px-0.5 font-mono text-[10px] text-muted">
                    <span className="truncate">{sftpBinding.remoteRoot}</span>
                    {sftpBinding.envTag === 'prod' ? (
                      <span className="shrink-0 rounded-[4px] bg-status-deleted/15 px-1 py-0.5 font-semibold text-status-deleted">
                        PROD
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>
              {sftpBinding ? (
                <div className="min-h-0 flex-1 overflow-hidden">{sftpTreeSlot}</div>
              ) : (
                <div className="px-3 py-8 text-center text-[11.5px] text-muted">
                  <div>{t('remote.sftpSelectHostPlaceholder')}</div>
                  <div className="mt-1 text-[10.5px] opacity-80">
                    {t('remote.sftpAutoFollowHint')}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <SshTunnelsAndDockerPane
                hosts={hosts}
                preferredTunnelHostId={preferredTunnelHostId}
                mode="combined"
                compact
                onExecDocker={onExecDocker}
              />
            </div>
          )}
        </aside>
      </div>

      {!sidebarCollapsed ? (
        <hr
          aria-orientation="vertical"
          tabIndex={0}
          onMouseDown={startResize}
          className="-right-[8px] absolute top-0 z-10 m-0 flex h-full w-[8px] cursor-col-resize items-center justify-center border-0 bg-transparent after:h-10 after:w-[2px] after:rounded-full after:bg-accent-alt after:opacity-0 after:transition-opacity after:content-[''] hover:after:opacity-80"
        />
      ) : null}
    </div>
  );
}
