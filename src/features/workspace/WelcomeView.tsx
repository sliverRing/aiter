import type { CSSProperties } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { useI18n } from '@/core/i18n';
import { getShortcutKeycaps, isMacPlatform } from '@/core/shortcuts/registry';
import { abbreviatePath } from '@/core/utils';
import { SkinBrandEmblem, SkinIcon } from '@/design-system/icons';
import { IconButton, Keycap, SkinAmbientStage } from '@/design-system/primitives';
import { usePeerLinkStore } from '@/features/peer-link';
import { WindowCaptionControls, WindowMenuBar, useWindowFullscreen } from '@/features/shell';
import { CustomBackgroundStage, useSkinStore } from '@/skins';
import { useWorkspaceStore } from './store';

export interface WelcomeViewProps {
  onOpenHistory?: (() => void) | undefined;
}

/**
 * Calm, borderless Modern Flat welcome stage separating controls from content
 * via skin tonal hierarchy without chrome hairlines or drop shadows.
 */
export function WelcomeView({ onOpenHistory }: WelcomeViewProps) {
  const { t } = useI18n();
  const isFullscreen = useWindowFullscreen();
  const showTrafficLights = isMacPlatform() && !isFullscreen;
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const chromeStyle = useSkinStore((s) => s.activeSkin.meta.chromeStyle);
  const activeSkinName = useSkinStore((s) => s.activeSkin.meta.name);
  const fxEnabled = useSkinStore((s) => s.fxEnabled);
  const openSettings = useWorkspaceStore((s) => s.openSettings);
  const settingsOpen = useWorkspaceStore((s) => s.settingsOpen);
  const shortcutsModalOpen = useWorkspaceStore((s) => s.shortcutsModalOpen);
  const openShortcutsModal = useWorkspaceStore((s) => s.openShortcutsModal);
  const closeShortcutsModal = useWorkspaceStore((s) => s.closeShortcutsModal);
  const setSkinSwitcherOpen = useWorkspaceStore((s) => s.setSkinSwitcherOpen);
  const peerModalOpen = usePeerLinkStore((s) => s.modalOpen);
  const setPeerModalOpen = usePeerLinkStore((s) => s.setModalOpen);
  const panicDisconnectPeers = usePeerLinkStore((s) => s.panicDisconnect);
  const [peerConnectedCount, kvmActiveTargetName] = usePeerLinkStore(
    useShallow((s) => {
      const snap = s.snapshot;
      if (!snap) return [0, null] as const;
      const connected = snap.trustedPeers.filter((p) => p.connected && p.signatureValid).length;
      return [connected, snap.kvm.activeTargetName] as const;
    }),
  );

  const recentProjects = useWorkspaceStore((s) => s.recentProjects);
  const homeDir = useWorkspaceStore((s) => s.homeDir);
  const enterScratchHome = useWorkspaceStore((s) => s.enterScratchHome);
  const enterDatabaseWorkbench = useWorkspaceStore((s) => s.enterDatabaseWorkbench);
  const enterSshWorkbench = useWorkspaceStore((s) => s.enterSshWorkbench);
  const browseAndOpenProject = useWorkspaceStore((s) => s.browseAndOpenProject);
  const openProjectPath = useWorkspaceStore((s) => s.openProjectPath);
  const removeRecent = useWorkspaceStore((s) => s.removeRecent);

  return (
    <div className="welcome-stage workspace-enter relative flex h-screen w-screen flex-col overflow-hidden">
      <CustomBackgroundStage slot="welcome" />
      <SkinAmbientStage variant="hero" chromeStyle={chromeStyle} fxEnabled={fxEnabled} />

      <header
        className={[
          'relative z-20 flex h-titlebar w-full shrink-0 items-center select-none',
          isMacPlatform() ? 'pr-3' : 'px-2',
        ].join(' ')}
      >
        <WindowMenuBar hasSidebar={false} />
        <div
          data-tauri-drag-region
          className={['h-full flex-1', showTrafficLights ? 'min-w-traffic-safe' : ''].join(' ')}
        />
        <div data-tauri-drag-region="false" className="flex shrink-0 items-center gap-1.5">
          {onOpenHistory ? (
            <IconButton
              label={t('welcome.historyAria')}
              shortcut={getShortcutKeycaps('workspace.historyCenter')}
              onClick={onOpenHistory}
            >
              <SkinIcon name="resume-session" size={14} packId={packId} />
            </IconButton>
          ) : null}
          {peerConnectedCount > 0 || kvmActiveTargetName ? (
            <div
              data-active={peerModalOpen ? 'true' : 'false'}
              className={[
                'glass-pill inline-flex h-[24px] items-center gap-1 rounded-skin-sm pl-2 pr-1 text-[10.5px] font-medium text-primary',
                peerModalOpen ? 'border-strong bg-active' : '',
              ].join(' ')}
            >
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-added" />
              <button
                type="button"
                aria-label={t('titlebar.peerLinkAria')}
                onClick={() => setPeerModalOpen(!peerModalOpen)}
                className="cursor-pointer truncate hover:text-accent-alt"
              >
                {kvmActiveTargetName
                  ? t('titlebar.peerKvmActive', { name: kvmActiveTargetName })
                  : t('titlebar.peerConnectedCount', { count: peerConnectedCount })}
              </button>
              <button
                type="button"
                onClick={() => void panicDisconnectPeers()}
                className="ml-0.5 cursor-pointer rounded-[4px] px-1 py-0.5 text-[10px] text-status-deleted hover:bg-hover"
              >
                {t('titlebar.peerPanicBtn')}
              </button>
            </div>
          ) : (
            <IconButton
              label={t('titlebar.peerLinkAria')}
              shortcut={getShortcutKeycaps('workspace.peerLink')}
              active={peerModalOpen}
              onClick={() => setPeerModalOpen(!peerModalOpen)}
            >
              <SkinIcon name="peer-link" size={14} packId={packId} />
            </IconButton>
          )}
          <IconButton
            label={t('titlebar.shortcutsAria')}
            shortcut={getShortcutKeycaps('workspace.shortcutsModal')}
            active={shortcutsModalOpen}
            onClick={() => {
              if (shortcutsModalOpen) closeShortcutsModal();
              else openShortcutsModal('welcome');
            }}
          >
            <SkinIcon name="keyboard-shortcuts" size={14} packId={packId} />
          </IconButton>
          <IconButton
            label={t('titlebar.settingsAria')}
            shortcut={getShortcutKeycaps('workspace.settings')}
            active={settingsOpen}
            onClick={() => openSettings('appearance')}
          >
            <SkinIcon name="settings" size={14} packId={packId} />
          </IconButton>
        </div>
        <WindowCaptionControls />
      </header>

      <main className="relative z-10 flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 py-8">
        <div className="my-auto flex w-full max-w-[520px] flex-col items-center">
          <div className="flex flex-col items-center text-center">
            <SkinBrandEmblem size={52} chromeStyle={chromeStyle} />
            <h1 className="mt-3 font-display text-[22px] font-semibold tracking-tight text-primary">
              {t('app.name')}
            </h1>
          </div>

          <div className="mt-7 w-full">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => void browseAndOpenProject('replace')}
                className="welcome-cta-flat flex min-h-[68px] w-full flex-col justify-between gap-2 rounded-skin-lg px-4 py-3 text-left text-[13px] font-medium text-primary"
              >
                <span className="flex w-full items-center justify-between gap-2">
                  <SkinIcon
                    name="project-folder"
                    size={18}
                    packId={packId}
                    className="shrink-0 text-accent-alt"
                  />
                  <Keycap keys={getShortcutKeycaps('workspace.openProject')} />
                </span>
                <span className="truncate">{t('welcome.openFolder')}</span>
              </button>
              <button
                type="button"
                data-welcome-db-workbench="true"
                onClick={() => enterDatabaseWorkbench()}
                className="welcome-cta-secondary flex min-h-[68px] w-full flex-col justify-between gap-2 rounded-skin-lg px-4 py-3 text-left text-[13px] font-medium text-secondary hover:text-primary"
              >
                <span className="flex w-full items-center justify-between gap-2">
                  <SkinIcon
                    name="database"
                    size={18}
                    packId={packId}
                    className="shrink-0 text-accent-alt"
                  />
                  <Keycap keys={getShortcutKeycaps('workspace.databasePanel')} />
                </span>
                <span className="truncate">{t('welcome.openDbWorkbench')}</span>
              </button>
              <button
                type="button"
                onClick={() => enterScratchHome(homeDir)}
                className="welcome-cta-secondary flex min-h-[68px] w-full flex-col justify-between gap-2 rounded-skin-lg px-4 py-3 text-left text-[13px] font-medium text-secondary hover:text-primary"
              >
                <span className="flex w-full items-center justify-between gap-2">
                  <SkinIcon
                    name="cli-shell"
                    size={18}
                    packId={packId}
                    className="shrink-0 text-accent-alt"
                  />
                  <Keycap keys={getShortcutKeycaps('workspace.newScratch')} />
                </span>
                <span className="truncate">{t('welcome.openScratch')}</span>
              </button>
              <button
                type="button"
                data-welcome-ssh-workbench="true"
                onClick={() => enterSshWorkbench()}
                className="welcome-cta-secondary flex min-h-[68px] w-full flex-col justify-between gap-2 rounded-skin-lg px-4 py-3 text-left text-[13px] font-medium text-secondary hover:text-primary"
              >
                <span className="flex w-full items-center justify-between gap-2">
                  <SkinIcon
                    name="remote-server"
                    size={18}
                    packId={packId}
                    className="shrink-0 text-accent-alt"
                  />
                  <Keycap keys={getShortcutKeycaps('workspace.sshManager')} />
                </span>
                <span className="truncate">{t('welcome.openSshWorkbench')}</span>
              </button>
            </div>
            <p className="mt-2.5 text-center text-[11px] text-muted">{t('welcome.dropHint')}</p>
          </div>

          {recentProjects.length > 0 ? (
            <section className="panel-content-enter mt-6 w-full">
              <h2 className="px-2.5 pb-1.5 font-display text-[11px] font-medium text-muted">
                {t('welcome.recentTitle')}
              </h2>
              <div className="max-h-[220px] space-y-0.5 overflow-y-auto">
                {recentProjects.map((item, idx) => (
                  <div
                    key={item.path}
                    style={{ '--stagger-idx': idx } as CSSProperties}
                    className="stagger-item skin-list-item group flex items-center justify-between gap-2 rounded-skin-md"
                  >
                    <button
                      type="button"
                      disabled={!item.exists}
                      onClick={() => void openProjectPath(item.path, 'replace')}
                      className="flex min-w-0 flex-1 items-center gap-3 py-2 pl-2 pr-1 text-left disabled:opacity-50"
                    >
                      <SkinIcon
                        name="folder-closed"
                        size={32}
                        strokeWidth={0.95}
                        packId={packId}
                        className="shrink-0 text-accent-alt"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-[13px] font-medium text-primary">
                            {item.name}
                          </span>
                          {item.gitBranch ? (
                            <span className="shrink-0 rounded-full border border-subtle bg-hover px-2 py-0.5 text-[10px] font-medium text-secondary">
                              {item.gitBranch}
                            </span>
                          ) : null}
                          {!item.exists ? (
                            <span className="text-[11px] text-status-deleted">
                              {t('welcome.missingDir')}
                            </span>
                          ) : null}
                        </div>
                        <div className="truncate font-mono text-[11px] text-muted">
                          {abbreviatePath(item.path)}
                        </div>
                      </div>
                    </button>
                    <div className="pointer-events-none flex items-center gap-1 pr-2 opacity-0 transition-opacity group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
                      <IconButton
                        label={t('welcome.openInNewWindow')}
                        disabled={!item.exists}
                        onClick={() => void openProjectPath(item.path, 'new-window')}
                      >
                        <SkinIcon name="detach-window" size={14} packId={packId} />
                      </IconButton>
                      <IconButton
                        label={t('welcome.removeRecent')}
                        onClick={() => void removeRecent(item.path)}
                      >
                        <SkinIcon name="close" size={14} packId={packId} />
                      </IconButton>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          <button
            type="button"
            onClick={() => setSkinSwitcherOpen(true)}
            className="glass-pill mt-5 inline-flex items-center gap-2 rounded-full border border-subtle px-3 py-1 text-[11px] text-secondary hover:border-strong hover:text-primary"
          >
            <SkinIcon name="skin-switcher" size={14} packId={packId} className="text-accent-alt" />
            <span>{activeSkinName}</span>
            <Keycap keys={getShortcutKeycaps('shell.skinSwitcher')} />
          </button>
        </div>
      </main>
    </div>
  );
}
