import { type MouseEvent as ReactMouseEvent, type ReactNode, useRef, useState } from 'react';

import { useI18n } from '@/core/i18n';
import { parseSftpVirtualRoot } from '@/core/sftpVirtualRoot';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { DbTableIcon, FileTypeIcon, SkinIcon } from '@/design-system/icons';
import { encodeTooltipKeys, FloatingMenu, useHorizontalTabStrip } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import type { PeekDockSide, PeekPresentation } from './store';
import type { GlassTabState } from './tabHelpers';

export interface GlassPeekTabBarProps {
  tabs: readonly GlassTabState[];
  activeTabId: string | null;
  paneIndex?: number | undefined;
  isFocused?: boolean | undefined;
  presentation?: PeekPresentation | undefined;
  dockSide?: PeekDockSide | undefined;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onReorderTab: (fromTabId: string, toTabId: string) => void;
  paneSplitButtons?: ReactNode | undefined;
  canSplitCompare?: boolean | undefined;
  splitCompareActive?: boolean | undefined;
  onToggleSplitCompare?: (() => void) | undefined;
  onToggleExpand?: (() => void) | undefined;
  onTogglePin?: (() => void) | undefined;
  onSetDockSide?: ((side: PeekDockSide) => void) | undefined;
  onSetFloating?: (() => void) | undefined;
  onStartPanelDrag?: ((e: ReactMouseEvent<HTMLElement>) => void) | undefined;
  onResetFloating?: (() => void) | undefined;
  onToggleZoom?: (() => void) | undefined;
  isZoomed?: boolean | undefined;
  onFloatBack?: (() => void) | undefined;
  onDetach?: (() => void) | undefined;
  onClose?: (() => void) | undefined;
  closeLabel?: string | undefined;
}

function formatTabDisplayTitle(tab: GlassTabState, allTabs: readonly GlassTabState[]): string {
  const sftpParsed = parseSftpVirtualRoot(tab.projectRoot);
  const hostPrefix = sftpParsed
    ? `[${tab.sftpHostLabel || sftpParsed.hostId.replace(/^ssh-config:/, '')}] `
    : '';
  const sameBaseCount = allTabs.filter((item) => item.title === tab.title).length;
  if (sameBaseCount <= 1 || !tab.relPath.includes('/')) return `${hostPrefix}${tab.title}`;
  const parts = tab.relPath.split('/');
  if (parts.length < 2) return `${hostPrefix}${tab.title}`;
  return `${hostPrefix}${parts[parts.length - 2]}/${tab.title}`;
}

