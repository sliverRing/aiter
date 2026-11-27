import { type DragEvent, useEffect, useRef, useState } from 'react';

import type { TurnCheckpoint } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import {
  clipboardWriteText,
  gitCheckpointList,
  gitCheckpointPreview,
  gitCheckpointRestore,
  gitWorktreeRemove,
  normalizeIpcError,
  openExternalUrl,
} from '@/core/ipc';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { useToastStore } from '@/core/toast';
import { formatRelativeCwd } from '@/core/utils';
import { SkinIcon } from '@/design-system/icons';
import { FloatingMenu, StatusDot, encodeTooltipKeys } from '@/design-system/primitives';
import { usePeekStore } from '@/features/peek';
import { usePresetStore } from '@/features/presets';
import { useTreeStore } from '@/features/sidebar';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { QuickLauncher } from './QuickLauncher';
import { XtermPane } from './XtermPane';
import { buildHandoffBriefPrompt, pickRivalAiPane } from './crossAgentHandoff';
import { useDraftStore } from './draftStore';
import {
  MAX_PANES_PER_TAB,
  type SplitCheckResult,
  type SplitGuardReason,
  collectLeafPaneIds,
} from './splitTree';
import { useTerminalStore } from './store';
import { canClosePaneInWorkspace } from './storeHelpers';
import { focusPaneDomSync } from './xtermHelpers';
import { readPaneTailSync } from './xtermHelpers';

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
  const canClose = useTerminalStore((s) => canClosePaneInWorkspace(s.tabs, s.panes, paneId));
  const focusPane = useTerminalStore((s) => s.focusPane);
  const splitPane = useTerminalStore((s) => s.splitPane);
  const toggleZoomPane = useTerminalStore((s) => s.toggleZoomPane);
  const countBusyInPane = useTerminalStore((s) => s.countBusyInPane);
  const closePaneForce = useTerminalStore((s) => s.closePaneForce);
  const injectPathToPane = useTerminalStore((s) => s.injectPathToPane);
  const setPaneCheckpoint = useTerminalStore((s) => s.setPaneCheckpoint);
  const renamePane = useTerminalStore((s) => s.renamePane);
  const isEditingTitle = useTerminalStore((s) => s.editingPaneId === paneId);
  const setEditingPaneId = useTerminalStore((s) => s.setEditingPaneId);
  const showToast = useToastStore((s) => s.showToast);
  const [titleDraft, setTitleDraft] = useState('');
  const renameActionRef = useRef<'idle' | 'committed' | 'cancelled'>('idle');

  useEffect(() => {
    if (isEditingTitle && pane) {
      renameActionRef.current = 'idle';
      setTitleDraft(pane.title);
    }
  }, [isEditingTitle, pane]);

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

  const checkpointRoot = pane.worktreeRoot ?? projectRoot;
  const undoBtnRef = useRef<HTMLButtonElement | null>(null);
  const [checkpointMenuOpen, setCheckpointMenuOpen] = useState(false);
  const [recentCheckpoints, setRecentCheckpoints] = useState<TurnCheckpoint[]>([]);

  const confirmAndRestoreCheckpoint = async (targetCpId: string) => {
    if (!checkpointRoot) return;
    const preview = await gitCheckpointPreview(checkpointRoot, targetCpId);
    if (preview.changes.length === 0) {
      showToast(t('terminal.undoTurnEmpty'), 'info');
      return;
    }
    const filesSummary = preview.changes
      .slice(0, 8)
      .map((c) => `• ${c.relPath}`)
      .join('\n');
    const more = preview.changes.length > 8 ? `\n(+${preview.changes.length - 8})` : '';
    const headNotice = preview.headMoved
      ? `${t('terminal.undoTurnHeadMoved', {
          summary: preview.headCommitSummary ?? '',
        })}\n\n`
      : '';
    requestConfirm({
      title: t('terminal.undoTurnTitle'),
      body: `${headNotice}${filesSummary}${more}`,
      onConfirm: () => {
        void gitCheckpointRestore(checkpointRoot, targetCpId)
          .then((restored) => {
            setPaneCheckpoint(paneId, null);
            void useTreeStore.getState().refreshGitStatus();
            const modifiedPaths = restored.changes.map((c) => c.relPath);
            void usePeekStore.getState().handleFsChanged(modifiedPaths, []);
            showToast(t('terminal.undoTurnDoneToast', { count: restored.changes.length }), 'info');
          })
          .catch((err: unknown) => {
            showToast(formatAppError(normalizeIpcError(err), t), 'error');
          });
      },
    });
  };

  const handleUndoTurn = async () => {
    const cpId = pane.latestCheckpointId;
    if (!cpId || !checkpointRoot) return;
    try {
      let chosenId = cpId;
      const initialPreview = await gitCheckpointPreview(checkpointRoot, cpId);
      if (initialPreview.changes.length === 0) {
        const all = await gitCheckpointList(checkpointRoot);
        const paneCps = all.filter((c) => c.paneId === paneId && c.id !== cpId).slice(0, 6);
        for (const cand of paneCps) {
          const p = await gitCheckpointPreview(checkpointRoot, cand.id);
          if (p.changes.length > 0) {
            chosenId = cand.id;
            break;
          }
        }
      }
      await confirmAndRestoreCheckpoint(chosenId);
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const handleOpenCheckpointMenu = async () => {
    if (!checkpointRoot) return;
    try {
      const all = await gitCheckpointList(checkpointRoot);
      const list = all.filter((c) => c.paneId === paneId).slice(0, 8);
      if (list.length > 0) {
        setRecentCheckpoints(list);
        setCheckpointMenuOpen(true);
      }
    } catch {
      // ignore
    }
  };

  const handleRemoveWorktree = () => {
    if (!projectRoot || !pane.worktreeRoot) return;
    const targetRoot = pane.worktreeRoot;
    const branchLabel = pane.worktreeBranch ?? targetRoot;
    requestConfirm({
      title: t('pane.worktreeRemoveTitle'),
      body: t('pane.worktreeRemoveBody', { branch: branchLabel }),
      onConfirm: () => {
        void gitWorktreeRemove(projectRoot, targetRoot, true)
          .then(() => {
            if (canClose) {
              closePaneForce(paneId);
            } else {
              useTerminalStore.getState().clearPaneWorktree(paneId);
            }
            showToast(t('pane.worktreeRemovedToast', { branch: branchLabel }), 'info');
          })
          .catch((err: unknown) => {
            showToast(formatAppError(normalizeIpcError(err), t), 'error');
          });
      },
    });
  };

  const handleHandoff = () => {
    if (pane.mode !== 'terminal') return;
    const tail = readPaneTailSync(paneId) ?? [];
    const prompt = buildHandoffBriefPrompt(pane.title, pane.liveCwd, tail);
    const term = useTerminalStore.getState();
    const activeTab = term.tabs.find((tab) => tab.id === term.activeTabId);
    const candidateIds = activeTab ? collectLeafPaneIds(activeTab.root) : [];
    const rival = pickRivalAiPane(term.panes, candidateIds, paneId, false);
    if (rival) {
      term.injectDraftToTarget(rival.id, prompt);
      term.focusPane(rival.id);
      showToast(t('terminal.handoffSentToast', { name: rival.title }), 'info');
      return;
    }
    void clipboardWriteText(prompt).catch(() => {});
    if (splitRightCheck.allowed) {
      term.splitPane(paneId, 'horizontal');
    }
    useDraftStore.getState().openDraft(prompt);
    showToast(t('terminal.handoffCopiedToast'), 'info');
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
      onMouseDownCapture={() => focusPane(paneId)}
      onContextMenuCapture={() => focusPane(paneId)}
      onMouseDown={(e) => {
        if (pane.mode === 'terminal' && !pane.searchOpen) {
          const target = e.target as HTMLElement | null;
          if (!target?.closest('.xterm, button, a, input, textarea, select, [role="button"]')) {
            e.preventDefault();
            focusPaneDomSync(paneId);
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
          'skin-pane-header relative flex h-pane-header w-full shrink-0 items-center justify-between px-2.5 text-[11px] select-none transition-colors',
          sshEnvTag === 'prod' ? 'border-t-2 border-t-status-deleted' : '',
          isFocused ? 'bg-drawer text-primary' : 'bg-sidebar/60 text-muted opacity-75',
        ].join(' ')}
      >
        {pane.progress && pane.progress.state !== 'clear' ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 right-0 left-0 h-[1.5px] overflow-hidden bg-subtle/25"
          >
            <div
              style={{
                width:
                  pane.progress.state === 'indeterminate'
                    ? '40%'
                    : `${Math.max(4, Math.min(100, pane.progress.percent ?? 100))}%`,
              }}
              className={[
                'h-full transition-[width] duration-200',
                pane.progress.state === 'error'
                  ? 'bg-status-deleted'
                  : pane.progress.state === 'paused'
                    ? 'bg-status-modified'
                    : pane.progress.state === 'indeterminate'
                      ? 'animate-pulse bg-accent-alt'
                      : 'bg-accent-alt',
              ].join(' ')}
            />
          </div>
        ) : pane.status === 'running' && pane.mode === 'terminal' ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 right-0 left-0 h-[1.5px] bg-accent/30"
          />
        ) : null}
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
          {isEditingTitle && pane.mode !== 'launcher' ? (
            <input
              type="text"
              // biome-ignore lint/a11y/noAutofocus: inline pane rename focuses immediately on double-click or context menu
              autoFocus
              value={titleDraft}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setTitleDraft(e.target.value)}
              onMouseDown={(e) => e.stopPropagation()}
              onBlur={() => {
                if (renameActionRef.current !== 'idle') return;
                renameActionRef.current = 'committed';
                renamePane(paneId, titleDraft);
                setEditingPaneId(null);
                requestAnimationFrame(() =>
                  window.dispatchEvent(new Event('aiter:focus-terminal')),
                );
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  renameActionRef.current = 'committed';
                  renamePane(paneId, titleDraft);
                  setEditingPaneId(null);
                  requestAnimationFrame(() =>
                    window.dispatchEvent(new Event('aiter:focus-terminal')),
                  );
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  renameActionRef.current = 'cancelled';
                  setEditingPaneId(null);
                  requestAnimationFrame(() =>
                    window.dispatchEvent(new Event('aiter:focus-terminal')),
                  );
                }
              }}
              placeholder={t('pane.renamePlaceholder')}
              className="skin-input h-[20px] w-[150px] px-1.5 font-display text-[11px] font-medium text-primary outline-none"
            />
          ) : (
            <span
              data-tooltip={
                pane.mode === 'launcher'
                  ? undefined
                  : `${pane.title} · ${t('pane.renameDoubleClickHint')}`
              }
              onDoubleClick={(e) => {
                if (pane.mode === 'launcher') return;
                e.preventDefault();
                e.stopPropagation();
                focusPane(paneId);
                setEditingPaneId(paneId);
              }}
              className={[
                'truncate font-display font-medium',
                pane.mode !== 'launcher' ? 'cursor-text' : '',
              ].join(' ')}
            >
              {pane.mode === 'launcher' ? t('launcher.newSessionTab') : pane.title}
            </span>
          )}
          {!isEditingTitle &&
          pane.mode === 'terminal' &&
          pane.oscTitle &&
          pane.oscTitle !== pane.title ? (
            <span
              data-tooltip={pane.oscTitle}
              className="hidden max-w-[180px] truncate text-[10px] text-muted md:inline"
            >
              · {pane.oscTitle}
            </span>
          ) : null}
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
          {pane.worktreeBranch ? (
            <span className="inline-flex max-w-[140px] shrink-0 items-center gap-1 rounded-[4px] border border-subtle bg-surface/80 px-1.5 py-0.5 font-mono text-[10px] text-accent-alt">
              <SkinIcon name="git-changes" size={14} packId={packId} />
              <span className="truncate">{pane.worktreeBranch}</span>
              {pane.worktreeRoot && projectRoot ? (
                <button
                  type="button"
                  aria-label={t('pane.worktreeRemoveAria')}
                  data-tooltip={t('pane.worktreeRemoveAria')}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleRemoveWorktree();
                  }}
                  className="cursor-pointer text-muted hover:text-status-deleted"
                >
                  <SkinIcon name="close" size={14} packId={packId} />
                </button>
              ) : null}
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
          {pane.mode === 'terminal' && pane.ptyId ? (
            <button
              type="button"
              aria-label={t('terminal.handoffAria')}
              data-tooltip={t('terminal.handoffAria')}
              onClick={(e) => {
                e.stopPropagation();
                handleHandoff();
              }}
              className="inline-flex cursor-pointer items-center gap-0.5 rounded-[4px] px-1 py-0.5 text-[10px] text-muted hover:bg-hover hover:text-accent-alt"
            >
              <SkinIcon name="send-to-terminal" size={14} packId={packId} />
            </button>
          ) : null}
          {pane.latestCheckpointId && checkpointRoot ? (
            <>
              <button
                ref={undoBtnRef}
                type="button"
                aria-label={t('terminal.undoTurnAria')}
                data-tooltip={t('terminal.undoTurnAria')}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleUndoTurn();
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  void handleOpenCheckpointMenu();
                }}
                className="inline-flex cursor-pointer items-center gap-0.5 rounded-[4px] px-1 py-0.5 text-[10px] text-muted hover:bg-hover hover:text-accent-alt"
              >
                <SkinIcon name="discard" size={14} packId={packId} />
                <span className="hidden lg:inline">{t('terminal.undoTurnBtn')}</span>
              </button>
              <FloatingMenu
                open={checkpointMenuOpen}
                onClose={() => setCheckpointMenuOpen(false)}
                anchorRef={undoBtnRef}
                align="end"
                minWidth={210}
              >
                {recentCheckpoints.map((cp, idx) => (
                  <button
                    key={cp.id}
                    type="button"
                    onClick={() => {
                      setCheckpointMenuOpen(false);
                      void confirmAndRestoreCheckpoint(cp.id).catch((err: unknown) => {
                        showToast(formatAppError(normalizeIpcError(err), t), 'error');
                      });
                    }}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-skin-sm px-2.5 py-1.5 text-left text-[11px] text-primary hover:bg-hover"
                  >
                    <span className="truncate font-mono">
                      #{idx + 1} · {cp.createdAt.slice(11, 19) || cp.id.slice(0, 8)}
                    </span>
                    <span className="shrink-0 text-[10px] text-muted">{cp.fileCount}</span>
                  </button>
                ))}
              </FloatingMenu>
            </>
          ) : null}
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
            paneIndex={paneIndex}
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
