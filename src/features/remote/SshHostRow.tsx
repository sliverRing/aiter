import type { SshHostConfig, SshHostTestResult } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import type { SshSplitRightGuard } from '@/core/sftpVirtualRoot';
import { type SemanticIconId, SkinIcon } from '@/design-system/icons';
import { useSkinStore } from '@/skins';
import { resolveHostDisplayTarget } from './sshCommandParser';

export interface SshHostRowProps {
  host: SshHostConfig;
  splitRightGuard: SshSplitRightGuard;
  activeSessionCount?: number | undefined;
  isTesting?: boolean | undefined;
  testResult?: SshHostTestResult | undefined;
  onConnectSsh: (host: SshHostConfig, mode: 'tab' | 'split-right') => void;
  onOpenSftp: (host: SshHostConfig) => void;
  onSelectBastionTunnel: (host: SshHostConfig) => void;
  onTestHost: (host: SshHostConfig) => void;
  onEditHost: (host: SshHostConfig) => void;
  onDeleteHost?: ((host: SshHostConfig) => void) | undefined;
  onUnlinkProject?: ((host: SshHostConfig) => void) | undefined;
}

function resolveRoleIcon(role: SshHostConfig['role']): SemanticIconId {
  switch (role) {
    case 'bastion':
      return 'tunnel-link';
    case 'sftp-only':
      return 'folder-open';
    case 'git-identity':
      return 'git-changes';
    default:
      return 'remote-server';
  }
}

