import { type MouseEvent as ReactMouseEvent, useRef } from 'react';

import { useResizeDrag } from '@/design-system/primitives';
import { PaneFrame } from './PaneFrame';
import { type SplitNode, collectLeafPaneIds } from './splitTree';
import { useTerminalStore } from './store';

interface NodeViewProps {
  tabId: string;
  node: SplitNode;
  leafOrder: string[];
  focusedPaneId: string;
  isTabVisible: boolean;
}

function SplitNodeView({ tabId, node, leafOrder, focusedPaneId, isTabVisible }: NodeViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const trackResize = useResizeDrag();
  const updateRatio = useTerminalStore((s) => s.updateRatio);

  if (node.type === 'leaf') {
    const paneIndex = Math.max(1, leafOrder.indexOf(node.paneId) + 1);
    return (
      <PaneFrame
        paneId={node.paneId}
        paneIndex={paneIndex}
        isFocused={isTabVisible && focusedPaneId === node.paneId}
        isTabVisible={isTabVisible}
      />
    );
  }

  const isHorizontal = node.direction === 'horizontal';
  const startResize = (e: ReactMouseEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    trackResize(isHorizontal ? 'col-resize' : 'row-resize', (moveEvt) => {
      const nextRatio = isHorizontal
        ? (moveEvt.clientX - rect.left) / Math.max(1, rect.width)
        : (moveEvt.clientY - rect.top) / Math.max(1, rect.height);
      updateRatio(tabId, node.id, nextRatio);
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
        className="flex min-h-0 min-w-0 overflow-hidden"
        style={{ flexGrow: node.ratio, flexShrink: 1, flexBasis: 0 }}
      >
        <SplitNodeView
          tabId={tabId}
          node={node.first}
          leafOrder={leafOrder}
          focusedPaneId={focusedPaneId}
          isTabVisible={isTabVisible}
        />
      </div>

      {/* Tonal gutter split resizer */}
      <hr
        aria-orientation={isHorizontal ? 'vertical' : 'horizontal'}
        aria-valuenow={Math.round(node.ratio * 100)}
        tabIndex={0}
        onMouseDown={startResize}
        className={[
          'm-0 flex shrink-0 items-center justify-center border-0 bg-transparent after:rounded-full after:bg-accent-alt after:opacity-0 after:transition-opacity after:content-[""] hover:after:opacity-80',
          isHorizontal
            ? 'h-full w-[8px] cursor-col-resize after:h-10 after:w-[2px]'
            : 'h-[8px] w-full cursor-row-resize after:h-[2px] after:w-10',
        ].join(' ')}
      />

      <div
        className="flex min-h-0 min-w-0 overflow-hidden"
        style={{ flexGrow: 1 - node.ratio, flexShrink: 1, flexBasis: 0 }}
      >
        <SplitNodeView
          tabId={tabId}
          node={node.second}
          leafOrder={leafOrder}
          focusedPaneId={focusedPaneId}
          isTabVisible={isTabVisible}
        />
      </div>
    </div>
  );
}

export function SplitTreeView() {
  const tabs = useTerminalStore((s) => s.tabs);
  const activeTabId = useTerminalStore((s) => s.activeTabId);

  return (
    <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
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
              node={tab.root}
              leafOrder={leafOrder}
              focusedPaneId={tab.focusedPaneId}
              isTabVisible={isVisible}
            />
          </div>
        );
      })}
    </div>
  );
}
