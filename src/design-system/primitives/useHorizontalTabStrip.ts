import { useCallback, useEffect, useRef, useState } from 'react';

export type HorizontalOverflowSide = 'none' | 'left' | 'right' | 'both';

const DEFAULT_PEEK_MARGIN_PX = 28;
const OVERFLOW_EPSILON_PX = 2;
const LINE_SCROLL_PX = 32;

export interface WheelDeltaInput {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
}

export interface HorizontalRevealInput {
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
  stripLeft: number;
  itemLeft: number;
  itemRight: number;
  peekMargin?: number | undefined;
}

/**
 * Converts vertical mouse-wheel deltas into horizontal scroll deltas when
 * vertical motion dominates, while returning `null` for horizontal trackpad
 * gestures so native momentum scrolling remains untouched.
 */
export function computeWheelHorizontalDelta(
  event: WheelDeltaInput,
  clientWidth: number,
): number | null {
  const scale =
    event.deltaMode === 1
      ? LINE_SCROLL_PX
      : event.deltaMode === 2
        ? Math.max(120, clientWidth * 0.85)
        : 1;

  const pxX = event.deltaX * scale;
  const pxY = event.deltaY * scale;

  if (Math.abs(pxY) <= Math.abs(pxX) || pxY === 0) {
    return null;
  }
  return pxY;
}

export function computeHorizontalOverflowSide(
  scrollLeft: number,
  scrollWidth: number,
  clientWidth: number,
): HorizontalOverflowSide {
  const maxScroll = scrollWidth - clientWidth;
  if (maxScroll <= OVERFLOW_EPSILON_PX || clientWidth <= 0) {
    return 'none';
  }
  const hasLeft = scrollLeft > OVERFLOW_EPSILON_PX;
  const hasRight = scrollLeft < maxScroll - OVERFLOW_EPSILON_PX;
  if (hasLeft && hasRight) return 'both';
  if (hasLeft) return 'left';
  if (hasRight) return 'right';
  return 'none';
}

/**
 * Computes the next `scrollLeft` needed to pull a clipped or edge-adjacent tab
 * comfortably into view with `peekMargin` breathing room so neighboring tabs
 * remain discoverable. Returns `null` when the tab is already well within view.
 */
export function computeHorizontalRevealScrollLeft({
  scrollLeft,
  scrollWidth,
  clientWidth,
  stripLeft,
  itemLeft,
  itemRight,
  peekMargin = DEFAULT_PEEK_MARGIN_PX,
}: HorizontalRevealInput): number | null {
  const maxScroll = Math.max(0, scrollWidth - clientWidth);
  if (maxScroll <= 0 || clientWidth <= 0) {
    return null;
  }

  const itemWidth = Math.max(0, itemRight - itemLeft);
  const margin =
    itemWidth + peekMargin * 2 > clientWidth
      ? Math.max(0, Math.floor((clientWidth - itemWidth) / 2))
      : peekMargin;

  const relLeft = itemLeft - stripLeft;
  const relRight = itemRight - stripLeft;

  let target: number | null = null;
  if (relLeft < margin) {
    target = Math.max(0, Math.min(maxScroll, scrollLeft + relLeft - margin));
  } else if (relRight > clientWidth - margin) {
    target = Math.max(0, Math.min(maxScroll, scrollLeft + (relRight - (clientWidth - margin))));
  }

  if (target === null || Math.abs(target - scrollLeft) < 0.5) {
    return null;
  }
  return Math.round(target);
}

export interface UseHorizontalTabStripOptions {
  activeId: string | null;
  itemCount: number;
  peekMargin?: number | undefined;
}

