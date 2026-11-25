import { type RefObject, useEffect, useState } from 'react';

export interface VirtualRange {
  startIndex: number;
  endIndex: number;
  totalHeight: number;
  offsetTop: number;
}

export type VirtualScrollTarget = HTMLElement | null | RefObject<HTMLElement | null>;

export function resolveNextViewportHeight(prevHeight: number, measuredHeight: number): number {
  if (!Number.isFinite(measuredHeight) || measuredHeight <= 0) {
    return prevHeight;
  }
  return measuredHeight;
}

export function computeVirtualRange(
  scrollTop: number,
  viewportHeight: number,
  totalCount: number,
  rowHeight: number,
  overscan = 6,
): VirtualRange {
  const totalHeight = totalCount * rowHeight;
  if (totalCount === 0 || rowHeight <= 0) {
    return { startIndex: 0, endIndex: 0, totalHeight: 0, offsetTop: 0 };
  }
  const visibleStart = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const visibleCount = Math.ceil(Math.max(rowHeight, viewportHeight) / rowHeight);
  const startIndex = Math.max(0, visibleStart - overscan);
  const endIndex = Math.min(totalCount, visibleStart + visibleCount + overscan);
  return {
    startIndex,
    endIndex,
    totalHeight,
    offsetTop: startIndex * rowHeight,
  };
}

function resolveScrollElement(container: VirtualScrollTarget): HTMLElement | null {
  if (!container) return null;
  if (typeof HTMLElement !== 'undefined' && container instanceof HTMLElement) {
    return container;
  }
  if ('current' in container) {
    return container.current;
  }
  return null;
}

export function useVirtualRows(
  container: VirtualScrollTarget,
  totalCount: number,
  rowHeight = 28,
  remeasureKey?: string | number | undefined,
): VirtualRange {
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(640);
  const el = resolveScrollElement(container);

  useEffect(() => {
    if (!el) return;
    const syncViewport = () => {
      setScrollTop(el.scrollTop);
      setViewportHeight((prev) => resolveNextViewportHeight(prev, el.clientHeight));
    };

    if (remeasureKey !== undefined) {
      syncViewport();
    } else {
      syncViewport();
    }
    const rafId = requestAnimationFrame(syncViewport);
    const settleTimer = setTimeout(syncViewport, 280);

    const onScroll = () => {
      setScrollTop(el.scrollTop);
      setViewportHeight((prev) => resolveNextViewportHeight(prev, el.clientHeight));
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    const observer = new ResizeObserver(() => {
      setViewportHeight((prev) => resolveNextViewportHeight(prev, el.clientHeight));
    });
    observer.observe(el);
    window.addEventListener('resize', syncViewport);

    return () => {
      cancelAnimationFrame(rafId);
      clearTimeout(settleTimer);
      el.removeEventListener('scroll', onScroll);
      observer.disconnect();
      window.removeEventListener('resize', syncViewport);
    };
  }, [el, remeasureKey]);

  return computeVirtualRange(scrollTop, viewportHeight, totalCount, rowHeight);
}
