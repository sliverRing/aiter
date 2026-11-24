import { type RefObject, useCallback, useEffect, useState } from 'react';

export interface VirtualRange {
  startIndex: number;
  endIndex: number;
  totalHeight: number;
  offsetTop: number;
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

export function useVirtualRows(
  containerRef: RefObject<HTMLElement | null>,
  totalCount: number,
  rowHeight = 28,
): VirtualRange {
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(480);

  const measure = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    setScrollTop(el.scrollTop);
    setViewportHeight(el.clientHeight);
  }, [containerRef]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    measure();

    const onScroll = () => setScrollTop(el.scrollTop);
    el.addEventListener('scroll', onScroll, { passive: true });
    const observer = new ResizeObserver(() => setViewportHeight(el.clientHeight));
    observer.observe(el);

    return () => {
      el.removeEventListener('scroll', onScroll);
      observer.disconnect();
    };
  }, [containerRef, measure]);

  return computeVirtualRange(scrollTop, viewportHeight, totalCount, rowHeight);
}
