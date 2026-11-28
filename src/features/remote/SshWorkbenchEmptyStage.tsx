import { useMemo, useState } from 'react';

import type { SshHostConfig } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { normalizeIpcError } from '@/core/ipc';
import { isImeComposing } from '@/core/shortcuts/ime';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { SkinAmbientStage } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { parseSshCommand, resolveHostDisplayTarget } from './sshCommandParser';
import { useRemoteStore } from './store';

export interface SshWorkbenchEmptyStageProps {
  onConnectSsh: (host: SshHostConfig, mode: 'tab' | 'split-right') => void;
  onOpenSftpInline: (host: SshHostConfig) => void;
  onRequestNewHost: () => void;
}

export function SshWorkbenchEmptyStage({
  onConnectSsh,
  onOpenSftpInline,
  onRequestNewHost,
}: SshWorkbenchEmptyStageProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const chromeStyle = useSkinStore((s) => s.activeSkin.meta.chromeStyle);
  const fxEnabled = useSkinStore((s) => s.fxEnabled);
  const showToast = useToastStore((s) => s.showToast);

  const hosts = useRemoteStore((s) => s.hosts);
  const saveHost = useRemoteStore((s) => s.saveHost);
  const [pasteCmd, setPasteCmd] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const recentHosts = useMemo(() => {
    return hosts
      .filter((h) => h.role === 'server' || h.role === 'sftp-only')
      .sort((a, b) => (b.lastConnectedAtMs ?? 0) - (a.lastConnectedAtMs ?? 0))
      .slice(0, 6);
  }, [hosts]);

  const handlePasteConnect = async () => {
    const parsed = parseSshCommand(pasteCmd);
    if (!parsed) {
      showToast(t('remote.cliParseEmptyToast'), 'error');
      return;
    }
    const existing = hosts.find(
      (h) =>
        h.role !== 'git-identity' &&
        h.host.toLowerCase() === parsed.host.toLowerCase() &&
        h.port === parsed.port &&
        (!parsed.username || h.username === parsed.username),
    );
    if (existing) {
      setPasteCmd('');
      if (existing.role === 'sftp-only') {
        onOpenSftpInline(existing);
      } else {
        onConnectSsh(existing, 'tab');
      }
      return;
    }
    setSubmitting(true);
    try {
      const saved = await saveHost({
        host: {
          id: '',
          name: parsed.name || parsed.host,
          group: null,
          host: parsed.host,
          port: parsed.port,
          username: parsed.username || 'root',
          authMethod: parsed.authMethod ?? 'agent',
          privateKeyPath: parsed.privateKeyPath ?? null,
          secretRefId: null,
          jumpHostId: null,
          defaultRemoteDir: null,
          envTag: null,
          env: null,
          source: 'aiter',
          role: 'server',
          roleOverride: null,
          pinnedProjectRoots: [],
          workbenchVisible: true,
          lastConnectedAtMs: null,
        },
        secretValue: null,
        clearSecret: false,
      });
      setPasteCmd('');
      onConnectSsh(saved, 'tab');
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-ssh-workbench-empty="true"
      className="panel-island relative flex h-full w-full flex-col items-center justify-center overflow-y-auto rounded-skin-md bg-workspace/45 px-6 py-8"
    >
      <SkinAmbientStage variant="subtle" chromeStyle={chromeStyle} fxEnabled={fxEnabled} />
      <div className="relative z-10 flex w-full max-w-[540px] flex-col gap-5">
        <div className="flex flex-col items-center gap-2 text-center">
          <div className="flex h-10 w-10 items-center justify-center rounded-skin-md border border-subtle bg-surface/75 text-accent-alt">
            <SkinIcon name="remote-server" size={20} packId={packId} />
          </div>
          <h2 className="font-display text-[15px] font-semibold tracking-tight text-primary">
            {t('titlebar.sshWorkbenchTitle')}
          </h2>
          <p className="text-[12px] text-muted">{t('remote.workbenchEmptyTitle')}</p>
        </div>

        <div className="skin-card-section flex items-center gap-2 p-2">
          <SkinIcon
            name="cli-shell"
            size={14}
            packId={packId}
            className="ml-1.5 shrink-0 text-accent-alt"
          />
          <input
            type="text"
            value={pasteCmd}
            disabled={submitting}
            onChange={(e) => setPasteCmd(e.target.value)}
            onKeyDown={(e) => {
              if (!isImeComposing(e) && e.key === 'Enter') {
                e.preventDefault();
                void handlePasteConnect();
              }
            }}
            placeholder={t('remote.pasteCliPlaceholder')}
            className="skin-input h-[32px] min-w-0 flex-1 px-2.5 font-mono text-[11.5px] text-primary placeholder:text-muted outline-none"
          />
          <button
            type="button"
            disabled={submitting || !pasteCmd.trim()}
            onClick={() => void handlePasteConnect()}
            className="skin-btn-primary h-[32px] shrink-0 cursor-pointer px-3.5 text-[11.5px] font-medium disabled:opacity-50"
          >
            {t('remote.connectTabBtn')}
          </button>
          <button
            type="button"
            onClick={onRequestNewHost}
            className="skin-btn-secondary inline-flex h-[32px] shrink-0 cursor-pointer items-center gap-1 px-3 text-[11.5px] font-medium"
          >
            <SkinIcon name="plus" size={14} packId={packId} />
            <span>{t('remote.newHostBtn')}</span>
          </button>
        </div>

        {recentHosts.length > 0 ? (
          <section className="space-y-2">
            <h3 className="px-1 font-display text-[11px] font-medium text-muted">
              {t('remote.workbenchRecentTitle')}
            </h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {recentHosts.map((host) => (
                <button
                  key={host.id}
                  type="button"
                  onClick={() => {
                    if (host.role === 'sftp-only') onOpenSftpInline(host);
                    else onConnectSsh(host, 'tab');
                  }}
                  className="skin-card-section skin-list-item flex cursor-pointer items-center justify-between gap-2.5 px-3 py-2.5 text-left"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <SkinIcon
                      name={host.role === 'sftp-only' ? 'folder-open' : 'remote-server'}
                      size={16}
                      packId={packId}
                      className="shrink-0 text-accent-alt"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-display text-[12.5px] font-semibold text-primary">
                          {host.name}
                        </span>
                        {host.envTag ? (
                          <span
                            className={[
                              'rounded-[4px] px-1 py-0.5 font-mono text-[9px] font-semibold',
                              host.envTag === 'prod'
                                ? 'bg-status-deleted/15 text-status-deleted'
                                : host.envTag === 'staging'
                                  ? 'bg-status-modified/15 text-status-modified'
                                  : 'bg-status-added/15 text-status-added',
                            ].join(' ')}
                          >
                            {host.envTag.toUpperCase()}
                          </span>
                        ) : null}
                      </div>
                      <div className="truncate font-mono text-[10.5px] text-muted">
                        {resolveHostDisplayTarget(host)}
                      </div>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}
