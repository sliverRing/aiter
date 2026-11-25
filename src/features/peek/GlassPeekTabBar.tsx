import {
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { useI18n } from '@/core/i18n';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { FileTypeIcon, SkinIcon } from '@/design-system/icons';
import { encodeTooltipKeys } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import type { PeekDockSide, PeekPresentation } from './store';
import type { GlassTabState } from './tabHelpers';

export interface GlassPeekTabBarProps {
  tabs: readonly GlassTabState[];
  activeTabId: string | null;
  presentation?: PeekPresentation | undefined;
  dockSide?: PeekDockSide | undefined;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onReorderTab: (fromTabId: string, toTabId: string) => void;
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

function DockLayoutGlyph({ mode }: { mode: 'floating' | PeekDockSide }) {
  if (mode === 'floating') {
    return (
      <span className="relative inline-flex h-3 w-3.5 shrink-0 items-center justify-center rounded-[2px] border border-current opacity-85">
        <span className="h-1.5 w-2 rounded-[1px] bg-current opacity-75" />
      </span>
    );
  }
  if (mode === 'left') {
    return (
      <span className="inline-flex h-3 w-3.5 shrink-0 overflow-hidden rounded-[2px] border border-current opacity-85">
        <span className="h-full w-1.5 bg-current" />
      </span>
    );
  }
  if (mode === 'right') {
    return (
      <span className="inline-flex h-3 w-3.5 shrink-0 justify-end overflow-hidden rounded-[2px] border border-current opacity-85">
        <span className="h-full w-1.5 bg-current" />
      </span>
    );
  }
  return (
    <span className="inline-flex h-3 w-3.5 shrink-0 flex-col justify-end overflow-hidden rounded-[2px] border border-current opacity-85">
      <span className="h-1.5 w-full bg-current" />
    </span>
  );
}

function formatTabDisplayTitle(tab: GlassTabState, allTabs: readonly GlassTabState[]): string {
  const sameBaseCount = allTabs.filter((item) => item.title === tab.title).length;
  if (sameBaseCount <= 1 || !tab.relPath.includes('/')) return tab.title;
  const parts = tab.relPath.split('/');
  if (parts.length < 2) return tab.title;
  return `${parts[parts.length - 2]}/${tab.title}`;
}

export function GlassPeekTabBar({
  tabs,
  activeTabId,
  presentation,
  dockSide = 'right',
  onSelectTab,
  onCloseTab,
  onReorderTab,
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
  const [dockMenuPos, setDockMenuPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const pinBtnRef = useRef<HTMLButtonElement | null>(null);
  const dockMenuRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (!dockMenuOpen || !pinBtnRef.current) return;
    const rect = pinBtnRef.current.getBoundingClientRect();
    const menuW = dockMenuRef.current?.offsetWidth || 156;
    const menuH = dockMenuRef.current?.offsetHeight || 136;
    setDockMenuPos({
      x: Math.max(8, Math.min(rect.right - menuW, window.innerWidth - menuW - 8)),
      y: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - menuH - 8)),
    });
  }, [dockMenuOpen]);

  useEffect(() => {
    if (!dockMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (dockMenuRef.current?.contains(target) || pinBtnRef.current?.contains(target)) return;
      setDockMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setDockMenuOpen(false);
      }
    };
    const onBlur = () => setDockMenuOpen(false);
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [dockMenuOpen]);

  if (tabs.length === 0) return null;

  const showPlacementPicker = Boolean(onSetDockSide && onSetFloating);
  const isFloatingMode = presentation === 'overlay' || !presentation;

  return (
    <div
      onMouseDown={(e) => {
        if (!onStartPanelDrag) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest('button, [data-tab-item="true"], input, select')) return;
        onStartPanelDrag(e);
      }}
      className={[
        'flex h-[32px] w-full shrink-0 items-center justify-between gap-2 border-b border-subtle bg-sidebar/55 px-2 select-none',
        onStartPanelDrag ? 'cursor-grab active:cursor-grabbing' : '',
      ].join(' ')}
    >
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
          className="flex h-[22px] w-4 shrink-0 cursor-grab items-center justify-center rounded-[4px] text-muted transition-colors hover:bg-hover hover:text-primary active:cursor-grabbing"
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
      <div className="scrollbar-none flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          const dropTarget = dragOverId === tab.id && draggingId !== tab.id;
          const label = formatTabDisplayTitle(tab, tabs);
          return (
            <div
              key={tab.id}
              data-tab-item="true"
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
                'skin-tab group/gtab flex h-[22px] max-w-[180px] shrink-0 items-center gap-1 rounded-skin-sm px-2 text-[11px] transition-colors',
                active
                  ? 'bg-active font-medium text-primary'
                  : 'text-secondary hover:bg-hover/70 hover:text-primary',
                dropTarget ? 'ring-1 ring-inset ring-accent-alt' : '',
              ].join(' ')}
            >
              <button
                type="button"
                data-tooltip={tab.relPath}
                onClick={() => onSelectTab(tab.id)}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    onCloseTab(tab.id);
                  }
                }}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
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
                  <SkinIcon
                    name="db-table"
                    size={14}
                    packId={packId}
                    className="shrink-0 text-accent-alt"
                  />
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
                {tab.dbMeta?.envTag === 'prod' ? (
                  <span className="shrink-0 rounded-[3px] bg-status-deleted/15 px-1 font-mono text-[8.5px] font-semibold text-status-deleted">
                    PROD
                  </span>
                ) : null}
              </button>
              {tab.isDirty ? (
                <span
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

      {onToggleSplitCompare ||
      onToggleExpand ||
      onTogglePin ||
      showPlacementPicker ||
      onToggleZoom ||
      onFloatBack ||
      onDetach ||
      onClose ? (
        <div className="flex shrink-0 items-center gap-1">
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
              {dockMenuOpen
                ? createPortal(
                    <div
                      ref={dockMenuRef}
                      role="menu"
                      style={{ left: `${dockMenuPos.x}px`, top: `${dockMenuPos.y}px` }}
                      className="skin-popover glass-drawer fixed z-[120] min-w-[152px] rounded-skin-md border border-subtle p-1 text-[11px] shadow-elevated select-none"
                    >
                      {(
                        [
                          { id: 'floating', label: t('peek.dockFloating'), active: isFloatingMode },
                          {
                            id: 'left',
                            label: t('peek.dockLeft'),
                            active: presentation === 'pinned' && dockSide === 'left',
                          },
                          {
                            id: 'right',
                            label: t('peek.dockRight'),
                            active: presentation === 'pinned' && dockSide === 'right',
                          },
                          {
                            id: 'bottom',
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
                          <DockLayoutGlyph mode={opt.id} />
                          <span>{opt.label}</span>
                        </button>
                      ))}
                    </div>,
                    document.body,
                  )
                : null}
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
