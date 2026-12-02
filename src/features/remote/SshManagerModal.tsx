import { useEffect, useId, useMemo, useState } from 'react';

import type { DockerContainerInfo, SshHostConfig } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { normalizeIpcError } from '@/core/ipc';
import type { SshSplitRightGuard } from '@/core/sftpVirtualRoot';
import { useToastStore } from '@/core/toast';
import { filterOutPath } from '@/core/utils';
import { SkinIcon } from '@/design-system/icons';
import { ModalShell, SegmentedControl, usePresence } from '@/design-system/primitives';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { SshHostEditor, type SshHostEditorState } from './SshHostEditor';
import { SshHostRow } from './SshHostRow';
import { SshProjectDiscoveryPanel } from './SshProjectDiscoveryPanel';
import { SshTunnelsAndDockerPane } from './SshTunnelsAndDockerPane';
import { type RemoteManagerTab, useRemoteStore } from './store';

export interface SshManagerModalProps {
  splitRightGuard?: SshSplitRightGuard | undefined;
  activeSessionCounts?: Readonly<Record<string, number>> | undefined;
  onConnectSsh: (host: SshHostConfig, mode: 'tab' | 'split-right') => void;
  onExecDocker: (container: DockerContainerInfo) => void;
}

function makeEmptyHost(pinnedProjectRoots: string[]): SshHostConfig {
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
    role: 'server',
    roleOverride: null,
    pinnedProjectRoots,
    workbenchVisible: true,
    lastConnectedAtMs: null,
  };
}

