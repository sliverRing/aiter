import { type DragEvent, useState } from 'react';

import { useI18n } from '@/core/i18n';
import { openExternalUrl } from '@/core/ipc';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { useToastStore } from '@/core/toast';
import { formatRelativeCwd } from '@/core/utils';
import { SkinIcon } from '@/design-system/icons';
import { StatusDot, encodeTooltipKeys } from '@/design-system/primitives';
import { usePresetStore } from '@/features/presets';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { QuickLauncher } from './QuickLauncher';
import { XtermPane } from './XtermPane';
import { MAX_PANES_PER_TAB, type SplitCheckResult, type SplitGuardReason } from './splitTree';
import { useTerminalStore } from './store';
import { canClosePaneInWorkspace } from './storeHelpers';

export interface PaneFrameProps {
  paneId: string;
  paneIndex: number;
  paneCount: number;
  isZoomed: boolean;
  isFocused: boolean;
  isTabVisible: boolean;
  splitRightCheck: SplitCheckResult;
  splitDownCheck: SplitCheckResult;
}

export function PaneFrame({
  paneId,
  paneIndex,
  paneCount,
  isZoomed,
  isFocused,
  isTabVisible,
  splitRightCheck,
  splitDownCheck,
}: PaneFrameProps) {
  const { t } = useI18n();
  const [dragOver, setDragOver] = useState(false);
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const pane = useTerminalStore((s) => s.panes[paneId]);
  const tabs = useTerminalStore((s) => s.tabs);
  const panes = useTerminalStore((s) => s.panes);
  const focusPane = useTerminalStore((s) => s.focusPane);
  const splitPane = useTerminalStore((s) => s.splitPane);
  const toggleZoomPane = useTerminalStore((s) => s.toggleZoomPane);
  const countBusyInPane = useTerminalStore((s) => s.countBusyInPane);
  const closePaneForce = useTerminalStore((s) => s.closePaneForce);
  const injectPathToPane = useTerminalStore((s) => s.injectPathToPane);
  const showToast = useToastStore((s) => s.showToast);

  const windowLabel = useWorkspaceStore((s) => s.windowLabel);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot) ?? '';
  const homeDir = useWorkspaceStore((s) => s.homeDir) || '/';
  const workspaceRoot = projectRoot || homeDir;
  const customPresets = useWorkspaceStore((s) => s.projectConfig?.customPresets);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);
  const getPresetById = usePresetStore((s) => s.getPresetById);

  if (!pane) return null;

  const presetIcon = getPresetById(pane.presetId ?? pane.resumePresetId, customPresets)?.icon;
  const headerIcon =
    pane.launchSpec?.remoteKind === 'ssh'
      ? 'remote-server'
      : pane.launchSpec?.remoteKind === 'docker'
        ? 'docker-container'
        : (presetIcon ?? 'cli-shell');
  const sshEnvTag = pane.launchSpec?.sshEnvTag ?? null;
  const relCwd = formatRelativeCwd(pane.liveCwd, workspaceRoot);
  const canZoom = paneCount > 1;
  const canClose = canClosePaneInWorkspace(tabs, panes, paneId);
  const disabledReasonText = (reason: SplitGuardReason) =>
    reason === 'max-panes'
      ? t('pane.splitMaxPanesTooltip', { max: MAX_PANES_PER_TAB })
      : t('pane.splitNoSpaceTooltip');
  const splitRightTooltip = splitRightCheck.allowed
    ? t('pane.splitRightAria')
    : disabledReasonText(splitRightCheck.reason);
  const splitDownTooltip = splitDownCheck.allowed
    ? t('pane.splitDownAria')
    : disabledReasonText(splitDownCheck.reason);

  const handleClose = () => {
    if (!canClose) return;
    const busy = countBusyInPane(paneId);
    if (busy === 0) {
      closePaneForce(paneId);
      return;
    }
    requestConfirm({
      title: t('confirm.closeTitle'),
      body: t('confirm.closePaneBody', { count: busy }),
      onConfirm: () => closePaneForce(paneId),
    });
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    const raw = e.dataTransfer.getData('application/x-aiter-path');
    setDragOver(false);
    if (!raw) return;
    e.preventDefault();
    try {
      const parsed = JSON.parse(raw) as { relPath?: string; absPath?: string };
      if (parsed.relPath && parsed.absPath) {
        focusPane(paneId);
        if (injectPathToPane(paneId, parsed.relPath, parsed.absPath)) {
          showToast(t('toast.pathInjected', { path: parsed.relPath }), 'info');
        }
      }
    } catch {
      // Ignore unrelated drags
    }
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: pane container acts as interactive focus wrapper around nested terminal
    <div
      role="region"
      aria-label={t('pane.badgeAria', { index: paneIndex })}
      data-focused={isFocused ? 'true' : 'false'}
      onMouseDown={(e) => {
        const wasFocused = isFocused;
        focusPane(paneId);
        if (wasFocused && pane.mode === 'terminal' && !pane.searchOpen) {
          const target = e.target as HTMLElement | null;
          if (!target?.closest('.xterm, button, a, input, textarea, select, [role="button"]')) {
            e.preventDefault();
            window.dispatchEvent(new Event('aiter:focus-terminal'));
          }
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('application/x-aiter-path')) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
      className={[
        'panel-island group/pane flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-skin-md bg-terminal transition-colors',
        dragOver ? 'ring-1 ring-inset ring-accent-alt' : '',
      ].join(' ')}
    >
      <div
        data-focused={isFocused ? 'true' : 'false'}
        className={[
          'skin-pane-header flex h-pane-header w-full shrink-0 items-center justify-between px-2.5 text-[11px] select-none transition-colors',
          sshEnvTag === 'prod' ? 'border-t-2 border-t-status-deleted' : '',
          isFocused ? 'bg-drawer text-primary' : 'bg-sidebar/60 text-muted opacity-75',
        ].join(' ')}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={[
              'skin-pane-index inline-flex h-[16px] min-w-[18px] items-center justify-center px-1 font-mono text-[10px] tabular-nums-strict',
              isFocused ? 'bg-active text-primary' : 'bg-surface/70 text-muted',
            ].join(' ')}
          >
            {paneIndex}
          </span>
          <SkinIcon name={headerIcon} size={14} packId={packId} />
          <StatusDot status={pane.status} label={t(`terminal.status.${pane.status}`)} />
          <span
            data-tooltip={pane.mode === 'terminal' ? pane.title : undefined}
            className="truncate font-display font-medium"
          >
            {pane.mode === 'launcher' ? t('launcher.newSessionTab') : pane.title}
          </span>
          {sshEnvTag ? (
            <span
              className={[
                'shrink-0 rounded-[4px] px-1 py-0.5 font-mono text-[9px] font-semibold',
                sshEnvTag === 'prod'
                  ? 'bg-status-deleted/15 text-status-deleted'
                  : sshEnvTag === 'staging'
                    ? 'bg-status-modified/15 text-status-modified'
                    : 'bg-status-added/15 text-status-added',
              ].join(' ')}
            >
              {t(
                `terminal.sshEnv${sshEnvTag === 'prod' ? 'Prod' : sshEnvTag === 'staging' ? 'Staging' : 'Dev'}`,
              )}
            </span>
          ) : null}
          {relCwd ? (
            <span
              data-tooltip={pane.liveCwd ?? undefined}
              className="hidden max-w-[160px] truncate rounded-[4px] bg-surface/65 px-1.5 py-0.5 font-mono text-[10px] text-muted sm:inline"
            >
              {relCwd}
            </span>
          ) : null}
          {pane.activePorts.slice(0, 2).map((port) => (
            <button
              key={port}
              type="button"
              aria-label={t('titlebar.port.aria', { port })}
              data-tooltip={`http://localhost:${port}`}
              onClick={(e) => {
                e.stopPropagation();
                void openExternalUrl(`http://localhost:${port}`);
              }}
              className="inline-flex cursor-pointer items-center gap-0.5 rounded-[4px] border border-subtle px-1 text-[10px] text-accent-alt tabular-nums-strict hover:border-strong"
            >
              <SkinIcon name="port-live" size={14} packId={packId} />
              <span>:{port}</span>
            </button>
          ))}
        </div>

        <div
          className={[
            'flex items-center gap-1 transition-opacity',
            isFocused
              ? 'opacity-65 group-hover/pane:opacity-100'
              : 'opacity-0 group-hover/pane:opacity-100',
          ].join(' ')}
        >
          <button
            type="button"
            aria-label={t('pane.splitRightAria')}
            aria-disabled={!splitRightCheck.allowed}
            data-tooltip={splitRightTooltip}
            data-tooltip-keys={
              splitRightCheck.allowed
                ? encodeTooltipKeys(getShortcutKeycaps('terminal.splitRight'))
                : undefined
            }
            onClick={(e) => {
              e.stopPropagation();
              if (!splitRightCheck.allowed) return;
              splitPane(paneId, 'horizontal');
            }}
            className={[
              'rounded-[4px] p-0.5 text-muted',
              splitRightCheck.allowed
                ? 'cursor-pointer hover:bg-hover hover:text-primary'
                : 'cursor-not-allowed opacity-35',
            ].join(' ')}
          >
            <SkinIcon name="split-horizontal" size={14} packId={packId} />
          </button>
          <button
            type="button"
            aria-label={t('pane.splitDownAria')}
            aria-disabled={!splitDownCheck.allowed}
            data-tooltip={splitDownTooltip}
            data-tooltip-keys={
              splitDownCheck.allowed
                ? encodeTooltipKeys(getShortcutKeycaps('terminal.splitDown'))
                : undefined
            }
            onClick={(e) => {
              e.stopPropagation();
              if (!splitDownCheck.allowed) return;
              splitPane(paneId, 'vertical');
            }}
            className={[
              'rounded-[4px] p-0.5 text-muted',
              splitDownCheck.allowed
                ? 'cursor-pointer hover:bg-hover hover:text-primary'
                : 'cursor-not-allowed opacity-35',
            ].join(' ')}
          >
            <SkinIcon name="split-vertical" size={14} packId={packId} />
          </button>
          {canZoom ? (
            <button
              type="button"
              aria-label={t(isZoomed ? 'pane.unzoomAria' : 'pane.zoomAria')}
              data-tooltip={t(isZoomed ? 'pane.unzoomAria' : 'pane.zoomAria')}
              data-tooltip-keys={encodeTooltipKeys(getShortcutKeycaps('terminal.toggleZoom'))}
              onClick={(e) => {
                e.stopPropagation();
                toggleZoomPane(paneId);
              }}
              className={[
                'cursor-pointer rounded-[4px] p-0.5 transition-colors',
                isZoomed
                  ? 'bg-active text-accent-alt'
                  : 'text-muted hover:bg-hover hover:text-primary',
              ].join(' ')}
            >
              <SkinIcon name={isZoomed ? 'pane-unzoom' : 'pane-zoom'} size={14} packId={packId} />
            </button>
          ) : null}
          {canClose ? (
            <button
              type="button"
              aria-label={t('pane.closeAria')}
              data-tooltip={t('pane.closeAria')}
              data-tooltip-keys={encodeTooltipKeys(getShortcutKeycaps('terminal.closePane'))}
              onClick={(e) => {
                e.stopPropagation();
                handleClose();
              }}
              className="cursor-pointer rounded-[4px] p-0.5 text-muted hover:bg-hover hover:text-status-deleted"
            >
              <SkinIcon name="close" size={14} packId={packId} />
            </button>
          ) : null}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        {pane.mode === 'terminal' && pane.launchSpec ? (
          <XtermPane
            paneId={paneId}
            projectRoot={workspaceRoot}
            windowLabel={windowLabel}
            launchSpec={pane.launchSpec}
            initialCwd={pane.initialCwd}
            canZoom={canZoom}
            isZoomed={isZoomed}
            isTabVisible={isTabVisible}
            isFocused={isFocused}
            canSplitRight={splitRightCheck.allowed}
            canSplitDown={splitDownCheck.allowed}
          />
        ) : (
          <QuickLauncher paneId={paneId} isFocused={isFocused} />
        )}
      </div>
    </div>
  );
}
