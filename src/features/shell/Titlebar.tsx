import { useI18n } from '@/core/i18n';
import { openExternalUrl } from '@/core/ipc';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { SkinIcon } from '@/design-system/icons';
import { IconButton, StatusDot } from '@/design-system/primitives';
import {
  aggregateTabStatus,
  canCloseTabInWorkspace,
  collectLeafPaneIds,
  useDraftStore,
  useTerminalStore,
} from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';

export function Titlebar() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);

  const sidebarCollapsed = useWorkspaceStore((s) => s.sidebarCollapsed);
  const sidebarWidth = useWorkspaceStore((s) => s.sidebarWidth);
  const sidebarResizing = useWorkspaceStore((s) => s.sidebarResizing);
  const settingsOpen = useWorkspaceStore((s) => s.settingsOpen);
  const skinSwitcherOpen = useWorkspaceStore((s) => s.skinSwitcherOpen);
  const toggleSidebar = useWorkspaceStore((s) => s.toggleSidebar);
  const setQuickOpenVisible = useWorkspaceStore((s) => s.setQuickOpenVisible);
  const setCommandPaletteVisible = useWorkspaceStore((s) => s.setCommandPaletteVisible);
  const setSkinSwitcherOpen = useWorkspaceStore((s) => s.setSkinSwitcherOpen);
  const openSettings = useWorkspaceStore((s) => s.openSettings);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);
  const toggleDraft = useDraftStore((s) => s.toggleDraft);
  const closeDraft = useDraftStore((s) => s.closeDraft);
  const draftOpen = useDraftStore((s) => s.open);

  const tabs = useTerminalStore((s) => s.tabs);
  const activeTabId = useTerminalStore((s) => s.activeTabId);
  const panes = useTerminalStore((s) => s.panes);
  const createTab = useTerminalStore((s) => s.createTab);
  const selectTab = useTerminalStore((s) => s.selectTab);
  const splitPane = useTerminalStore((s) => s.splitPane);
  const countBusyInTab = useTerminalStore((s) => s.countBusyInTab);
  const closeTabForce = useTerminalStore((s) => s.closeTabForce);

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const livePorts = Array.from(
    new Set(Object.values(panes).flatMap((pane) => pane.activePorts)),
  ).slice(0, 4);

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

  return (
    <header className="glass-chrome relative z-20 flex h-titlebar w-full shrink-0 items-center gap-2 px-2 select-none">
      <div
        data-tauri-drag-region
        data-resizing={sidebarResizing ? 'true' : 'false'}
        style={{ width: sidebarCollapsed ? '108px' : `${sidebarWidth}px` }}
        className="titlebar-sidebar-spacer flex h-full shrink-0 items-center"
      >
        <div data-tauri-drag-region className="h-full w-[80px] shrink-0" />
        <div data-tauri-drag-region="false" className="flex shrink-0 items-center">
          <IconButton
            label={t('titlebar.sidebarToggleAria')}
            shortcut={getShortcutKeycaps('workspace.toggleSidebar')}
            active={!sidebarCollapsed}
            onClick={toggleSidebar}
          >
            <SkinIcon name="sidebar-toggle" size={14} packId={packId} />
          </IconButton>
        </div>
        {!sidebarCollapsed ? <div data-tauri-drag-region className="h-full flex-1" /> : null}
      </div>

      <div
        data-tauri-drag-region="false"
        className="scrollbar-none flex min-w-0 items-center gap-1 overflow-x-auto"
      >
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const status = aggregateTabStatus(tab, panes);
          const leafIds = collectLeafPaneIds(tab.root);
          const hasUnread = leafIds.some((id) => panes[id]?.unreadAttention);
          const isSingleLauncher =
            leafIds.length === 1 &&
            leafIds[0] !== undefined &&
            panes[leafIds[0]]?.mode === 'launcher';
          const tabLabel = isSingleLauncher ? t('launcher.newSessionTab') : tab.title;
          const canClose = canCloseTabInWorkspace(tabs, panes, tab.id);
          return (
            <div
              key={tab.id}
              data-active={isActive ? 'true' : 'false'}
              className={[
                'tab-enter group glass-pill skin-tab flex h-[26px] shrink-0 items-center gap-1 rounded-skin-sm text-[11px]',
                canClose ? 'pr-1.5' : '',
                isActive ? 'text-primary' : 'text-secondary opacity-80',
                !isActive && hasUnread ? 'border-strong' : '',
              ].join(' ')}
            >
              <button
                type="button"
                onClick={() => selectTab(tab.id)}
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
              {canClose ? (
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

        <IconButton
          label={t('titlebar.newTabAria')}
          shortcut={getShortcutKeycaps('terminal.newTab')}
          onClick={() => createTab(null)}
        >
          <SkinIcon name="plus" size={14} packId={packId} />
        </IconButton>
      </div>

      <div data-tauri-drag-region className="h-full min-w-[20px] flex-1" />

      <div data-tauri-drag-region="false" className="flex shrink-0 items-center gap-1">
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
        <IconButton
          label={t('titlebar.splitRightAria')}
          shortcut={getShortcutKeycaps('terminal.splitRight')}
          disabled={!activeTab}
          onClick={() => activeTab && splitPane(activeTab.focusedPaneId, 'horizontal')}
        >
          <SkinIcon name="split-horizontal" size={14} packId={packId} />
        </IconButton>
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
        <IconButton
          label={t('titlebar.commandPaletteAria')}
          shortcut={getShortcutKeycaps('workspace.commandPalette')}
          onClick={() => {
            setQuickOpenVisible(false);
            closeDraft();
            setCommandPaletteVisible(true);
          }}
        >
          <SkinIcon name="command-palette" size={14} packId={packId} />
        </IconButton>
        <div className="mx-0.5 h-3.5 w-[1px] bg-subtle" aria-hidden="true" />
        <IconButton
          label={t('titlebar.skinSwitcherAria')}
          shortcut={getShortcutKeycaps('shell.skinSwitcher')}
          active={skinSwitcherOpen}
          onClick={() => {
            setQuickOpenVisible(false);
            setCommandPaletteVisible(false);
            closeDraft();
            setSkinSwitcherOpen(true);
          }}
        >
          <SkinIcon name="skin-switcher" size={14} packId={packId} />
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
    </header>
  );
}
