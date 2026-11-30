import { useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { useI18n } from '@/core/i18n';
import { openExternalUrl } from '@/core/ipc';
import type { ShortcutSurfaceContext } from '@/core/shortcuts/contextualShortcuts';
import { getShortcutKeycaps, isMacPlatform } from '@/core/shortcuts/registry';
import { SkinIcon } from '@/design-system/icons';
import {
  FloatingMenu,
  IconButton,
  StatusDot,
  encodeTooltipKeys,
  useHorizontalTabStrip,
} from '@/design-system/primitives';
import { usePeerLinkStore } from '@/features/peer-link';
import { RemoteHostStatsBar, useRemoteStore } from '@/features/remote';
import {
  aggregateTabStatus,
  canCloseTabInWorkspace,
  collectLeafPaneIds,
  listAttentionPanes,
  useDraftStore,
  useTerminalStore,
} from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { WindowCaptionControls } from './WindowCaptionControls';
import { WindowMenuBar } from './WindowMenuBar';
import { captureCurrentShortcutContext } from './resolveWorkspaceShortcutContext';
import { useWindowFullscreen } from './useWindowFullscreen';

export function Titlebar() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);

  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot);
  const dbTerminalOpen = useWorkspaceStore((s) => s.dbTerminalOpen);
  const toggleDbTerminal = useWorkspaceStore((s) => s.toggleDbTerminal);
  const showRemoteStats = useWorkspaceStore((s) => s.showRemoteStats);
  const toggleShowRemoteStats = useWorkspaceStore((s) => s.toggleShowRemoteStats);
  const browseAndOpenProject = useWorkspaceStore((s) => s.browseAndOpenProject);
  const sidebarCollapsed = useWorkspaceStore((s) => s.sidebarCollapsed);
  const sidebarWidth = useWorkspaceStore((s) => s.sidebarWidth);
  const sidebarResizing = useWorkspaceStore((s) => s.sidebarResizing);
  const settingsOpen = useWorkspaceStore((s) => s.settingsOpen);
  const shortcutsModalOpen = useWorkspaceStore((s) => s.shortcutsModalOpen);
  const toggleSidebar = useWorkspaceStore((s) => s.toggleSidebar);
  const setQuickOpenVisible = useWorkspaceStore((s) => s.setQuickOpenVisible);
  const setCommandPaletteVisible = useWorkspaceStore((s) => s.setCommandPaletteVisible);
  const openShortcutsModal = useWorkspaceStore((s) => s.openShortcutsModal);
  const closeShortcutsModal = useWorkspaceStore((s) => s.closeShortcutsModal);
  const openSettings = useWorkspaceStore((s) => s.openSettings);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);
  const toggleDraft = useDraftStore((s) => s.toggleDraft);
  const closeDraft = useDraftStore((s) => s.closeDraft);
  const draftOpen = useDraftStore((s) => s.open);

  const tabs = useTerminalStore((s) => s.tabs);
  const setRemoteManagerOpen = useRemoteStore((s) => s.setManagerOpen);
  const remoteManagerOpen = useRemoteStore((s) => s.managerOpen);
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
  const activeTabId = useTerminalStore((s) => s.activeTabId);
  const createTab = useTerminalStore((s) => s.createTab);
  const selectTab = useTerminalStore((s) => s.selectTab);
  const renameTab = useTerminalStore((s) => s.renameTab);
  const reorderTab = useTerminalStore((s) => s.reorderTab);
  const countBusyInTab = useTerminalStore((s) => s.countBusyInTab);
  const closeTabForce = useTerminalStore((s) => s.closeTabForce);
  const closeOtherTabsForce = useTerminalStore((s) => s.closeOtherTabsForce);
  const jumpNextAttention = useTerminalStore((s) => s.jumpNextAttention);
  const livePorts = useTerminalStore(
    useShallow((s) =>
      Array.from(new Set(Object.values(s.panes).flatMap((pane) => pane.activePorts))).slice(0, 4),
    ),
  );
  const [attentionCount, attentionTooltip] = useTerminalStore(
    useShallow((s) => {
      const list = listAttentionPanes(s.tabs, s.panes);
      return [list.length, list.map((p) => p.title).join(' · ')] as const;
    }),
  );
  const tabMetaEntries = useTerminalStore(
    useShallow((s) =>
      s.tabs.map((tab) => {
        const status = aggregateTabStatus(tab, s.panes);
        const hasUnread = collectLeafPaneIds(tab.root).some((id) =>
          Boolean(s.panes[id]?.unreadAttention),
        );
        const canClose = canCloseTabInWorkspace(s.tabs, s.panes, tab.id);
        return `${status}|${hasUnread ? '1' : '0'}|${canClose ? '1' : '0'}`;
      }),
    ),
  );

  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const renameActionRef = useRef<'idle' | 'committed' | 'cancelled'>('idle');
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);
  const [dragOverTabId, setDragOverTabId] = useState<string | null>(null);
  const [viewMenu, setViewMenu] = useState<{ tabId: string; x: number; y: number } | null>(null);
  const pendingShortcutCtxRef = useRef<ShortcutSurfaceContext | null>(null);
  const tabStrip = useHorizontalTabStrip({
    activeId: activeTabId,
    itemCount: tabs.length,
  });

  const startRenameTab = (tabId: string, currentTitle: string) => {
    selectTab(tabId);
    renameActionRef.current = 'idle';
    setEditingTabId(tabId);
    setRenameDraft(currentTitle);
  };

  const handleCloseOtherViews = (keepTabId: string) => {
    const busy = tabs
      .filter((t) => t.id !== keepTabId)
      .reduce((acc, t) => acc + countBusyInTab(t.id), 0);
    if (busy === 0) {
      closeOtherTabsForce(keepTabId);
      return;
    }
    requestConfirm({
      title: t('confirm.closeTitle'),
      body: t('confirm.closeOtherViewsBody', { count: busy }),
      onConfirm: () => closeOtherTabsForce(keepTabId),
    });
  };

  const handleCloseTab = (tabId: string) => {
    const busy = countBusyInTab(tabId);
    if (busy === 0) {
      closeTabForce(tabId);
      return;
    }
    requestConfirm({
      title: t('confirm.closeTitle'),
      body: t('confirm.closeTabBody', { count: busy }),
      onConfirm: () => closeTabForce(tabId),
    });
  };

  const isMac = isMacPlatform();
  const isFullscreen = useWindowFullscreen();
  const showTrafficLights = isMac && !isFullscreen;
  const hasProject = projectRoot !== null;
  const isDbWorkbench = workspaceKind === 'database-workbench';
  const isSshWorkbench = workspaceKind === 'ssh-workbench';
  const focusedSshHostId = useTerminalStore((s) => {
    const active = s.tabs.find((tab) => tab.id === s.activeTabId);
    const pane = active ? s.panes[active.focusedPaneId] : undefined;
    return pane?.mode === 'terminal' && pane.ptyId ? (pane.launchSpec?.sshHostId ?? null) : null;
  });
  const hasSidebar =
    hasProject || workspaceKind === 'scratch-home' || isDbWorkbench || isSshWorkbench;
  const showOpenProjectBtn = !hasProject && !isDbWorkbench && !isSshWorkbench;
  const compactLeftSpacer = !hasSidebar || sidebarCollapsed;
  const leftBtnCount = (hasSidebar ? 1 : 0) + (showOpenProjectBtn ? 1 : 0);
  const leftBtnsWidthPx = leftBtnCount > 0 ? leftBtnCount * 32 + (leftBtnCount - 1) * 4 : 0;
  const trafficSpacerStyle = showTrafficLights
    ? { width: 'var(--dim-traffic-lights-safe-w, 76px)' }
    : { width: '2px' };
  const outerSpacerStyle = isMac
    ? compactLeftSpacer
      ? {
          width: showTrafficLights
            ? `calc(var(--dim-traffic-lights-safe-w, 76px) + ${leftBtnsWidthPx}px)`
            : `${2 + leftBtnsWidthPx}px`,
        }
      : { width: `${sidebarWidth}px` }
    : compactLeftSpacer
      ? undefined
      : { minWidth: `${sidebarWidth}px` };
  const showTerminalTabs =
    (!isDbWorkbench || dbTerminalOpen) && (!isSshWorkbench || tabs.length > 0);

  return (
    <header className="glass-chrome relative z-20 flex h-titlebar w-full shrink-0 items-center gap-2 px-2 select-none">
      <div
        data-tauri-drag-region
        data-resizing={sidebarResizing ? 'true' : 'false'}
        style={outerSpacerStyle}
        className="titlebar-sidebar-spacer flex h-full shrink-0 items-center"
      >
        {isMac ? (
          <>
            <div
              data-tauri-drag-region
              data-traffic-spacer="true"
              data-resizing={sidebarResizing ? 'true' : 'false'}
              style={trafficSpacerStyle}
              className="titlebar-sidebar-spacer h-full shrink-0"
            />
            <div data-tauri-drag-region="false" className="flex shrink-0 items-center gap-1">
              {hasSidebar ? (
                <IconButton
                  label={t('titlebar.sidebarToggleAria')}
                  shortcut={getShortcutKeycaps('workspace.toggleSidebar')}
                  active={!sidebarCollapsed}
                  onClick={toggleSidebar}
                >
                  <SkinIcon name="sidebar-toggle" size={14} packId={packId} />
                </IconButton>
              ) : null}
              {showOpenProjectBtn ? (
                <IconButton
                  label={t('titlebar.openProjectAria')}
                  shortcut={getShortcutKeycaps('workspace.openProject')}
                  onClick={() => void browseAndOpenProject('new-window')}
                >
                  <SkinIcon name="project-folder" size={14} packId={packId} />
                </IconButton>
              ) : null}
            </div>
          </>
        ) : (
          <WindowMenuBar hasSidebar={hasSidebar} />
        )}
        {!compactLeftSpacer ? <div data-tauri-drag-region className="h-full flex-1" /> : null}
      </div>

      {showTerminalTabs ? (
        <div data-tauri-drag-region="false" className="flex min-w-0 items-center gap-1">
          <div
            ref={tabStrip.stripRef}
            data-overflow={tabStrip.overflowSide}
            className="scrollbar-none tab-strip-scroll flex min-w-0 items-center gap-1 overflow-x-auto py-0.5"
          >
            {tabs.map((tab, tabIdx) => {
              const isActive = tab.id === activeTabId;
              const [rawStatus = 'idle', rawUnread = '0', rawCanClose = '0'] = (
                tabMetaEntries[tabIdx] ?? 'idle|0|0'
              ).split('|');
              const status = rawStatus as ReturnType<typeof aggregateTabStatus>;
              const hasUnread = rawUnread === '1';
              const tabLabel = tab.title;
              const canClose = rawCanClose === '1';
              const isEditing = editingTabId === tab.id;
              const isDropTarget = dragOverTabId === tab.id && draggingTabId !== tab.id;
              const commitRename = () => {
                if (editingTabId !== tab.id || renameActionRef.current !== 'idle') return;
                renameActionRef.current = 'committed';
                renameTab(tab.id, renameDraft);
                setEditingTabId(null);
                requestAnimationFrame(() =>
                  window.dispatchEvent(new Event('aiter:focus-terminal')),
                );
              };
              const cancelRename = () => {
                if (editingTabId !== tab.id || renameActionRef.current !== 'idle') return;
                renameActionRef.current = 'cancelled';
                setEditingTabId(null);
                requestAnimationFrame(() =>
                  window.dispatchEvent(new Event('aiter:focus-terminal')),
                );
              };
              return (
                <div
                  key={tab.id}
                  draggable={!isEditing}
                  data-strip-item={tab.id}
                  data-active={isActive ? 'true' : 'false'}
                  data-unread={!isActive && hasUnread ? 'true' : undefined}
                  onDragStart={(e) => {
                    if (isEditing) return;
                    setDraggingTabId(tab.id);
                    e.dataTransfer.setData('application/x-aiter-tab', tab.id);
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  onDragOver={(e) => {
                    if (!e.dataTransfer.types.includes('application/x-aiter-tab')) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    if (dragOverTabId !== tab.id) setDragOverTabId(tab.id);
                  }}
                  onDragLeave={(e) => {
                    if (
                      e.relatedTarget instanceof Node &&
                      e.currentTarget.contains(e.relatedTarget)
                    ) {
                      return;
                    }
                    if (dragOverTabId === tab.id) setDragOverTabId(null);
                  }}
                  onDrop={(e) => {
                    const fromId = e.dataTransfer.getData('application/x-aiter-tab');
                    setDragOverTabId(null);
                    setDraggingTabId(null);
                    if (!fromId || fromId === tab.id) return;
                    e.preventDefault();
                    reorderTab(fromId, tab.id);
                  }}
                  onDragEnd={() => {
                    setDraggingTabId(null);
                    setDragOverTabId(null);
                  }}
                  className={[
                    'tab-enter group glass-pill skin-tab flex h-[24px] shrink-0 items-center gap-1 rounded-skin-sm text-[11px]',
                    canClose && !isEditing ? 'pr-1.5' : '',
                    isActive ? 'text-primary' : 'text-secondary opacity-80',
                    isDropTarget ? 'border-strong ring-1 ring-inset ring-accent-alt' : '',
                  ].join(' ')}
                >
                  {isEditing ? (
                    <div className="flex h-full items-center gap-1.5 px-2">
                      <StatusDot
                        status={hasUnread ? 'attention' : status}
                        label={t(`terminal.status.${hasUnread ? 'attention' : status}`)}
                      />
                      <input
                        type="text"
                        // biome-ignore lint/a11y/noAutofocus: inline tab rename focuses immediately on double-click
                        autoFocus
                        value={renameDraft}
                        onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onBlur={commitRename}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            commitRename();
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            cancelRename();
                          }
                        }}
                        placeholder={t('titlebar.renameTabPlaceholder')}
                        className="w-[100px] bg-transparent font-display text-[11px] text-primary outline-none"
                      />
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        selectTab(tab.id);
                        tabStrip.scrollItemIntoView(tab.id);
                      }}
                      onDoubleClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        startRenameTab(tab.id, tab.title);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        selectTab(tab.id);
                        setViewMenu({ tabId: tab.id, x: e.clientX, y: e.clientY });
                      }}
                      onAuxClick={(e) => {
                        if (e.button === 1 && canClose) {
                          e.preventDefault();
                          handleCloseTab(tab.id);
                        }
                      }}
                      data-tooltip={tabLabel}
                      className={[
                        'flex h-full cursor-pointer items-center gap-1.5',
                        canClose ? 'pl-2 pr-0.5' : 'px-2',
                      ].join(' ')}
                    >
                      <StatusDot
                        status={hasUnread ? 'attention' : status}
                        label={t(`terminal.status.${hasUnread ? 'attention' : status}`)}
                      />
                      <span className="max-w-[130px] truncate font-display">{tabLabel}</span>
                    </button>
                  )}
                  {canClose && !isEditing ? (
                    <button
                      type="button"
                      aria-label={t('titlebar.closeTabAria')}
                      data-tooltip={t('titlebar.closeTabAria')}
                      onClick={() => handleCloseTab(tab.id)}
                      className={[
                        'cursor-pointer rounded-[4px] p-0.5 text-muted transition-opacity hover:text-primary',
                        isActive
                          ? 'opacity-65 group-hover:opacity-100'
                          : 'opacity-0 group-hover:opacity-100',
                      ].join(' ')}
                    >
                      <SkinIcon name="close" size={14} packId={packId} />
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>

          <IconButton
            label={t('titlebar.newTabAria')}
            shortcut={getShortcutKeycaps('terminal.newTab')}
            onClick={() => createTab(null)}
          >
            <SkinIcon name="plus" size={14} packId={packId} />
          </IconButton>
        </div>
      ) : null}

      <div data-tauri-drag-region className="h-full min-w-[20px] flex-1" />

      <div data-tauri-drag-region="false" className="flex shrink-0 items-center gap-1">
        {attentionCount > 0 ? (
          <button
            type="button"
            aria-label={t('titlebar.attentionPendingAria')}
            data-tone="danger"
            data-tooltip={attentionTooltip}
            data-tooltip-keys={encodeTooltipKeys(getShortcutKeycaps('terminal.jumpNextAttention'))}
            onClick={() => jumpNextAttention()}
            className="glass-pill inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-skin-sm px-2 text-[10.5px] font-medium text-status-deleted tabular-nums-strict transition-colors"
          >
            <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-status-deleted" />
            <span>{t('titlebar.attentionPending', { count: attentionCount })}</span>
          </button>
        ) : null}
        {workspaceKind === 'remote-sftp' ? (
          <RemoteHostStatsBar enabled={showRemoteStats} onToggle={toggleShowRemoteStats} />
        ) : isSshWorkbench && focusedSshHostId ? (
          <RemoteHostStatsBar
            enabled={showRemoteStats}
            hostId={focusedSshHostId}
            requireLiveSocket
            intervalMs={15_000}
            onToggle={toggleShowRemoteStats}
          />
        ) : null}
        {livePorts.map((port) => (
          <button
            key={port}
            type="button"
            aria-label={t('titlebar.port.aria', { port })}
            data-tooltip={`http://localhost:${port}`}
            onClick={() => void openExternalUrl(`http://localhost:${port}`)}
            className="glass-pill hidden h-[24px] cursor-pointer items-center gap-1 rounded-skin-sm px-1.5 text-[10px] font-medium text-accent-alt tabular-nums-strict transition-colors hover:border-strong md:inline-flex"
          >
            <SkinIcon name="port-live" size={14} packId={packId} />
            <span>:{port}</span>
          </button>
        ))}
        {isDbWorkbench ? (
          <button
            type="button"
            data-db-terminal-toggle="true"
            aria-pressed={dbTerminalOpen}
            onClick={toggleDbTerminal}
            className={[
              'glass-pill inline-flex h-[24px] cursor-pointer items-center gap-1.5 rounded-skin-sm px-2 text-[11px] font-medium transition-colors',
              dbTerminalOpen
                ? 'border-strong bg-active text-primary'
                : 'text-secondary hover:border-strong hover:text-primary',
            ].join(' ')}
          >
            <SkinIcon
              name="cli-shell"
              size={14}
              packId={packId}
              className={dbTerminalOpen ? 'text-accent-alt' : 'text-muted'}
            />
            <span>{t('db.workbenchToggleTerminal')}</span>
          </button>
        ) : null}
        {showTerminalTabs ? (
          <IconButton
            label={t('titlebar.draftBoxAria')}
            shortcut={getShortcutKeycaps('terminal.draftBox')}
            active={draftOpen}
            onClick={() => {
              setQuickOpenVisible(false);
              setCommandPaletteVisible(false);
              toggleDraft();
            }}
          >
            <SkinIcon name="draft-box" size={14} packId={packId} />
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
              onClick={() => {
                setQuickOpenVisible(false);
                setCommandPaletteVisible(false);
                closeDraft();
                setPeerModalOpen(!peerModalOpen);
              }}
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
            onClick={() => {
              setQuickOpenVisible(false);
              setCommandPaletteVisible(false);
              closeDraft();
              setPeerModalOpen(!peerModalOpen);
            }}
          >
            <SkinIcon name="peer-link" size={14} packId={packId} />
          </IconButton>
        )}
        <IconButton
          label={
            workspaceKind === 'local-project'
              ? t('titlebar.projectRemoteAria')
              : t('titlebar.sshManagerAria')
          }
          shortcut={getShortcutKeycaps('workspace.sshManager')}
          active={remoteManagerOpen}
          onClick={() => {
            setQuickOpenVisible(false);
            setCommandPaletteVisible(false);
            closeDraft();
            if (isSshWorkbench) {
              if (sidebarCollapsed) toggleSidebar();
              useRemoteStore.getState().focusWorkbenchSearch();
              return;
            }
            setRemoteManagerOpen(true);
          }}
        >
          <SkinIcon name="remote-server" size={14} packId={packId} />
        </IconButton>
        <div className="mx-0.5 h-3.5 w-[1px] bg-subtle" aria-hidden="true" />
        <IconButton
          label={t('titlebar.shortcutsAria')}
          shortcut={getShortcutKeycaps('workspace.shortcutsModal')}
          active={shortcutsModalOpen}
          onMouseDown={() => {
            pendingShortcutCtxRef.current = captureCurrentShortcutContext();
          }}
          onClick={() => {
            if (shortcutsModalOpen) {
              closeShortcutsModal();
              return;
            }
            const ctx = pendingShortcutCtxRef.current ?? captureCurrentShortcutContext();
            pendingShortcutCtxRef.current = null;
            closeDraft();
            openShortcutsModal(ctx);
          }}
        >
          <SkinIcon name="keyboard-shortcuts" size={14} packId={packId} />
        </IconButton>
        <IconButton
          label={t('titlebar.settingsAria')}
          shortcut={getShortcutKeycaps('workspace.settings')}
          active={settingsOpen}
          onClick={() => openSettings()}
        >
          <SkinIcon name="settings" size={14} packId={packId} />
        </IconButton>
      </div>
      <WindowCaptionControls />
      {viewMenu
        ? (() => {
            const targetTab = tabs.find((item) => item.id === viewMenu.tabId);
            if (!targetTab) return null;
            const canCloseTarget = canCloseTabInWorkspace(
              tabs,
              useTerminalStore.getState().panes,
              targetTab.id,
            );
            const canCloseOthers = tabs.length > 1;
            return (
              <FloatingMenu
                open
                onClose={() => setViewMenu(null)}
                position={{ left: viewMenu.x, top: viewMenu.y }}
                minWidth={164}
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setViewMenu(null);
                    startRenameTab(targetTab.id, targetTab.title);
                  }}
                  className="flex w-full cursor-pointer items-center rounded-skin-sm px-2.5 py-1.5 text-left text-primary transition-colors hover:bg-hover"
                >
                  {t('titlebar.menuRenameView')}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!canCloseTarget}
                  onClick={() => {
                    setViewMenu(null);
                    handleCloseTab(targetTab.id);
                  }}
                  className="flex w-full cursor-pointer items-center rounded-skin-sm px-2.5 py-1.5 text-left text-primary transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {t('titlebar.menuCloseView')}
                </button>
                <div className="my-1 h-px bg-subtle" />
                <button
                  type="button"
                  role="menuitem"
                  disabled={!canCloseOthers}
                  onClick={() => {
                    setViewMenu(null);
                    handleCloseOtherViews(targetTab.id);
                  }}
                  className="flex w-full cursor-pointer items-center rounded-skin-sm px-2.5 py-1.5 text-left text-primary transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {t('titlebar.menuCloseOtherViews')}
                </button>
              </FloatingMenu>
            );
          })()
        : null}
    </header>
  );
}
