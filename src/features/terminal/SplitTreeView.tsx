import { type MouseEvent as ReactMouseEvent, useEffect, useRef } from 'react';

import { useI18n } from '@/core/i18n';
import { useResizeDrag } from '@/design-system/primitives';
import { PaneFrame } from './PaneFrame';
import {
  type SplitNode,
  type SplitViewportSize,
  canSplitPaneInTree,
  collectLeafPaneIds,
  computeSplitRatioBounds,
  containsPane,
} from './splitTree';
import { useTerminalStore } from './store';

interface NodeViewProps {
  tabId: string;
  tabRoot: SplitNode;
  node: SplitNode;
  leafOrder: string[];
  focusedPaneId: string;
  zoomedPaneId: string | null;
  viewportSize: SplitViewportSize | null;
  isTabVisible: boolean;
}

function SplitNodeView({
  tabId,
  tabRoot,
  node,
  leafOrder,
  focusedPaneId,
  zoomedPaneId,
  viewportSize,
  isTabVisible,
}: NodeViewProps) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const trackResize = useResizeDrag();
  const updateRatio = useTerminalStore((s) => s.updateRatio);

  if (node.type === 'leaf') {
    const paneIndex = Math.max(1, leafOrder.indexOf(node.paneId) + 1);
    const splitRightCheck = canSplitPaneInTree(tabRoot, node.paneId, 'horizontal', viewportSize);
    const splitDownCheck = canSplitPaneInTree(tabRoot, node.paneId, 'vertical', viewportSize);
    return (
      <PaneFrame
        paneId={node.paneId}
        paneIndex={paneIndex}
        paneCount={leafOrder.length}
        isZoomed={zoomedPaneId === node.paneId}
        isFocused={isTabVisible && focusedPaneId === node.paneId}
        isTabVisible={isTabVisible}
        splitRightCheck={splitRightCheck}
        splitDownCheck={splitDownCheck}
      />
    );
  }

  const isHorizontal = node.direction === 'horizontal';
  const hideFirst = Boolean(zoomedPaneId && !containsPane(node.first, zoomedPaneId));
  const hideSecond = Boolean(zoomedPaneId && !containsPane(node.second, zoomedPaneId));
  const isZoomBranchActive = hideFirst || hideSecond;

  const startResize = (e: ReactMouseEvent<HTMLElement>) => {
    if (e.button !== 0 || isZoomBranchActive) return;
    e.preventDefault();
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const bounds = computeSplitRatioBounds(node, isHorizontal ? rect.width : rect.height);
    trackResize(isHorizontal ? 'col-resize' : 'row-resize', (moveEvt) => {
      const nextRatio = isHorizontal
        ? (moveEvt.clientX - rect.left) / Math.max(1, rect.width)
        : (moveEvt.clientY - rect.top) / Math.max(1, rect.height);
      updateRatio(tabId, node.id, nextRatio, bounds);
    });
  };

  return (
    <div
      ref={containerRef}
      className={[
        'flex h-full w-full min-h-0 min-w-0',
        isHorizontal ? 'flex-row' : 'flex-col',
      ].join(' ')}
    >
      <div
        className={hideFirst ? 'hidden' : 'flex min-h-0 min-w-0 overflow-hidden'}
        style={
          hideFirst
            ? undefined
            : hideSecond
              ? { flex: '1 1 0%' }
              : { flexGrow: node.ratio, flexShrink: 1, flexBasis: 0 }
        }
      >
        <SplitNodeView
          tabId={tabId}
          tabRoot={tabRoot}
          node={node.first}
          leafOrder={leafOrder}
          focusedPaneId={focusedPaneId}
          zoomedPaneId={zoomedPaneId}
          viewportSize={viewportSize}
          isTabVisible={isTabVisible && !hideFirst}
        />
      </div>

      {/* Tonal gutter split resizer */}
      {!isZoomBranchActive ? (
        <hr
          aria-orientation={isHorizontal ? 'vertical' : 'horizontal'}
          aria-valuenow={Math.round(node.ratio * 100)}
          tabIndex={0}
          data-tooltip={t('pane.resetSplitTooltip')}
          onMouseDown={startResize}
          onDoubleClick={() => {
            const rect = containerRef.current?.getBoundingClientRect();
            const bounds = rect
              ? computeSplitRatioBounds(node, isHorizontal ? rect.width : rect.height)
              : undefined;
            updateRatio(tabId, node.id, 0.5, bounds);
          }}
          className={[
            'm-0 flex shrink-0 items-center justify-center border-0 bg-transparent after:rounded-full after:bg-accent-alt after:opacity-0 after:transition-opacity after:content-[""] hover:after:opacity-80',
            isHorizontal
              ? 'h-full w-[8px] cursor-col-resize after:h-10 after:w-[2px]'
              : 'h-[8px] w-full cursor-row-resize after:h-[2px] after:w-10',
          ].join(' ')}
        />
      ) : null}

      <div
        className={hideSecond ? 'hidden' : 'flex min-h-0 min-w-0 overflow-hidden'}
        style={
          hideSecond
            ? undefined
            : hideFirst
              ? { flex: '1 1 0%' }
              : { flexGrow: 1 - node.ratio, flexShrink: 1, flexBasis: 0 }
        }
      >
        <SplitNodeView
          tabId={tabId}
          tabRoot={tabRoot}
          node={node.second}
          leafOrder={leafOrder}
          focusedPaneId={focusedPaneId}
          zoomedPaneId={zoomedPaneId}
          viewportSize={viewportSize}
          isTabVisible={isTabVisible && !hideSecond}
        />
      </div>
    </div>
  );
}

export function SplitTreeView() {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const tabs = useTerminalStore((s) => s.tabs);
  const activeTabId = useTerminalStore((s) => s.activeTabId);
  const viewportSize = useTerminalStore((s) => s.viewportSize);
  const setViewportSize = useTerminalStore((s) => s.setViewportSize);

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

  return (
    <div ref={rootRef} className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
      {tabs.map((tab) => {
        const isVisible = tab.id === activeTabId;
        const leafOrder = collectLeafPaneIds(tab.root);
        return (
          <div
            key={tab.id}
            className={isVisible ? 'tab-stage-enter flex h-full w-full' : 'hidden h-full w-full'}
          >
            <SplitNodeView
              tabId={tab.id}
              tabRoot={tab.root}
              node={tab.root}
              leafOrder={leafOrder}
              focusedPaneId={tab.focusedPaneId}
              zoomedPaneId={tab.zoomedPaneId}
              viewportSize={viewportSize}
              isTabVisible={isVisible}
            />
          </div>
        );
      })}
    </div>
  );
}
