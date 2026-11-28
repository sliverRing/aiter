import { useCallback, useLayoutEffect, useRef } from 'react';

import { type SemanticIconId, SkinIcon, type SkinIconProps } from '../icons';

export interface AdaptiveTabItem<T extends string = string> {
  id: T;
  icon: SemanticIconId;
  label: string;
  tooltip?: string | undefined;
  badge?: number | null | undefined;
}

export interface AdaptiveTabBarProps<T extends string = string> {
  value: T;
  tabs: ReadonlyArray<AdaptiveTabItem<T>>;
  onChange: (value: T) => void;
  packId?: SkinIconProps['packId'];
  ariaLabel?: string | undefined;
  className?: string | undefined;
}

interface TabBarLayoutSnapshot<T extends string> {
  activeView: T;
  activeIndex: number;
  thumbLeft: number;
  thumbWidth: number;
  centers: Partial<Record<T, number>>;
}

const TAB_FLIP_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
const TAB_FLIP_MS = 220;

function isReducedMotionPreferred(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function AdaptiveTabBar<T extends string = string>({
  value,
  tabs,
  onChange,
  packId,
  ariaLabel,
  className,
}: AdaptiveTabBarProps<T>) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLSpanElement | null>(null);
  const labelRef = useRef<HTMLSpanElement | null>(null);
  const contentRefs = useRef<Partial<Record<T, HTMLSpanElement | null>>>({});
  const committedSnapRef = useRef<TabBarLayoutSnapshot<T> | null>(null);
  const liveClickSnapRef = useRef<TabBarLayoutSnapshot<T> | null>(null);
  const runningAnimsRef = useRef<Animation[]>([]);

  const tabIdsKey = tabs.map((item) => item.id).join('|');
  const activeIndex = Math.max(
    0,
    tabs.findIndex((item) => item.id === value),
  );

  const measureSnapshot = useCallback(
    (activeId: T, idx: number): TabBarLayoutSnapshot<T> | null => {
      const trackEl = trackRef.current;
      const thumbEl = thumbRef.current;
      if (!trackEl || !thumbEl) return null;
      const trackRect = trackEl.getBoundingClientRect();
      const thumbRect = thumbEl.getBoundingClientRect();
      if (trackRect.width <= 0 || thumbRect.width <= 0) return null;
      const centers: Partial<Record<T, number>> = {};
      for (const item of tabs) {
        const el = contentRefs.current[item.id];
        if (el) {
          const r = el.getBoundingClientRect();
          centers[item.id] = r.left - trackRect.left + r.width / 2;
        }
      }
      return {
        activeView: activeId,
        activeIndex: idx,
        thumbLeft: thumbRect.left - trackRect.left,
        thumbWidth: thumbRect.width,
        centers,
      };
    },
    [tabs],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when tab set or active item changes
  useLayoutEffect(() => {
    const prev = liveClickSnapRef.current ?? committedSnapRef.current;
    liveClickSnapRef.current = null;

    for (const anim of runningAnimsRef.current) {
      anim.cancel();
    }
    runningAnimsRef.current = [];

    const next = measureSnapshot(value, activeIndex);
    if (!next) return;
    committedSnapRef.current = next;

    if (!prev || prev.activeView === value || isReducedMotionPreferred()) {
      return;
    }

    const thumbEl = thumbRef.current;
    if (thumbEl && typeof thumbEl.animate === 'function') {
      const dx = prev.thumbLeft - next.thumbLeft;
      runningAnimsRef.current.push(
        thumbEl.animate(
          [
            { transform: `translate3d(${dx}px, 0, 0)`, width: `${prev.thumbWidth}px` },
            { transform: 'translate3d(0, 0, 0)', width: `${next.thumbWidth}px` },
          ],
          { duration: TAB_FLIP_MS, easing: TAB_FLIP_EASING },
        ),
      );
    }

    for (const item of tabs) {
      const el = contentRefs.current[item.id];
      const prevCenter = prev.centers[item.id];
      const nextCenter = next.centers[item.id];
      if (
        el &&
        typeof el.animate === 'function' &&
        prevCenter !== undefined &&
        nextCenter !== undefined &&
        Math.abs(prevCenter - nextCenter) > 0.5
      ) {
        runningAnimsRef.current.push(
          el.animate(
            [
              { transform: `translate3d(${prevCenter - nextCenter}px, 0, 0)` },
              { transform: 'translate3d(0, 0, 0)' },
            ],
            { duration: TAB_FLIP_MS, easing: TAB_FLIP_EASING },
          ),
        );
      }
    }

    const labelEl = labelRef.current;
    if (labelEl && typeof labelEl.animate === 'function') {
      const dir = next.activeIndex >= prev.activeIndex ? 1 : -1;
      runningAnimsRef.current.push(
        labelEl.animate(
          [
            { opacity: 0, transform: `translate3d(${dir * 6}px, 0, 0)` },
            { opacity: 1, transform: 'translate3d(0, 0, 0)' },
          ],
          { duration: 190, easing: TAB_FLIP_EASING },
        ),
      );
    }
  }, [value, activeIndex, tabIdsKey, measureSnapshot]);

  return (
    <div
      ref={trackRef}
      role="tablist"
      aria-label={ariaLabel}
      className={[
        'skin-segmented-track flex items-center gap-0.5 rounded-skin-sm bg-terminal/55 p-0.5 select-none',
        className ?? '',
      ].join(' ')}
    >
      {tabs.map((tab) => {
        const isActive = value === tab.id;
        const showBadge = tab.badge !== null && tab.badge !== undefined && tab.badge > 0;
        const widthClass = isActive
          ? 'min-w-0 flex-1 px-2 text-primary'
          : showBadge
            ? 'shrink-0 px-1.5 text-muted hover:text-primary'
            : 'w-[28px] shrink-0 px-0 text-muted hover:text-primary';

        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={isActive}
            aria-label={tab.label}
            data-active={isActive ? 'true' : 'false'}
            data-tooltip={tab.tooltip ?? tab.label}
            onClick={() => {
              if (tab.id === value) return;
              liveClickSnapRef.current = measureSnapshot(value, activeIndex);
              onChange(tab.id);
            }}
            className={[
              'skin-segmented-btn relative flex h-[22px] cursor-pointer items-center justify-center rounded-[4px] text-[11px] font-medium transition-colors duration-150',
              widthClass,
            ].join(' ')}
          >
            {isActive ? (
              <span
                ref={thumbRef}
                aria-hidden="true"
                className="skin-segmented-thumb skin-segmented-thumb-inline"
              />
            ) : null}
            <span
              ref={(el) => {
                contentRefs.current[tab.id] = el;
              }}
              className="relative z-10 flex min-w-0 items-center justify-center gap-1 overflow-hidden"
            >
              <SkinIcon name={tab.icon} size={14} packId={packId} className="shrink-0" />
              {isActive ? (
                <span ref={labelRef} className="truncate whitespace-nowrap">
                  {tab.label}
                </span>
              ) : null}
              {showBadge ? (
                <span className="shrink-0 rounded-full bg-surface/90 px-1 font-mono text-[10px] text-accent-alt tabular-nums-strict">
                  {tab.badge}
                </span>
              ) : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}