export function useHorizontalTabStrip({
  activeId,
  itemCount,
  peekMargin = DEFAULT_PEEK_MARGIN_PX,
}: UseHorizontalTabStripOptions) {
  const [stripEl, setStripEl] = useState<HTMLDivElement | null>(null);
  const stripElRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const [overflowSide, setOverflowSide] = useState<HorizontalOverflowSide>('none');

  const stripRef = useCallback((node: HTMLDivElement | null) => {
    stripElRef.current = node;
    setStripEl(node);
  }, []);

  const syncOverflow = useCallback(() => {
    const el = stripElRef.current;
    if (!el) {
      setOverflowSide('none');
      return;
    }
    const next = computeHorizontalOverflowSide(el.scrollLeft, el.scrollWidth, el.clientWidth);
    setOverflowSide((prev) => (prev === next ? prev : next));
  }, []);

  const scrollItemIntoView = useCallback(
    (itemId: string, behavior: ScrollBehavior = 'smooth') => {
      if (typeof window === 'undefined') return;
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        const el = stripElRef.current;
        if (!el) return;

        let targetChild: HTMLElement | null = null;
        const candidates = el.querySelectorAll<HTMLElement>('[data-strip-item]');
        for (const candidate of candidates) {
          if (candidate.getAttribute('data-strip-item') === itemId) {
            targetChild = candidate;
            break;
          }
        }
        if (!targetChild) {
          syncOverflow();
          return;
        }

        let stripLeft = 0;
        let itemLeft = 0;
        let itemRight = 0;
        if (targetChild.offsetWidth > 0 && el.clientWidth > 0) {
          const trackOffset =
            targetChild.offsetParent === el
              ? targetChild.offsetLeft
              : targetChild.offsetLeft - el.offsetLeft;
          itemLeft = trackOffset - el.scrollLeft;
          itemRight = itemLeft + targetChild.offsetWidth;
        } else {
          const stripRect = el.getBoundingClientRect();
          const itemRect = targetChild.getBoundingClientRect();
          stripLeft = stripRect.left;
          itemLeft = itemRect.left;
          itemRight = itemRect.right;
        }
        const nextScrollLeft = computeHorizontalRevealScrollLeft({
          scrollLeft: el.scrollLeft,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          stripLeft,
          itemLeft,
          itemRight,
          peekMargin,
        });

        if (nextScrollLeft !== null) {
          if (typeof el.scrollTo === 'function') {
            el.scrollTo({ left: nextScrollLeft, behavior });
          } else {
            el.scrollLeft = nextScrollLeft;
          }
        }
        syncOverflow();
      });
    },
    [peekMargin, syncOverflow],
  );

  useEffect(() => {
    if (!stripEl) return;

    const handleWheel = (event: WheelEvent) => {
      if (stripEl.scrollWidth <= stripEl.clientWidth + OVERFLOW_EPSILON_PX) return;
      const delta = computeWheelHorizontalDelta(event, stripEl.clientWidth);
      if (delta === null) return;
      event.preventDefault();
      event.stopPropagation();
      const maxScroll = Math.max(0, stripEl.scrollWidth - stripEl.clientWidth);
      stripEl.scrollLeft = Math.max(0, Math.min(maxScroll, stripEl.scrollLeft + delta));
      syncOverflow();
    };

    const handleScroll = () => {
      syncOverflow();
    };

    stripEl.addEventListener('wheel', handleWheel, { passive: false });
    stripEl.addEventListener('scroll', handleScroll, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        syncOverflow();
      });
      resizeObserver.observe(stripEl);
    }

    syncOverflow();

    return () => {
      stripEl.removeEventListener('wheel', handleWheel);
      stripEl.removeEventListener('scroll', handleScroll);
      resizeObserver?.disconnect();
      if (rafRef.current !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [stripEl, syncOverflow]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: itemCount intentionally triggers overflow & reveal recalculation when tabs are added/closed
  useEffect(() => {
    if (!stripEl) return;
    if (activeId) {
      scrollItemIntoView(activeId, 'smooth');
    } else {
      syncOverflow();
    }
  }, [stripEl, activeId, itemCount, scrollItemIntoView, syncOverflow]);

  return {
    stripRef,
    overflowSide,
    scrollItemIntoView,
  };
}
