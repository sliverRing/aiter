import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { CliPreset, DetectResult } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { gitWorktreeCreate, normalizeIpcError } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { CliBrandEmblem, SkinIcon } from '@/design-system/icons';
import { hasOpenModalInStack, Keycap, SkinAmbientStage } from '@/design-system/primitives';
import { useHistoryStore } from '@/features/history';
import { usePresetStore } from '@/features/presets';
import { useRemoteStore } from '@/features/remote';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { useDraftStore } from './draftStore';
import { ResumeSkeletonCard } from './ResumeSkeletonCard';
import { useTerminalStore } from './store';
import { nextDefaultWorktreeBranch } from './storeHelpers';
import { registerPaneFocusTarget } from './xtermHelpers';

export interface QuickLauncherProps {
  paneId: string;
  isFocused: boolean;
}

/**
 * Centered, borderless tonal launchpad shown inside empty launcher panes
 * or restored workspace skeletons.
 */
export function QuickLauncher({ paneId, isFocused }: QuickLauncherProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const chromeStyle = useSkinStore((s) => s.activeSkin.meta.chromeStyle);
  const fxEnabled = useSkinStore((s) => s.fxEnabled);
  const pane = useTerminalStore((s) => s.panes[paneId]);
  const launchPanePreset = useTerminalStore((s) => s.launchPanePreset);
  const showToast = useToastStore((s) => s.showToast);

  const presets = usePresetStore((s) => s.presets);
  const detectMap = usePresetStore((s) => s.detectMap);
  const isDetecting = usePresetStore((s) => s.isDetecting);
  const rescanPresets = usePresetStore((s) => s.rescanPresets);
  const handleLocateBinary = usePresetStore((s) => s.locatePresetBinary);
  const openPathRegisterModal = usePresetStore((s) => s.openPathRegisterModal);
  const openInstallModal = usePresetStore((s) => s.openInstallModal);
  const getPresetById = usePresetStore((s) => s.getPresetById);

  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot) ?? '';
  const projectConfig = useWorkspaceStore((s) => s.projectConfig);
  const toggleAutoLaunchPreset = useWorkspaceStore((s) => s.toggleAutoLaunchPreset);
  const usedWorktreeBranchesKey = useTerminalStore((s) =>
    Object.values(s.panes)
      .map((p) => p.worktreeBranch?.trim() ?? '')
      .filter(Boolean)
      .join('\n'),
  );
  const branchEditedRef = useRef(false);
  const [showUnavailable, setShowUnavailable] = useState(false);
  const [useWorktree, setUseWorktree] = useState(false);
  const [worktreeBranch, setWorktreeBranch] = useState(() =>
    nextDefaultWorktreeBranch(usedWorktreeBranchesKey ? usedWorktreeBranchesKey.split('\n') : []),
  );
  const [creatingWorktree, setCreatingWorktree] = useState(false);

  useEffect(() => {
    if (branchEditedRef.current) return;
    const branches = usedWorktreeBranchesKey ? usedWorktreeBranchesKey.split('\n') : [];
    setWorktreeBranch(nextDefaultWorktreeBranch(branches));
  }, [usedWorktreeBranchesKey]);

  const hosts = useRemoteStore((s) => s.hosts);
  const dockerContainers = useRemoteStore((s) => s.dockerContainers);
  const loadHosts = useRemoteStore((s) => s.loadHosts);
  const loadDocker = useRemoteStore((s) => s.loadDocker);
  const setRemoteManagerOpen = useRemoteStore((s) => s.setManagerOpen);
  const launchSshInPane = useTerminalStore((s) => s.launchSshInPane);
  const openDockerSession = useTerminalStore((s) => s.openDockerSession);

  useEffect(() => {
    void loadHosts(workspaceKind === 'local-project' ? projectRoot : null);
    void loadDocker();
  }, [loadHosts, loadDocker, projectRoot, workspaceKind]);

  const connectableHosts = useMemo(() => {
    const servers = hosts.filter((h) => h.role === 'server');
    if (workspaceKind === 'scratch-home' || workspaceKind === 'ssh-workbench') {
      return [...servers].sort((a, b) => (b.lastConnectedAtMs ?? 0) - (a.lastConnectedAtMs ?? 0));
    }
    return servers;
  }, [hosts, workspaceKind]);

  const launchPresetWithOptionalWorktree = useCallback(
    async (preset: CliPreset, detect?: DetectResult) => {
      if (!useWorktree || workspaceKind !== 'local-project' || !projectRoot) {
        launchPanePreset(paneId, preset, false, detect);
        return;
      }
      if (creatingWorktree) return;
      setCreatingWorktree(true);
      try {
        const existingBranches = usedWorktreeBranchesKey ? usedWorktreeBranchesKey.split('\n') : [];
        const cleanBranch = worktreeBranch.trim() || nextDefaultWorktreeBranch(existingBranches);
        const created = await gitWorktreeCreate({
          projectRoot,
          branchName: cleanBranch,
          baseRef: null,
        });
        branchEditedRef.current = false;
        setWorktreeBranch(nextDefaultWorktreeBranch([...existingBranches, created.branch]));
        launchPanePreset(paneId, preset, false, detect, null, {
          root: created.path,
          branch: created.branch,
        });
      } catch (err: unknown) {
        showToast(formatAppError(normalizeIpcError(err), t), 'error');
      } finally {
        setCreatingWorktree(false);
      }
    },
    [
      creatingWorktree,
      launchPanePreset,
      paneId,
      projectRoot,
      showToast,
      t,
      usedWorktreeBranchesKey,
      useWorktree,
      worktreeBranch,
      workspaceKind,
    ],
  );

  const customPresets = projectConfig?.customPresets ?? [];
  const enabledBuiltins = useMemo(
    () => presets.filter((p) => p.enabled).sort((a, b) => a.order - b.order),
    [presets],
  );
  const shellPreset = useMemo(
    () => enabledBuiltins.find((p) => p.id === 'shell') ?? null,
    [enabledBuiltins],
  );
  const installedPresets = useMemo(
    () =>
      enabledBuiltins.filter(
        (p) => p.id !== 'shell' && (p.detectBin ? detectMap[p.id]?.installed === true : true),
      ),
    [enabledBuiltins, detectMap],
  );
  const unavailablePresets = useMemo(
    () =>
      enabledBuiltins.filter(
        (p) => p.id !== 'shell' && Boolean(p.detectBin) && detectMap[p.id]?.installed !== true,
      ),
    [enabledBuiltins, detectMap],
  );
  const enabledCustom = useMemo(
    () => customPresets.filter((p) => p.enabled).sort((a, b) => a.order - b.order),
    [customPresets],
  );
  const quickCards = useMemo(
    () => [...installedPresets, ...enabledCustom, ...(shellPreset ? [shellPreset] : [])],
    [installedPresets, enabledCustom, shellPreset],
  );

  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (pane?.mode !== 'launcher') return;
    return registerPaneFocusTarget(paneId, () => {
      const el = containerRef.current;
      if (!el) return;
      if (typeof document !== 'undefined' && el.contains(document.activeElement)) return;
      el.focus({ preventScroll: true });
    });
  }, [pane?.mode, paneId]);

  useEffect(() => {
    if (!isFocused || pane?.mode !== 'launcher') return;
    const el = containerRef.current;
    if (el && typeof document !== 'undefined' && !el.contains(document.activeElement)) {
      el.focus({ preventScroll: true });
    }
  }, [isFocused, pane?.mode]);

  useEffect(() => {
    if (!isFocused || pane?.mode !== 'launcher') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const ws = useWorkspaceStore.getState();
      if (
        hasOpenModalInStack() ||
        ws.settingsOpen ||
        ws.skinSwitcherOpen ||
        ws.quickOpenVisible ||
        ws.commandPaletteVisible ||
        ws.confirmRequest !== null ||
        useDraftStore.getState().open ||
        useHistoryStore.getState().open ||
        usePresetStore.getState().isPresetModalOpen()
      ) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      const idx = Number.parseInt(e.key, 10) - 1;
      if (idx >= 0 && idx < quickCards.length) {
        const chosen = quickCards[idx];
        if (chosen) {
          e.preventDefault();
          void launchPresetWithOptionalWorktree(
            chosen,
            usePresetStore.getState().detectMap[chosen.id],
          );
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFocused, pane?.mode, quickCards, launchPresetWithOptionalWorktree]);

  if (!pane) return null;
  if (pane.mode === 'resume-skeleton') {
    const resumePreset = getPresetById(pane.resumePresetId, customPresets) ?? shellPreset;
    return (
      <ResumeSkeletonCard
        paneId={paneId}
        paneTitle={pane.title}
        preset={resumePreset}
        liveCwd={pane.liveCwd}
        aiSessionId={pane.aiSessionId}
        ghostTailLines={pane.ghostTailLines}
        fallbackReason={pane.resumeFallbackReason}
      />
    );
  }

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      className="relative flex h-full w-full flex-col overflow-auto px-6 py-8 outline-none"
    >
      <SkinAmbientStage variant="subtle" chromeStyle={chromeStyle} fxEnabled={fxEnabled} />
      <div className="relative z-10 mx-auto my-auto flex w-full max-w-[660px] flex-col gap-5">
        <div className="flex items-center justify-between gap-4 px-1">
          <h2 className="font-display text-[15px] font-semibold tracking-tight text-primary">
            {t('launcher.headline')}
          </h2>
          <button
            type="button"
            disabled={isDetecting}
            onClick={() => void rescanPresets()}
            className="flex shrink-0 items-center gap-1.5 rounded-skin-sm px-2.5 py-1.5 text-[11px] text-secondary transition-colors hover:bg-hover hover:text-primary disabled:opacity-50"
          >
            <SkinIcon
              name="resume-session"
              size={14}
              packId={packId}
              className={isDetecting ? 'animate-spin' : undefined}
            />
            <span>{t('launcher.rescanEnv')}</span>
          </button>
        </div>

        {workspaceKind === 'local-project' && projectRoot ? (
          <div className="flex flex-wrap items-center gap-2 rounded-skin-sm border border-subtle bg-surface/55 px-3 py-1.5 text-[11px]">
            <button
              type="button"
              onClick={() => setUseWorktree((v) => !v)}
              className={[
                'inline-flex cursor-pointer items-center gap-1.5 font-medium transition-colors',
                useWorktree ? 'text-accent-alt' : 'text-secondary hover:text-primary',
              ].join(' ')}
            >
              <SkinIcon name="git-changes" size={14} packId={packId} />
              <span>{t('launcher.worktreeToggleLabel')}</span>
            </button>
            {useWorktree ? (
              <input
                type="text"
                value={worktreeBranch}
                onChange={(e) => {
                  branchEditedRef.current = true;
                  setWorktreeBranch(e.target.value);
                }}
                placeholder={t('launcher.worktreeBranchPlaceholder')}
                aria-label={t('launcher.worktreeBranchAria')}
                className="min-w-[160px] flex-1 rounded-skin-sm border border-subtle bg-surface px-2 py-0.5 font-mono text-[11px] text-primary outline-none focus:border-accent-alt"
              />
            ) : (
              <span className="text-[10.5px] text-muted">{t('launcher.worktreeHint')}</span>
            )}
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {quickCards.map((preset, idx) => {
            const isPinned = projectConfig?.autoLaunchPresetId === preset.id;
            const detect = detectMap[preset.id];
            const isOutsidePath = detect?.status === 'foundOutsidePath' && detect.missingPathDir;
            return (
              <div
                key={preset.id}
                data-cli-brand={preset.icon}
                style={{ '--stagger-idx': idx } as CSSProperties}
                className="launcher-card stagger-item group relative flex items-center rounded-skin-lg"
              >
                <button
                  type="button"
                  disabled={creatingWorktree}
                  onClick={() => void launchPresetWithOptionalWorktree(preset, detect)}
                  className="flex min-w-0 flex-1 items-center gap-3.5 rounded-skin-lg py-3.5 pl-4 pr-2 text-left outline-none focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-60"
                >
                  <CliBrandEmblem icon={preset.icon} size="lg" showReadyDot />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate font-display text-[13px] font-semibold text-primary">
                        {preset.name}
                      </span>
                      {isPinned ? (
                        <span className="shrink-0 rounded-full bg-accent/20 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                          {t('launcher.pinnedBadge')}
                        </span>
                      ) : null}
                      {isOutsidePath ? (
                        <span className="shrink-0 rounded-[4px] bg-active px-1.5 py-0.5 text-[10px] font-medium text-accent-alt">
                          {t('launcher.outsidePathBadge')}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 truncate font-mono text-[11px] text-secondary opacity-75">
                      {preset.id === 'shell'
                        ? t('launcher.shellDesc')
                        : detect?.binPath || preset.command}
                    </p>
                  </div>
                </button>
                <div className="flex shrink-0 items-center gap-1.5 pr-3.5">
                  {isOutsidePath && detect?.missingPathDir ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openPathRegisterModal(detect.missingPathDir ?? '');
                      }}
                      className="glass-pill cursor-pointer rounded-skin-sm px-2 py-0.5 text-[10px] font-medium text-accent-alt hover:text-primary"
                    >
                      {t('launcher.registerPathBtn')}
                    </button>
                  ) : null}
                  {projectConfig ? (
                    <button
                      type="button"
                      onClick={() => void toggleAutoLaunchPreset(preset.id)}
                      aria-label={
                        isPinned ? t('launcher.unpinDefaultAria') : t('launcher.pinDefaultAria')
                      }
                      data-tooltip={
                        isPinned ? t('launcher.unpinDefaultAria') : t('launcher.pinDefaultAria')
                      }
                      className={[
                        'rounded-skin-sm p-1 transition-opacity',
                        isPinned
                          ? 'text-accent opacity-100'
                          : 'text-muted opacity-0 group-hover:opacity-100 hover:bg-hover hover:text-primary',
                      ].join(' ')}
                    >
                      <SkinIcon name="pin-default" size={14} packId={packId} />
                    </button>
                  ) : null}
                  {idx < 9 ? <Keycap keys={[String(idx + 1)]} /> : null}
                </div>
              </div>
            );
          })}
        </div>

        {unavailablePresets.length > 0 ? (
          <div className="flex flex-col gap-2 px-1">
            <button
              type="button"
              onClick={() => setShowUnavailable((prev) => !prev)}
              className="flex items-center gap-1.5 self-start rounded-skin-sm py-0.5 text-[11px] text-muted transition-colors hover:text-secondary"
            >
              <SkinIcon
                name="chevron-right"
                size={14}
                packId={packId}
                className={[
                  'transition-transform duration-150',
                  showUnavailable ? 'rotate-90' : 'rotate-0',
                ].join(' ')}
              />
              <span>
                {t('launcher.sectionUnavailable')} ({unavailablePresets.length})
              </span>
            </button>
            <div
              className={['accordion-grid', !showUnavailable ? 'pointer-events-none' : ''].join(
                ' ',
              )}
              data-open={showUnavailable ? 'true' : 'false'}
              aria-hidden={!showUnavailable}
            >
              <div>
                <div className="grid grid-cols-1 gap-2 pt-0.5 sm:grid-cols-2">
                  {unavailablePresets.map((preset) => (
                    <div
                      key={preset.id}
                      className="flex items-center justify-between gap-2 rounded-skin-md bg-surface/60 px-3 py-2"
                    >
                      <div className="flex min-w-0 items-center gap-2.5 opacity-75">
                        <CliBrandEmblem icon={preset.icon} size="sm" muted />
                        <div className="min-w-0">
                          <p className="truncate text-[12px] font-medium text-secondary">
                            {preset.name}
                          </p>
                          <p className="truncate text-[10px] text-muted">
                            {t('launcher.notInstalled')}
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {preset.builtin && preset.id !== 'shell' ? (
                          <button
                            type="button"
                            onClick={() => openInstallModal(paneId, preset)}
                            className="glass-pill cursor-pointer rounded-skin-sm px-2 py-0.5 text-[10px] font-medium text-accent-alt hover:text-primary"
                          >
                            {t('launcher.installBtn')}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => void handleLocateBinary(preset)}
                          className="glass-pill cursor-pointer rounded-skin-sm px-2 py-0.5 text-[10px] text-secondary hover:text-primary"
                        >
                          {t('launcher.locateBinBtn')}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {workspaceKind === 'local-project' &&
        connectableHosts.length === 0 &&
        dockerContainers.length === 0 ? (
          <div className="flex items-center justify-end px-1">
            <button
              type="button"
              onClick={() => setRemoteManagerOpen(true, 'hosts')}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-skin-sm px-2 py-1 text-[11px] text-muted transition-colors hover:bg-hover hover:text-secondary"
            >
              <SkinIcon name="remote-server" size={14} packId={packId} />
              <span>{t('launcher.linkProjectHostBtn')}</span>
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-2 px-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-muted">
                {t('launcher.remoteSectionTitle')}
              </span>
              <button
                type="button"
                onClick={() => setRemoteManagerOpen(true, 'hosts')}
                className="glass-pill cursor-pointer rounded-skin-sm px-2 py-0.5 text-[10px] text-secondary hover:text-primary"
              >
                {t('launcher.manageHostsBtn')}
              </button>
            </div>
            {connectableHosts.length > 0 || dockerContainers.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {connectableHosts.slice(0, 6).map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    onClick={() => launchSshInPane(paneId, h)}
                    className="glass-pill inline-flex cursor-pointer items-center gap-1.5 rounded-skin-sm px-2.5 py-1 text-[11px] text-primary hover:border-strong"
                  >
                    <SkinIcon
                      name="remote-server"
                      size={14}
                      packId={packId}
                      className="text-accent-alt"
                    />
                    <span className="truncate font-medium">{h.name}</span>
                    {h.envTag ? (
                      <span
                        className={
                          h.envTag === 'prod'
                            ? 'font-mono text-[9px] text-status-deleted'
                            : 'font-mono text-[9px] text-muted'
                        }
                      >
                        {h.envTag.toUpperCase()}
                      </span>
                    ) : null}
                  </button>
                ))}
                {dockerContainers.slice(0, 4).map((ctr) => (
                  <button
                    key={ctr.id}
                    type="button"
                    onClick={() => openDockerSession(ctr, 'active')}
                    className="glass-pill inline-flex cursor-pointer items-center gap-1.5 rounded-skin-sm px-2.5 py-1 text-[11px] text-secondary hover:border-strong hover:text-primary"
                  >
                    <SkinIcon
                      name="docker-container"
                      size={14}
                      packId={packId}
                      className="text-accent-alt"
                    />
                    <span className="truncate">{ctr.name}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
