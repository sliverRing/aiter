import { useMemo, useState } from 'react';

import type {
  SshDiscoveredHost,
  SshHostConfig,
  SshHostTestResult,
} from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { normalizeIpcError, windowOpenSshWorkbench } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { filterOutPath, pathIncludes } from '@/core/utils';
import { SkinIcon } from '@/design-system/icons';
import { Checkbox } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { resolveHostDisplayTarget } from './sshCommandParser';
import { useRemoteStore } from './store';

export interface SshProjectDiscoveryPanelProps {
  projectRoot: string;
  globalHosts: readonly SshHostConfig[];
  discoveredHosts: readonly SshDiscoveredHost[];
  testingHostId: string | null;
  testResults: Readonly<Record<string, SshHostTestResult>>;
  onTestHost: (host: SshHostConfig) => void;
  onCloseModal: () => void;
}

export function SshProjectDiscoveryPanel({
  projectRoot,
  globalHosts,
  discoveredHosts,
  testingHostId,
  testResults,
  onTestHost,
  onCloseModal,
}: SshProjectDiscoveryPanelProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);
  const patchHostPrefs = useRemoteStore((s) => s.patchHostPrefs);
  const saveHost = useRemoteStore((s) => s.saveHost);
  const [linkPickerOpen, setLinkPickerOpen] = useState(false);

  const linkableGlobalHosts = useMemo(
    () => globalHosts.filter((h) => h.role !== 'git-identity'),
    [globalHosts],
  );

  const { gitCandidates, serverCandidates } = useMemo(() => {
    const gitList: SshDiscoveredHost[] = [];
    const srvList: SshDiscoveredHost[] = [];
    for (const item of discoveredHosts) {
      if (item.role === 'git-identity') {
        gitList.push(item);
      } else {
        const alreadyPinned = globalHosts.some(
          (g) =>
            g.host.toLowerCase() === item.host.toLowerCase() &&
            g.port === item.port &&
            pathIncludes(g.pinnedProjectRoots, projectRoot),
        );
        if (!alreadyPinned) srvList.push(item);
      }
    }
    return { gitCandidates: gitList, serverCandidates: srvList };
  }, [discoveredHosts, globalHosts, projectRoot]);

  const togglePinHost = async (host: SshHostConfig) => {
    const isPinned = pathIncludes(host.pinnedProjectRoots, projectRoot);
    const nextRoots = isPinned
      ? filterOutPath(host.pinnedProjectRoots, projectRoot)
      : [...host.pinnedProjectRoots, projectRoot];
    try {
      await patchHostPrefs({
        hostId: host.id,
        envTag: host.envTag,
        roleOverride: host.roleOverride,
        defaultRemoteDir: host.defaultRemoteDir,
        pinnedProjectRoots: nextRoots,
        workbenchVisible: host.workbenchVisible,
      });
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const handleBindDiscovered = async (cand: SshDiscoveredHost) => {
    const matched = globalHosts.find(
      (g) =>
        g.role !== 'git-identity' &&
        g.host.toLowerCase() === cand.host.toLowerCase() &&
        g.port === cand.port,
    );
    try {
      if (matched) {
        await togglePinHost(matched);
      } else {
        await saveHost({
          host: {
            id: '',
            name: cand.label || cand.host,
            group: null,
            host: cand.host,
            port: cand.port,
            username: cand.username || 'root',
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
            pinnedProjectRoots: [projectRoot],
            workbenchVisible: true,
            lastConnectedAtMs: null,
          },
          secretValue: null,
          clearSecret: false,
        });
      }
      showToast(t('remote.hostSavedToast', { name: cand.label || cand.host }), 'info');
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const handleVerifyGitCandidate = async (cand: SshDiscoveredHost) => {
    const matched = globalHosts.find(
      (g) =>
        g.host.toLowerCase() === cand.host.toLowerCase() ||
        g.name.toLowerCase() === cand.host.toLowerCase(),
    );
    if (matched) {
      onTestHost(matched);
      return;
    }
    try {
      const saved = await saveHost({
        host: {
          id: '',
          name: cand.host,
          group: null,
          host: cand.host,
          port: cand.port,
          username: cand.username || 'git',
          authMethod: 'agent',
          privateKeyPath: null,
          secretRefId: null,
          jumpHostId: null,
          defaultRemoteDir: null,
          envTag: null,
          env: null,
          source: 'aiter',
          role: 'git-identity',
          roleOverride: 'git-identity',
          pinnedProjectRoots: [],
          workbenchVisible: false,
          lastConnectedAtMs: null,
        },
        secretValue: null,
        clearSecret: false,
      });
      onTestHost(saved);
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          data-ssh-link-global-btn="true"
          onClick={() => setLinkPickerOpen((v) => !v)}
          className="skin-btn-secondary inline-flex h-[28px] cursor-pointer items-center gap-1.5 px-2.5 text-[11px] font-medium"
        >
          <SkinIcon name="pin" size={14} packId={packId} className="text-accent-alt" />
          <span>{linkPickerOpen ? t('remote.linkDoneBtn') : t('remote.linkGlobalHostsBtn')}</span>
        </button>
        <button
          type="button"
          data-ssh-open-workbench-btn="true"
          onClick={() => {
            void windowOpenSshWorkbench().then(
              () => onCloseModal(),
              (err: unknown) => showToast(formatAppError(normalizeIpcError(err), t), 'error'),
            );
          }}
          className="glass-pill inline-flex h-[28px] cursor-pointer items-center gap-1.5 rounded-skin-sm px-2.5 text-[11px] text-secondary hover:text-primary"
        >
          <SkinIcon name="detach-window" size={14} packId={packId} className="text-accent-alt" />
          <span>{t('remote.openWorkbenchBtn')}</span>
        </button>
      </div>

      {linkPickerOpen ? (
        <div className="skin-card-section space-y-1.5 p-3">
          <div className="text-[11px] font-semibold text-secondary">
            {t('remote.linkGlobalModalTitle')}
          </div>
          {linkableGlobalHosts.length === 0 ? (
            <div className="py-2 text-[11px] text-muted">{t('remote.hostsEmpty')}</div>
          ) : (
            <div className="max-h-[150px] space-y-1 overflow-y-auto">
              {linkableGlobalHosts.map((gh) => {
                const checked = gh.pinnedProjectRoots.includes(projectRoot);
                return (
                  <div
                    key={gh.id}
                    onClick={() => void togglePinHost(gh)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        void togglePinHost(gh);
                      }
                    }}
                    // biome-ignore lint/a11y/useSemanticElements: row wraps custom Checkbox button
                    role="button"
                    tabIndex={0}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded-skin-sm px-2 py-1 text-[11.5px] hover:bg-hover"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <Checkbox
                        checked={checked}
                        label={gh.name}
                        onCheckedChange={() => void togglePinHost(gh)}
                      />
                      <span className="truncate font-medium text-primary">{gh.name}</span>
                      <span className="truncate font-mono text-[10.5px] text-muted">
                        {resolveHostDisplayTarget(gh)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      {serverCandidates.length > 0 ? (
        <div className="skin-card-section space-y-1.5 p-3">
          <div className="text-[11px] font-semibold text-secondary">
            {t('remote.discoveredSectionTitle')}
          </div>
          {serverCandidates.map((cand) => (
            <div
              key={cand.id}
              className="flex items-center justify-between gap-2 rounded-skin-sm bg-surface/45 px-2.5 py-1.5 text-[11.5px]"
            >
              <div className="min-w-0 flex-1">
                <span className="font-mono text-primary">
                  {cand.username ? `${cand.username}@` : ''}
                  {cand.host}
                  {cand.port !== 22 ? `:${cand.port}` : ''}
                </span>
                <span className="ml-2 rounded-[4px] bg-hover px-1.5 py-0.5 font-mono text-[10px] text-muted">
                  {cand.sourceFile}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleBindDiscovered(cand)}
                className="skin-btn-primary shrink-0 cursor-pointer px-2.5 py-1 text-[11px] font-medium"
              >
                {t('remote.bindAndSaveBtn')}
              </button>
            </div>
          ))}
        </div>
      ) : null}

      {gitCandidates.map((gitCand) => {
        const matched = globalHosts.find(
          (g) =>
            g.host.toLowerCase() === gitCand.host.toLowerCase() ||
            g.name.toLowerCase() === gitCand.host.toLowerCase(),
        );
        const testRes = matched ? testResults[matched.id] : undefined;
        const isTesting = Boolean(matched && testingHostId === matched.id);
        return (
          <div
            key={gitCand.id}
            className="skin-card-section flex items-center justify-between gap-2 px-3 py-2 text-[11.5px]"
          >
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <SkinIcon
                  name="git-changes"
                  size={14}
                  packId={packId}
                  className="shrink-0 text-accent-alt"
                />
                <span className="shrink-0 text-secondary">{t('remote.gitChannelTitle')}:</span>
                <span className="min-w-0 truncate font-mono text-primary">
                  {gitCand.username || 'git'}@{gitCand.host}
                </span>
                {testRes ? (
                  <span
                    className={[
                      'shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums-strict',
                      testRes.ok
                        ? 'bg-status-added/15 text-status-added'
                        : 'bg-status-deleted/15 text-status-deleted',
                    ].join(' ')}
                  >
                    {testRes.ok
                      ? `${Number(testRes.latencyMs)}ms · Git SSH`
                      : t('remote.testFailedBadge')}
                  </span>
                ) : null}
              </div>
            </div>
            <button
              type="button"
              disabled={isTesting}
              onClick={() => void handleVerifyGitCandidate(gitCand)}
              className="glass-pill shrink-0 cursor-pointer rounded-skin-sm px-2.5 py-1 text-[11px] font-medium text-secondary hover:text-primary disabled:opacity-50"
            >
              {isTesting ? t('remote.testingBtn') : t('remote.verifyGitBtn')}
            </button>
          </div>
        );
      })}
    </div>
  );
}
