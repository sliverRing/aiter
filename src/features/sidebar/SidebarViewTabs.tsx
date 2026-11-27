import { useCallback, useLayoutEffect, useRef } from 'react';

import type { TranslateFn } from '@/core/i18n';
import { type SemanticIconId, SkinIcon, type SkinIconProps } from '@/design-system/icons';
import type { SidebarViewMode } from './store';

export interface SidebarViewTabsProps {
  activeView: SidebarViewMode;
  isGitRepo: boolean;
  showDatabase?: boolean | undefined;
  changeCount: number;
  packId: SkinIconProps['packId'];
  t: TranslateFn;
  onChangeView: (view: SidebarViewMode) => void;
}

interface SidebarTabItem {
  id: SidebarViewMode;
  icon: SemanticIconId;
  label: string;
  tooltip: string;
  badge: number | null;
}

interface TabBarLayoutSnapshot {
  activeView: SidebarViewMode;
  activeIndex: number;
  thumbLeft: number;
  thumbWidth: number;
  centers: Partial<Record<SidebarViewMode, number>>;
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

export function SidebarViewTabs({
  activeView,
  isGitRepo,
  showDatabase = true,
  changeCount,
  packId,
  t,
  onChangeView,
}: SidebarViewTabsProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLSpanElement | null>(null);
  const labelRef = useRef<HTMLSpanElement | null>(null);
  const contentRefs = useRef<Partial<Record<SidebarViewMode, HTMLSpanElement | null>>>({});
  const committedSnapRef = useRef<TabBarLayoutSnapshot | null>(null);
  const liveClickSnapRef = useRef<TabBarLayoutSnapshot | null>(null);
  const runningAnimsRef = useRef<Animation[]>([]);

  const tabs: SidebarTabItem[] = [
    {
      id: 'tree',
      icon: 'tree-view',
      label: t('sidebar.explorerTitle'),
      tooltip: t('sidebar.explorerTitle'),
      badge: null,
    },
    ...(isGitRepo
      ? [
          {
            id: 'changes' as const,
            icon: 'git-changes' as const,
            label: t('sidebar.changesTab'),
            tooltip:
              changeCount > 0
                ? `${t('sidebar.changesTab')} (${changeCount})`
                : t('sidebar.changesTab'),
            badge: changeCount > 0 ? changeCount : null,
          },
        ]
      : []),
    {
      id: 'search',
      icon: 'search',
      label: t('sidebar.searchTab'),
      tooltip: t('sidebar.searchTab'),
      badge: null,
    },
    ...(showDatabase
      ? [
          {
            id: 'database' as const,
            icon: 'database' as const,
            label: t('sidebar.databaseTab'),
            tooltip: t('sidebar.databaseTab'),
            badge: null,
          },
        ]
      : []),
  ];

  const measureSnapshot = useCallback(
    (view: SidebarViewMode, viewIndex: number): TabBarLayoutSnapshot | null => {
      const trackEl = trackRef.current;
      const thumbEl = thumbRef.current;
      if (!trackEl || !thumbEl) return null;
      const trackRect = trackEl.getBoundingClientRect();
      const thumbRect = thumbEl.getBoundingClientRect();
      if (trackRect.width <= 0 || thumbRect.width <= 0) return null;
      const centers: Partial<Record<SidebarViewMode, number>> = {};
      for (const id of ['tree', 'changes', 'search', 'database'] as const) {
        const el = contentRefs.current[id];
        if (el) {
          const r = el.getBoundingClientRect();
          centers[id] = r.left - trackRect.left + r.width / 2;
        }
      }
      return {
        activeView: view,
        activeIndex: viewIndex,
        thumbLeft: thumbRect.left - trackRect.left,
        thumbWidth: thumbRect.width,
        centers,
      };
    },
    [],
  );

  const activeIndex = Math.max(
    0,
    tabs.findIndex((item) => item.id === activeView),
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when git tab visibility changes
  useLayoutEffect(() => {
    const prev = liveClickSnapRef.current ?? committedSnapRef.current;
    liveClickSnapRef.current = null;

    for (const anim of runningAnimsRef.current) {
      anim.cancel();
    }
    runningAnimsRef.current = [];

    const next = measureSnapshot(activeView, activeIndex);
    if (!next) return;
    committedSnapRef.current = next;

    if (!prev || prev.activeView === activeView || isReducedMotionPreferred()) {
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

    for (const id of ['tree', 'changes', 'search', 'database'] as const) {
      const el = contentRefs.current[id];
      const prevCenter = prev.centers[id];
      const nextCenter = next.centers[id];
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
  }, [activeView, activeIndex, isGitRepo, measureSnapshot]);

  return (
    <div className="shrink-0 px-2 pb-1.5">
      <div
        ref={trackRef}
        role="tablist"
        className="skin-segmented-track flex items-center gap-0.5 rounded-skin-sm bg-terminal/55 p-0.5"
      >
        {tabs.map((tab) => {
          const isActive = activeView === tab.id;
          const showBadge = tab.badge !== null;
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
              data-tooltip={tab.tooltip}
              onClick={() => {
                if (tab.id === activeView) return;
                liveClickSnapRef.current = measureSnapshot(activeView, activeIndex);
                onChangeView(tab.id);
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
    </div>
  );
}