export function SshManagerModal({
  splitRightGuard = { status: 'enabled' },
  activeSessionCounts = {},
  onConnectSsh,
  onExecDocker,
}: SshManagerModalProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);

  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot);
  const isLocalProject = workspaceKind === 'local-project' && Boolean(projectRoot);

  const open = useRemoteStore((s) => s.managerOpen);
  const editingModalHost = useRemoteStore((s) => s.editingModalHost);
  const activeTab = useRemoteStore((s) => s.activeTab);
  const hosts = useRemoteStore((s) => s.hosts);
  const globalHosts = useRemoteStore((s) => s.globalHosts);
  const discoveredHosts = useRemoteStore((s) => s.discoveredHosts);
  const dockerContainers = useRemoteStore((s) => s.dockerContainers);
  const tunnels = useRemoteStore((s) => s.tunnels);
  const testingHostId = useRemoteStore((s) => s.testingHostId);
  const testResults = useRemoteStore((s) => s.testResults);
  const setManagerOpen = useRemoteStore((s) => s.setManagerOpen);
  const setActiveTab = useRemoteStore((s) => s.setActiveTab);
  const loadHosts = useRemoteStore((s) => s.loadHosts);
  const discoverProjectHosts = useRemoteStore((s) => s.discoverProjectHosts);
  const patchHostPrefs = useRemoteStore((s) => s.patchHostPrefs);
  const deleteHost = useRemoteStore((s) => s.deleteHost);
  const testHost = useRemoteStore((s) => s.testHost);
  const openSftpWindow = useRemoteStore((s) => s.openSftpWindow);

  const editorFormId = useId();
  const [editingHost, setEditingHost] = useState<SshHostConfig | null>(null);
  const [editorState, setEditorState] = useState<SshHostEditorState>({
    canSubmit: false,
    saving: false,
  });
  const [hostFilter, setHostFilter] = useState('');
  const [gitFoldOpen, setGitFoldOpen] = useState(false);
  const [preferredTunnelHostId, setPreferredTunnelHostId] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!open) {
      setEditingHost(null);
      setHostFilter('');
      setGitFoldOpen(false);
      return;
    }
    void loadHosts('*');
    if (isLocalProject && projectRoot) {
      void discoverProjectHosts(projectRoot);
    }
  }, [open, isLocalProject, projectRoot, loadHosts, discoverProjectHosts]);

  useEffect(() => {
    if (!open || !editingModalHost) return;
    setEditingHost(
      editingModalHost === 'new'
        ? makeEmptyHost(isLocalProject && projectRoot ? [projectRoot] : [])
        : editingModalHost,
    );
  }, [open, editingModalHost, isLocalProject, projectRoot]);

  const { serverHosts, gitHosts, serverBadgeCount } = useMemo(() => {
    const q = hostFilter.trim().toLowerCase();
    const match = (item: SshHostConfig) =>
      !q ||
      item.name.toLowerCase().includes(q) ||
      item.host.toLowerCase().includes(q) ||
      (item.group ?? '').toLowerCase().includes(q) ||
      item.username.toLowerCase().includes(q);
    return {
      serverHosts: hosts.filter((h) => h.role !== 'git-identity' && match(h)),
      gitHosts: hosts.filter((h) => h.role === 'git-identity' && match(h)),
      serverBadgeCount: hosts.filter((h) => h.role !== 'git-identity').length,
    };
  }, [hostFilter, hosts]);

  const { mounted, phase } = usePresence(open, 150);
  if (!mounted) return null;

  const close = () => setManagerOpen(false);
  const directEditorOnly = editingModalHost !== null;
  const closeEditorOrModal = () => {
    if (directEditorOnly) close();
    else setEditingHost(null);
  };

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

  const handleOpenSftp = async (host: SshHostConfig) => {
    try {
      await openSftpWindow(host.id, host.defaultRemoteDir);
      close();
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const tabs: Array<{ id: RemoteManagerTab; label: string; badge?: number }> = [
    { id: 'hosts', label: t('remote.tabHosts'), badge: serverBadgeCount },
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
            {editingExistingHost.source !== 'ssh-config' ? (
              <button
                type="button"
                onClick={() => {
                  handleDelete(editingExistingHost);
                  closeEditorOrModal();
                }}
                className="skin-btn-danger h-[30px] cursor-pointer px-2.5 text-[11.5px]"
              >
                {t('remote.deleteBtn')}
              </button>
            ) : null}
          </>
        ) : null}
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={closeEditorOrModal}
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
        if (editingHost) closeEditorOrModal();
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
          : isLocalProject
            ? t('remote.projectModalTitle')
            : t('remote.title')
      }
      headerExtra={
        directEditorOnly ? undefined : (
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
        )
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
              allHosts={globalHosts.length > 0 ? globalHosts : hosts}
              currentProjectRoot={isLocalProject ? projectRoot : null}
              onSaved={closeEditorOrModal}
              onStateChange={setEditorState}
            />
          ) : activeTab === 'hosts' ? (
            <div className="space-y-2.5 p-4">
              {isLocalProject && projectRoot ? (
                <SshProjectDiscoveryPanel
                  projectRoot={projectRoot}
                  globalHosts={globalHosts}
                  discoveredHosts={discoveredHosts}
                  testingHostId={testingHostId}
                  testResults={testResults}
                  onTestHost={(target) => void handleTest(target)}
                  onCloseModal={close}
                />
              ) : null}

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
                  onClick={() =>
                    setEditingHost(
                      makeEmptyHost(isLocalProject && projectRoot ? [projectRoot] : []),
                    )
                  }
                  className="skin-btn-primary inline-flex h-[30px] shrink-0 cursor-pointer items-center gap-1.5 px-3 text-[11.5px] font-medium"
                >
                  <SkinIcon name="plus" size={14} packId={packId} />
                  <span>{t('remote.newHostBtn')}</span>
                </button>
              </div>

              {serverHosts.length === 0 ? (
                <div className="skin-card-section px-4 py-10 text-center text-[12px] text-muted">
                  {isLocalProject ? t('remote.projectEmpty') : t('remote.hostsEmpty')}
                </div>
              ) : (
                serverHosts.map((item) => (
                  <SshHostRow
                    key={item.id}
                    host={item}
                    splitRightGuard={splitRightGuard}
                    activeSessionCount={activeSessionCounts[item.id] ?? 0}
                    isTesting={testingHostId === item.id}
                    testResult={testResults[item.id]}
                    onConnectSsh={(target, mode) => {
                      onConnectSsh(target, mode);
                      close();
                    }}
                    onOpenSftp={(target) => void handleOpenSftp(target)}
                    onSelectBastionTunnel={(target) => {
                      setPreferredTunnelHostId(target.id);
                      setActiveTab('tunnels');
                    }}
                    onTestHost={(target) => void handleTest(target)}
                    onEditHost={(target) => setEditingHost(target)}
                    onDeleteHost={!isLocalProject ? handleDelete : undefined}
                    onUnlinkProject={
                      isLocalProject && projectRoot
                        ? (target) => {
                            void patchHostPrefs({
                              hostId: target.id,
                              envTag: target.envTag,
                              roleOverride: target.roleOverride,
                              defaultRemoteDir: target.defaultRemoteDir,
                              pinnedProjectRoots: filterOutPath(
                                target.pinnedProjectRoots,
                                projectRoot,
                              ),
                              workbenchVisible: target.workbenchVisible,
                            });
                          }
                        : undefined
                    }
                  />
                ))
              )}

              {!isLocalProject && gitHosts.length > 0 ? (
                <div className="pt-1">
                  <button
                    type="button"
                    data-ssh-git-fold-btn="true"
                    onClick={() => setGitFoldOpen((v) => !v)}
                    className="flex w-full cursor-pointer items-center gap-1.5 rounded-skin-sm px-2 py-1 text-[11px] font-medium text-muted hover:bg-hover hover:text-secondary"
                  >
                    <SkinIcon
                      name="chevron-right"
                      size={14}
                      packId={packId}
                      className={[
                        'transition-transform duration-150',
                        gitFoldOpen || hostFilter.trim() ? 'rotate-90' : 'rotate-0',
                      ].join(' ')}
                    />
                    <span>{t('remote.gitFoldTitle', { count: gitHosts.length })}</span>
                  </button>
                  {gitFoldOpen || hostFilter.trim() ? (
                    <div className="mt-1.5 space-y-1.5">
                      {gitHosts.map((gitItem) => (
                        <SshHostRow
                          key={gitItem.id}
                          host={gitItem}
                          splitRightGuard={{ status: 'hidden' }}
                          isTesting={testingHostId === gitItem.id}
                          testResult={testResults[gitItem.id]}
                          onConnectSsh={onConnectSsh}
                          onOpenSftp={() => {}}
                          onSelectBastionTunnel={() => {}}
                          onTestHost={(target) => void handleTest(target)}
                          onEditHost={(target) => setEditingHost(target)}
                          onDeleteHost={handleDelete}
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : activeTab === 'tunnels' ? (
            <SshTunnelsAndDockerPane
              hosts={globalHosts.length > 0 ? globalHosts : hosts}
              preferredTunnelHostId={preferredTunnelHostId}
              mode="tunnels-only"
              onExecDocker={(ctr) => {
                onExecDocker(ctr);
                close();
              }}
            />
          ) : (
            <SshTunnelsAndDockerPane
              hosts={globalHosts.length > 0 ? globalHosts : hosts}
              mode="docker-only"
              onExecDocker={(ctr) => {
                onExecDocker(ctr);
                close();
              }}
            />
          )}
        </div>
      </div>
    </ModalShell>
  );
}
