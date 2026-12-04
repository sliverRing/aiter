import { type ReactNode, useCallback, useLayoutEffect, useRef } from 'react';

export interface SegmentedOption<T extends string = string> {
  id: T;
  label: ReactNode;
  title?: string | undefined;
  badge?: ReactNode | undefined;
  disabled?: boolean | undefined;
}

export interface SegmentedControlProps<T extends string = string> {
  value: T;
  options: ReadonlyArray<SegmentedOption<T>>;
  onChange: (value: T) => void;
  ariaLabel?: string | undefined;
  fullWidth?: boolean | undefined;
  size?: 'xs' | 'sm' | 'md' | undefined;
  className?: string | undefined;
}

interface SegmentedThumbSnapshot<T extends string> {
  activeId: T;
  left: number;
  width: number;
}

const SEG_FLIP_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
const SEG_FLIP_MS = 200;

function isReducedMotionPreferred(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function SegmentedControl<T extends string = string>({
  value,
  options,
  onChange,
  ariaLabel,
  fullWidth = false,
  size = 'sm',
  className,
}: SegmentedControlProps<T>) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLSpanElement | null>(null);
  const committedSnapRef = useRef<SegmentedThumbSnapshot<T> | null>(null);
  const liveClickSnapRef = useRef<SegmentedThumbSnapshot<T> | null>(null);
  const runningAnimRef = useRef<Animation | null>(null);

  const count = Math.max(1, options.length);
  const activeOptionId = options.some((o) => o.id === value) ? value : (options[0]?.id ?? value);

  const measureThumb = useCallback((activeId: T): SegmentedThumbSnapshot<T> | null => {
    const trackEl = trackRef.current;
    const thumbEl = thumbRef.current;
    if (!trackEl || !thumbEl) return null;
    const trackRect = trackEl.getBoundingClientRect();
    const thumbRect = thumbEl.getBoundingClientRect();
    if (trackRect.width <= 0 || thumbRect.width <= 0) return null;
    return {
      activeId,
      left: thumbRect.left - trackRect.left,
      width: thumbRect.width,
    };
  }, []);

  useLayoutEffect(() => {
    const prev = liveClickSnapRef.current ?? committedSnapRef.current;
    liveClickSnapRef.current = null;
    runningAnimRef.current?.cancel();
    runningAnimRef.current = null;

    const next = measureThumb(activeOptionId);
    if (!next) return;
    committedSnapRef.current = next;

    if (!prev || prev.activeId === activeOptionId || isReducedMotionPreferred()) {
      return;
    }

    const thumbEl = thumbRef.current;
    if (thumbEl && typeof thumbEl.animate === 'function') {
      const dx = prev.left - next.left;
      runningAnimRef.current = thumbEl.animate(
        [
          { transform: `translate3d(${dx}px, 0, 0)`, width: `${prev.width}px` },
          { transform: 'translate3d(0, 0, 0)', width: `${next.width}px` },
        ],
        { duration: SEG_FLIP_MS, easing: SEG_FLIP_EASING },
      );
    }
  }, [activeOptionId, measureThumb]);

  const sizeClass =
    size === 'xs'
      ? 'h-[22px] text-[10.5px]'
      : size === 'sm'
        ? 'h-[26px] text-[11px]'
        : 'h-[30px] text-[12px]';
  const padClass = size === 'xs' ? 'px-2' : size === 'sm' ? 'px-2.5' : 'px-3';

  return (
    <div
      ref={trackRef}
      role="tablist"
      aria-label={ariaLabel}
      className={[
        'skin-segmented-track relative items-center gap-0.5 rounded-skin-sm p-0.5 select-none',
        fullWidth ? 'grid w-full' : 'inline-flex max-w-full',
        sizeClass,
        className ?? '',
      ].join(' ')}
      style={fullWidth ? { gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` } : undefined}
    >
      {options.map((opt) => {
        const active = opt.id === activeOptionId;
        const isPrimitiveLabel = typeof opt.label === 'string' || typeof opt.label === 'number';
        return (
          <button
            key={opt.id}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={opt.disabled}
            data-active={active ? 'true' : 'false'}
            data-tooltip={opt.title}
            onClick={() => {
              if (opt.disabled || opt.id === activeOptionId) return;
              liveClickSnapRef.current = measureThumb(activeOptionId);
              onChange(opt.id);
            }}
            className={[
              'skin-segmented-btn relative inline-flex h-full min-w-0 cursor-pointer items-center justify-center gap-1 rounded-[4px] font-medium leading-[1.2] transition-colors disabled:cursor-not-allowed disabled:opacity-45',
              padClass,
              active ? 'text-primary' : 'text-secondary hover:text-primary',
            ].join(' ')}
          >
            {active ? (
              <span
                ref={thumbRef}
                aria-hidden="true"
                className="skin-segmented-thumb skin-segmented-thumb-inline"
              />
            ) : null}
            <span className="relative z-10 inline-flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap">
              {isPrimitiveLabel ? <span className="truncate">{opt.label}</span> : opt.label}
              {opt.badge}
            </span>
          </button>
        );
      })}
    </div>
  );
}