export function SshHostRow({
  host,
  splitRightGuard,
  activeSessionCount = 0,
  isTesting = false,
  testResult,
  onConnectSsh,
  onOpenSftp,
  onSelectBastionTunnel,
  onTestHost,
  onEditHost,
  onDeleteHost,
  onUnlinkProject,
}: SshHostRowProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const isReadOnlyConfig = host.source === 'ssh-config';
  const isGitIdentity = host.role === 'git-identity';
  const isGitSshOk = Boolean(testResult?.ok && testResult.serverBanner === 'Git SSH');
  const testTooltip = testResult
    ? isGitSshOk
      ? `${Number(testResult.latencyMs)}ms · ${t('remote.gitSshAuthBadge')}`
      : testResult.ok
        ? `${Number(testResult.latencyMs)}ms · ${testResult.message}`
        : testResult.message
    : undefined;

  const handlePrimaryClick = () => {
    if (host.role === 'git-identity') {
      onTestHost(host);
    } else if (host.role === 'bastion') {
      onSelectBastionTunnel(host);
    } else if (host.role === 'sftp-only') {
      onOpenSftp(host);
    } else {
      onConnectSsh(host, 'tab');
    }
  };

  const showSplitBtn =
    host.role === 'server' &&
    (splitRightGuard.status === 'enabled' || splitRightGuard.status === 'disabled');
  const splitDisabled = splitRightGuard.status === 'disabled';
  const splitTooltip =
    splitRightGuard.status === 'disabled'
      ? splitRightGuard.reason === 'max-panes'
        ? t('remote.splitDisabledMaxPanes')
        : t('remote.splitDisabledNoSpace')
      : t('remote.connectSplitBtn');

  const displayTarget = resolveHostDisplayTarget(host);

  return (
    <div
      data-ssh-host-card={host.id}
      data-ssh-host-role={host.role}
      className="skin-card-section skin-list-item group relative flex min-h-[44px] items-center gap-2 overflow-hidden px-3 py-1.5"
    >
      <button
        type="button"
        disabled={isGitIdentity && isTesting}
        onClick={handlePrimaryClick}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left outline-none focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-60"
      >
        <div className="relative flex shrink-0 items-center justify-center">
          <SkinIcon
            name={resolveRoleIcon(host.role)}
            size={16}
            packId={packId}
            className="text-accent-alt"
          />
          {activeSessionCount > 0 ? (
            <span
              aria-hidden="true"
              className="absolute -top-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-status-added"
            />
          ) : null}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              data-ssh-host-title="true"
              className="min-w-0 flex-1 truncate font-display text-[12.5px] font-semibold text-primary"
            >
              {host.name}
            </span>
            {host.envTag ? (
              <span
                className={[
                  'shrink-0 rounded-[4px] px-1.5 py-0.5 font-mono text-[10px] leading-none font-semibold',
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
            {activeSessionCount > 0 ? (
              <span className="shrink-0 rounded-full bg-status-added/15 px-1.5 py-0.5 font-mono text-[10px] leading-none font-semibold text-status-added tabular-nums-strict">
                ×{activeSessionCount}
              </span>
            ) : null}
          </div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 font-mono text-[10.5px] text-muted">
            <span className="min-w-0 flex-1 truncate">{displayTarget}</span>
            {testResult ? (
              <span
                data-ssh-test-badge={testResult.ok ? 'ok' : 'error'}
                data-tooltip={testTooltip}
                className={[
                  'inline-flex max-w-[126px] shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] leading-none font-medium tabular-nums-strict',
                  testResult.ok
                    ? 'bg-status-added/15 font-mono text-status-added'
                    : 'bg-status-deleted/15 font-sans text-status-deleted',
                ].join(' ')}
              >
                <span
                  className={[
                    'h-1.5 w-1.5 shrink-0 rounded-full',
                    testResult.ok ? 'bg-status-added' : 'bg-status-deleted',
                  ].join(' ')}
                />
                <span className="truncate">
                  {testResult.ok
                    ? isGitSshOk
                      ? `${Number(testResult.latencyMs)}ms · Git SSH`
                      : `${Number(testResult.latencyMs)}ms`
                    : t('remote.testFailedBadge')}
                </span>
              </span>
            ) : host.role === 'bastion' ? (
              <span className="shrink-0 rounded-[4px] bg-hover px-1.5 py-0.5 font-sans text-[10px] leading-none text-secondary">
                {t('remote.bastionBadge')}
              </span>
            ) : host.role === 'sftp-only' ? (
              <span className="shrink-0 rounded-[4px] bg-hover px-1.5 py-0.5 font-sans text-[10px] leading-none text-accent-alt">
                {t('remote.sftpOnlyBadge')}
              </span>
            ) : host.defaultRemoteDir ? (
              <span className="max-w-[110px] shrink-0 truncate">· {host.defaultRemoteDir}</span>
            ) : isReadOnlyConfig && !isGitIdentity ? (
              <span className="shrink-0 rounded-[4px] bg-hover px-1 py-0.5 text-[10px] leading-none text-muted">
                ssh/config
              </span>
            ) : null}
          </div>
        </div>
      </button>

      <div
        data-ssh-host-actions="true"
        className={[
          'skin-floating-actions absolute top-1/2 right-2 z-10 flex -translate-y-1/2 items-center gap-0.5 rounded-skin-sm px-1 py-0.5 transition-opacity duration-150',
          isTesting
            ? 'pointer-events-auto opacity-100'
            : 'pointer-events-none opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100',
        ].join(' ')}
      >
        {isGitIdentity ? (
          <button
            type="button"
            disabled={isTesting}
            onClick={() => onTestHost(host)}
            className="h-[24px] cursor-pointer rounded-skin-sm px-2 text-[10.5px] font-medium text-secondary hover:bg-hover hover:text-primary disabled:opacity-50"
          >
            {isTesting ? t('remote.testingBtn') : t('remote.verifyGitBtn')}
          </button>
        ) : (
          <>
            {showSplitBtn ? (
              <button
                type="button"
                data-ssh-split-btn={host.id}
                disabled={splitDisabled}
                aria-label={t('remote.connectSplitBtn')}
                data-tooltip={splitTooltip}
                onClick={() => onConnectSsh(host, 'split-right')}
                className="flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-skin-sm text-secondary hover:bg-hover hover:text-primary disabled:cursor-not-allowed disabled:opacity-35"
              >
                <SkinIcon name="split-horizontal" size={14} packId={packId} />
              </button>
            ) : null}
            {host.role === 'bastion' ? (
              <button
                type="button"
                aria-label={t('remote.emergencyShellTip')}
                data-tooltip={t('remote.emergencyShellTip')}
                onClick={() => onConnectSsh(host, 'tab')}
                className="flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-skin-sm text-secondary hover:bg-hover hover:text-primary"
              >
                <SkinIcon name="cli-shell" size={14} packId={packId} />
              </button>
            ) : null}
            {host.role === 'server' || host.role === 'sftp-only' ? (
              <button
                type="button"
                data-ssh-sftp-btn={host.id}
                aria-label={t('remote.openSftpBtn')}
                data-tooltip={t('remote.openSftpBtn')}
                onClick={() => onOpenSftp(host)}
                className="flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-skin-sm text-accent-alt hover:bg-hover hover:text-primary"
              >
                <SkinIcon name="folder-open" size={14} packId={packId} />
              </button>
            ) : null}
            <button
              type="button"
              disabled={isTesting}
              aria-label={t('remote.testBtn')}
              data-tooltip={isTesting ? t('remote.testingBtn') : t('remote.testBtn')}
              onClick={() => onTestHost(host)}
              className="flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-skin-sm text-secondary hover:bg-hover hover:text-primary disabled:opacity-45"
            >
              <SkinIcon name="port-live" size={14} packId={packId} />
            </button>
          </>
        )}
        <button
          type="button"
          aria-label={t('remote.editBtn')}
          data-tooltip={t('remote.editBtn')}
          onClick={() => onEditHost(host)}
          className="flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-skin-sm text-secondary hover:bg-hover hover:text-primary"
        >
          <SkinIcon name="settings" size={14} packId={packId} />
        </button>
        {onUnlinkProject ? (
          <button
            type="button"
            aria-label={t('remote.unlinkProjectBtn')}
            data-tooltip={t('remote.unlinkProjectBtn')}
            onClick={() => onUnlinkProject(host)}
            className="flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-skin-sm text-muted hover:bg-hover hover:text-status-deleted"
          >
            <SkinIcon name="close" size={14} packId={packId} />
          </button>
        ) : onDeleteHost && !isReadOnlyConfig ? (
          <button
            type="button"
            data-ssh-delete-btn={host.id}
            aria-label={t('remote.deleteBtn')}
            data-tooltip={t('remote.deleteBtn')}
            onClick={() => onDeleteHost(host)}
            className="flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-skin-sm text-muted hover:bg-hover hover:text-status-deleted"
          >
            <SkinIcon name="trash" size={14} packId={packId} />
          </button>
        ) : null}
      </div>
    </div>
  );
}
