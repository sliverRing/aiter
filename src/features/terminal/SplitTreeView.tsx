import { lazy, type MouseEvent as ReactMouseEvent, Suspense, useEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { useI18n } from '@/core/i18n';
import { useResizeDrag } from '@/design-system/primitives';
import { PaneDialogueStrip } from '@/features/omni-ui';
import { PaneFrame } from './PaneFrame';
import {
  canSplitPaneInTree,
  collectLeafPaneIds,
  computeSplitOverlayLayout,
  computeSplitRatioBounds,
  type FlatGutterLayout,
  linearRectToStyle,
  resolveLinearDimPx,
} from './splitTree';
import { useTerminalStore } from './store';

const LazyEmbeddedWorkbenchPane = lazy(() =>
  import('@/features/peek').then((m) => ({ default: m.EmbeddedWorkbenchPane })),
);

export function SplitTreeView({ hidden = false }: { hidden?: boolean | undefined } = {}) {
  const { t } = useI18n();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const trackResize = useResizeDrag();
  const tabs = useTerminalStore((s) => s.tabs);
  const workbenchPaneIds = useTerminalStore(
    useShallow((s) => Object.keys(s.panes).filter((id) => s.panes[id]?.mode === 'workbench')),
  );
  const activeTabId = useTerminalStore((s) => s.activeTabId);
  const viewportSize = useTerminalStore((s) => s.viewportSize);
  const setViewportSize = useTerminalStore((s) => s.setViewportSize);
  const updateRatio = useTerminalStore((s) => s.updateRatio);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const sync = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize({ width: rect.width, height: rect.height });
      }
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver(sync);
    obs.observe(el);
    return () => obs.disconnect();
  }, [setViewportSize]);

  const startResize = (
    tabId: string,
    gutter: FlatGutterLayout,
    e: ReactMouseEvent<HTMLElement>,
  ) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const container = rootRef.current;
    if (!container) return;
    const rootRect = container.getBoundingClientRect();
    const isHorizontal = gutter.direction === 'horizontal';
    const parentStart = isHorizontal
      ? rootRect.left + resolveLinearDimPx(gutter.parentRect.left, rootRect.width)
      : rootRect.top + resolveLinearDimPx(gutter.parentRect.top, rootRect.height);
    const parentSize = isHorizontal
      ? resolveLinearDimPx(gutter.parentRect.width, rootRect.width)
      : resolveLinearDimPx(gutter.parentRect.height, rootRect.height);
    const bounds = computeSplitRatioBounds(gutter.node, parentSize);
    trackResize(isHorizontal ? 'col-resize' : 'row-resize', (moveEvt) => {
      const pointerPos = isHorizontal ? moveEvt.clientX : moveEvt.clientY;
      const nextRatio = (pointerPos - parentStart) / Math.max(1, parentSize);
      updateRatio(tabId, gutter.splitId, nextRatio, bounds);
    });
  };

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const visibleLeafIds =
    !hidden && activeTab
      ? activeTab.zoomedPaneId
        ? [activeTab.zoomedPaneId]
        : collectLeafPaneIds(activeTab.root)
      : [];
  const visibleTerminalPaneIds = visibleLeafIds.filter((id) => !workbenchPaneIds.includes(id));
  const hasFocusedTerminalPane =
    !hidden && Boolean(activeTab && visibleTerminalPaneIds.includes(activeTab.focusedPaneId));

  return (
    <>
      <div
        ref={rootRef}
        hidden={hidden}
        className="relative z-10 min-h-0 min-w-0 flex-1 overflow-hidden"
      >
        {tabs.map((tab) => {
          const isVisible = !hidden && tab.id === activeTabId;
          const leafOrder = collectLeafPaneIds(tab.root);
          const overlay = computeSplitOverlayLayout(tab.root, tab.zoomedPaneId);
          return (
            <div key={tab.id} className={isVisible ? 'flex h-full w-full' : 'hidden h-full w-full'}>
              <div className="relative flex h-full w-full min-h-0 min-w-0 flex-1">
                {leafOrder.map((paneId, idx) => {
                  const layout = overlay.panes[paneId];
                  if (!layout) return null;
                  const splitChecks = {
                    horizontal: canSplitPaneInTree(tab.root, paneId, 'horizontal', viewportSize),
                    vertical: canSplitPaneInTree(tab.root, paneId, 'vertical', viewportSize),
                  };
                  const isWorkbench = workbenchPaneIds.includes(paneId);
                  return (
                    <div
                      key={paneId}
                      data-pane-slot={paneId}
                      className={
                        layout.hidden ? 'hidden' : 'absolute flex min-h-0 min-w-0 overflow-hidden'
                      }
                      style={layout.hidden ? undefined : linearRectToStyle(layout.rect)}
                    >
                      {isWorkbench ? (
                        <Suspense
                          fallback={
                            <div className="panel-island flex h-full w-full items-center justify-center rounded-skin-md text-[12px] text-muted">
                              {t('peek.loading')}
                            </div>
                          }
                        >
                          <LazyEmbeddedWorkbenchPane
                            paneId={paneId}
                            paneIndex={idx + 1}
                            paneCount={leafOrder.length}
                            isZoomed={tab.zoomedPaneId === paneId}
                            isVisible={isVisible && !layout.hidden}
                            isFocused={isVisible && !layout.hidden && tab.focusedPaneId === paneId}
                            splitChecks={splitChecks}
                          />
                        </Suspense>
                      ) : (
                        <PaneFrame
                          paneId={paneId}
                          paneIndex={idx + 1}
                          paneCount={leafOrder.length}
                          isZoomed={tab.zoomedPaneId === paneId}
                          isFocused={isVisible && tab.focusedPaneId === paneId}
                          isTabVisible={isVisible && !layout.hidden}
                          splitChecks={splitChecks}
                        />
                      )}
                    </div>
                  );
                })}

                {overlay.gutters.map((gutter) => {
                  const isHorizontal = gutter.direction === 'horizontal';
                  return (
                    <hr
                      key={gutter.splitId}
                      aria-orientation={isHorizontal ? 'vertical' : 'horizontal'}
                      aria-valuenow={Math.round(gutter.ratio * 100)}
                      tabIndex={0}
                      data-tooltip={t('pane.resetSplitTooltip')}
                      onMouseDown={(e) => startResize(tab.id, gutter, e)}
                      onDoubleClick={() => {
                        const rootRect = rootRef.current?.getBoundingClientRect();
                        const parentSize = rootRect
                          ? resolveLinearDimPx(
                              isHorizontal ? gutter.parentRect.width : gutter.parentRect.height,
                              isHorizontal ? rootRect.width : rootRect.height,
                            )
                          : undefined;
                        const bounds =
                          parentSize !== undefined
                            ? computeSplitRatioBounds(gutter.node, parentSize)
                            : undefined;
                        updateRatio(tab.id, gutter.splitId, 0.5, bounds);
                      }}
                      style={linearRectToStyle(gutter.rect)}
                      className={[
                        'absolute m-0 flex items-center justify-center border-0 bg-transparent after:rounded-full after:bg-accent-alt after:opacity-0 after:transition-opacity after:content-[""] hover:after:opacity-80',
                        isHorizontal
                          ? 'cursor-col-resize after:h-10 after:w-[2px]'
                          : 'cursor-row-resize after:h-[2px] after:w-10',
                      ].join(' ')}
                    />
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      {!hasFocusedTerminalPane ? (
        <PaneDialogueStrip
          paneId="__workspace_fallback__"
          isFocused
          knownPaneIds={visibleTerminalPaneIds}
          getPaneLabel={(id) => useTerminalStore.getState().panes[id]?.title}
        />
      ) : null}
    </>
  );
}