export function GlassPeekTabBar({
  tabs,
  activeTabId,
  paneIndex,
  isFocused = true,
  presentation,
  dockSide = 'right',
  onSelectTab,
  onCloseTab,
  onReorderTab,
  paneSplitButtons,
  canSplitCompare = false,
  splitCompareActive = false,
  onToggleSplitCompare,
  onToggleExpand,
  onTogglePin,
  onSetDockSide,
  onSetFloating,
  onStartPanelDrag,
  onResetFloating,
  onToggleZoom,
  isZoomed = false,
  onFloatBack,
  onDetach,
  onClose,
  closeLabel,
}: GlassPeekTabBarProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [dockMenuOpen, setDockMenuOpen] = useState(false);
  const pinBtnRef = useRef<HTMLButtonElement | null>(null);
  const tabStrip = useHorizontalTabStrip({
    activeId: activeTabId,
    itemCount: tabs.length,
  });

  if (tabs.length === 0) return null;

  const showPlacementPicker = Boolean(onSetDockSide && onSetFloating);
  const isFloatingMode = presentation === 'overlay' || !presentation;

  return (
    <div
      data-focused={paneIndex !== undefined ? (isFocused ? 'true' : 'false') : undefined}
      onMouseDown={(e) => {
        if (!onStartPanelDrag) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest('button, [data-tab-item="true"], input, select')) return;
        onStartPanelDrag(e);
      }}
      className={[
        'skin-pane-header flex h-pane-header w-full shrink-0 items-center justify-between gap-2 border-b border-subtle bg-sidebar/55 px-2 select-none',
        onStartPanelDrag ? 'cursor-grab active:cursor-grabbing' : '',
      ].join(' ')}
    >
      {paneIndex !== undefined ? (
        <span className="skin-pane-index inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center border border-subtle bg-surface/75 px-1 font-mono text-[10px] font-semibold">
          {paneIndex}
        </span>
      ) : null}
      {onStartPanelDrag ? (
        <button
          type="button"
          aria-label={t('peek.dragGripTooltip')}
          data-tooltip={t('peek.dragGripTooltip')}
          onMouseDown={onStartPanelDrag}
          onDoubleClick={(e) => {
            e.stopPropagation();
            onResetFloating?.();
          }}
          className="flex h-[22px] w-4 shrink-0 cursor-grab items-center justify-center rounded-skin-sm text-muted transition-colors hover:bg-hover hover:text-primary active:cursor-grabbing"
        >
          <span aria-hidden="true" className="grid grid-cols-2 gap-[2px]">
            <span className="h-[2px] w-[2px] rounded-full bg-current" />
            <span className="h-[2px] w-[2px] rounded-full bg-current" />
            <span className="h-[2px] w-[2px] rounded-full bg-current" />
            <span className="h-[2px] w-[2px] rounded-full bg-current" />
            <span className="h-[2px] w-[2px] rounded-full bg-current" />
            <span className="h-[2px] w-[2px] rounded-full bg-current" />
          </span>
        </button>
      ) : null}
      <div
        ref={tabStrip.stripRef}
        data-overflow={tabStrip.overflowSide}
        className="scrollbar-none tab-strip-scroll flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-0.5"
      >
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          const dropTarget = dragOverId === tab.id && draggingId !== tab.id;
          const label = formatTabDisplayTitle(tab, tabs);
          return (
            <div
              key={tab.id}
              data-tab-item="true"
              data-strip-item={tab.id}
              draggable
              data-active={active ? 'true' : 'false'}
              onDragStart={(e) => {
                setDraggingId(tab.id);
                e.dataTransfer.setData('application/x-aiter-glass-tab', tab.id);
                e.dataTransfer.effectAllowed = 'move';
              }}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes('application/x-aiter-glass-tab')) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (dragOverId !== tab.id) setDragOverId(tab.id);
              }}
              onDragLeave={(e) => {
                if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) {
                  return;
                }
                if (dragOverId === tab.id) setDragOverId(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                const fromId =
                  e.dataTransfer.getData('application/x-aiter-glass-tab') || draggingId;
                setDraggingId(null);
                setDragOverId(null);
                if (fromId && fromId !== tab.id) {
                  onReorderTab(fromId, tab.id);
                }
              }}
              onDragEnd={() => {
                setDraggingId(null);
                setDragOverId(null);
              }}
              className={[
                'tab-enter skin-tab group/gtab flex h-[22px] max-w-[180px] shrink-0 items-center gap-1 rounded-skin-sm border pr-1.5 text-[11px]',
                active
                  ? 'font-medium text-primary'
                  : 'border-transparent text-secondary hover:bg-hover/70 hover:text-primary',
                dropTarget ? 'ring-1 ring-inset ring-accent-alt' : '',
              ].join(' ')}
            >
              <button
                type="button"
                data-tooltip={tab.relPath}
                onClick={() => {
                  onSelectTab(tab.id);
                  tabStrip.scrollItemIntoView(tab.id);
                }}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    onCloseTab(tab.id);
                  }
                }}
                className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 pl-2 text-left"
              >
                {tab.kind === 'db-console' ? (
                  <SkinIcon
                    name="db-console"
                    size={14}
                    packId={packId}
                    className="shrink-0 text-accent-alt"
                  />
                ) : tab.kind === 'db-er' ? (
                  <SkinIcon
                    name="db-er"
                    size={14}
                    packId={packId}
                    className="shrink-0 text-accent-alt"
                  />
                ) : tab.kind === 'db-redis' ? (
                  <SkinIcon
                    name="db-key"
                    size={14}
                    packId={packId}
                    className="shrink-0 text-accent-alt"
                  />
                ) : tab.kind === 'db-table' || tab.kind === 'db-designer' ? (
                  <DbTableIcon tableName={tab.dbMeta?.tableName ?? tab.title} size={14} />
                ) : tab.viewMode === 'diff' ? (
                  <SkinIcon
                    name="view-diff"
                    size={14}
                    packId={packId}
                    className="shrink-0 text-accent-alt"
                  />
                ) : (
                  <FileTypeIcon fileName={tab.title} size={14} />
                )}
                <span className="truncate">{label}</span>
                {tab.dbMeta?.envTag === 'prod' || tab.sftpEnvTag === 'prod' ? (
                  <span
                    data-badge="true"
                    className="shrink-0 rounded-skin-sm bg-status-deleted/15 px-1 font-mono text-[10px] font-semibold text-status-deleted"
                  >
                    PROD
                  </span>
                ) : null}
              </button>
              {tab.isDirty ? (
                <span
                  role="img"
                  aria-label={t('peek.unsavedDotTitle')}
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-modified"
                />
              ) : null}
              <button
                type="button"
                aria-label={t('peek.closeTabAria')}
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(tab.id);
                }}
                className={[
                  'cursor-pointer rounded-[3px] p-0.5 text-muted transition-opacity hover:bg-hover hover:text-primary',
                  active ? 'opacity-75 hover:opacity-100' : 'opacity-0 group-hover/gtab:opacity-90',
                ].join(' ')}
              >
                <SkinIcon name="close" size={14} packId={packId} />
              </button>
            </div>
          );
        })}
      </div>

      {paneSplitButtons ||
      onToggleSplitCompare ||
      onToggleExpand ||
      onTogglePin ||
      showPlacementPicker ||
      onToggleZoom ||
      onFloatBack ||
      onDetach ||
      onClose ? (
        <div className="flex shrink-0 items-center gap-1">
          {paneSplitButtons}
          {onToggleSplitCompare && canSplitCompare ? (
            <button
              type="button"
              onClick={onToggleSplitCompare}
              aria-label={t('peek.splitCompareAria')}
              data-tooltip={t('peek.splitCompareAria')}
              className={[
                'cursor-pointer rounded-[4px] p-1 transition-colors hover:bg-hover',
                splitCompareActive ? 'bg-active text-accent-alt' : 'text-muted hover:text-primary',
              ].join(' ')}
            >
              <SkinIcon name="split-horizontal" size={14} packId={packId} />
            </button>
          ) : null}

          {onToggleZoom ? (
            <button
              type="button"
              onClick={onToggleZoom}
              aria-label={isZoomed ? t('pane.unzoomAria') : t('pane.zoomAria')}
              data-tooltip={isZoomed ? t('pane.unzoomAria') : t('pane.zoomAria')}
              className={[
                'cursor-pointer rounded-[4px] p-1 transition-colors hover:bg-hover',
                isZoomed ? 'bg-active text-accent-alt' : 'text-muted hover:text-primary',
              ].join(' ')}
            >
              <SkinIcon name={isZoomed ? 'pane-unzoom' : 'pane-zoom'} size={14} packId={packId} />
            </button>
          ) : null}

          {onToggleExpand ? (
            <button
              type="button"
              onClick={onToggleExpand}
              aria-label={
                presentation === 'expanded' ? t('peek.collapseAction') : t('peek.expandAction')
              }
              data-tooltip={
                presentation === 'expanded' ? t('peek.collapseAction') : t('peek.expandAction')
              }
              data-tooltip-keys={encodeTooltipKeys(getShortcutKeycaps('peek.toggleExpand'))}
              className={[
                'cursor-pointer rounded-[4px] p-1 transition-colors hover:bg-hover',
                presentation === 'expanded'
                  ? 'bg-active text-accent-alt'
                  : 'text-muted hover:text-primary',
              ].join(' ')}
            >
              <SkinIcon
                name={presentation === 'expanded' ? 'pane-unzoom' : 'pane-zoom'}
                size={14}
                packId={packId}
              />
            </button>
          ) : null}

          {showPlacementPicker ? (
            <>
              <button
                ref={pinBtnRef}
                type="button"
                onClick={() => setDockMenuOpen((prev) => !prev)}
                aria-label={t('peek.dockMenuAria')}
                aria-expanded={dockMenuOpen}
                data-tooltip={t('peek.dockMenuAria')}
                data-tooltip-keys={encodeTooltipKeys(getShortcutKeycaps('peek.togglePin'))}
                className={[
                  'cursor-pointer rounded-[4px] p-1 transition-colors hover:bg-hover',
                  presentation === 'pinned' || dockMenuOpen
                    ? 'bg-active text-accent-alt'
                    : 'text-muted hover:text-primary',
                ].join(' ')}
              >
                <SkinIcon name="pin" size={14} packId={packId} />
              </button>
              <FloatingMenu
                open={dockMenuOpen}
                onClose={() => setDockMenuOpen(false)}
                anchorRef={pinBtnRef}
                align="end"
                minWidth={152}
              >
                {(
                  [
                    {
                      id: 'floating',
                      icon: 'dock-float' as const,
                      label: t('peek.dockFloating'),
                      active: isFloatingMode,
                    },
                    {
                      id: 'left',
                      icon: 'dock-left' as const,
                      label: t('peek.dockLeft'),
                      active: presentation === 'pinned' && dockSide === 'left',
                    },
                    {
                      id: 'right',
                      icon: 'dock-right' as const,
                      label: t('peek.dockRight'),
                      active: presentation === 'pinned' && dockSide === 'right',
                    },
                    {
                      id: 'bottom',
                      icon: 'dock-bottom' as const,
                      label: t('peek.dockBottom'),
                      active: presentation === 'pinned' && dockSide === 'bottom',
                    },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={opt.active}
                    onClick={() => {
                      setDockMenuOpen(false);
                      if (opt.id === 'floating') onSetFloating?.();
                      else onSetDockSide?.(opt.id);
                    }}
                    className={[
                      'flex w-full cursor-pointer items-center gap-2 rounded-skin-sm px-2 py-1.5 text-left transition-colors',
                      opt.active
                        ? 'bg-active font-medium text-accent-alt'
                        : 'text-primary hover:bg-hover',
                    ].join(' ')}
                  >
                    <SkinIcon name={opt.icon} size={14} packId={packId} />
                    <span>{opt.label}</span>
                  </button>
                ))}
              </FloatingMenu>
            </>
          ) : onTogglePin ? (
            <button
              type="button"
              onClick={onTogglePin}
              aria-label={presentation === 'pinned' ? t('peek.unpinAction') : t('peek.pinAction')}
              data-tooltip={presentation === 'pinned' ? t('peek.unpinAction') : t('peek.pinAction')}
              data-tooltip-keys={encodeTooltipKeys(getShortcutKeycaps('peek.togglePin'))}
              className={[
                'cursor-pointer rounded-[4px] p-1 transition-colors hover:bg-hover',
                presentation === 'pinned'
                  ? 'bg-active text-accent-alt'
                  : 'text-muted hover:text-primary',
              ].join(' ')}
            >
              <SkinIcon name="pin" size={14} packId={packId} />
            </button>
          ) : null}

          {onFloatBack ? (
            <button
              type="button"
              onClick={onFloatBack}
              aria-label={t('workbench.floatBackAria')}
              data-tooltip={t('workbench.floatBackAria')}
              className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
            >
              <SkinIcon name="pin-default" size={14} packId={packId} />
            </button>
          ) : null}

          {onDetach ? (
            <button
              type="button"
              onClick={onDetach}
              aria-label={t('peek.detachAria')}
              data-tooltip={t('peek.detachAria')}
              className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
            >
              <SkinIcon name="detach-window" size={14} packId={packId} />
            </button>
          ) : null}

          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              aria-label={closeLabel ?? t('peek.closeAria')}
              data-tooltip={closeLabel ?? t('peek.closeAria')}
              className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
            >
              <SkinIcon name="close" size={14} packId={packId} />
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
