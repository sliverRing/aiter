import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { Keycap } from './Keycap';
import { usePresence } from './usePresence';

export type TooltipSide = 'top' | 'bottom' | 'left' | 'right';

export interface TooltipRect {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface TooltipSize {
  width: number;
  height: number;
}

export interface TooltipViewport {
  width: number;
  height: number;
}

export interface TooltipPlacement {
  top: number;
  left: number;
  side: TooltipSide;
}

interface TooltipEntry {
  el: HTMLElement;
  text: string;
  keys: string[];
  side: TooltipSide;
}

const GAP = 7;
const MARGIN = 8;

export function computeTooltipPosition(
  anchor: TooltipRect,
  tip: TooltipSize,
  viewport: TooltipViewport,
  preferredSide: TooltipSide = 'bottom',
): TooltipPlacement {
  let side: TooltipSide = preferredSide;

  if (
    preferredSide === 'bottom' &&
    anchor.bottom + GAP + tip.height > viewport.height - MARGIN &&
    anchor.top - GAP - tip.height >= MARGIN
  ) {
    side = 'top';
  } else if (
    preferredSide === 'top' &&
    anchor.top - GAP - tip.height < MARGIN &&
    anchor.bottom + GAP + tip.height <= viewport.height - MARGIN
  ) {
    side = 'bottom';
  } else if (
    preferredSide === 'left' &&
    anchor.left - GAP - tip.width < MARGIN &&
    anchor.right + GAP + tip.width <= viewport.width - MARGIN
  ) {
    side = 'right';
  } else if (
    preferredSide === 'right' &&
    anchor.right + GAP + tip.width > viewport.width - MARGIN &&
    anchor.left - GAP - tip.width >= MARGIN
  ) {
    side = 'left';
  }

  let left = anchor.left + anchor.width / 2 - tip.width / 2;
  let top = anchor.bottom + GAP;

  if (side === 'top') {
    top = anchor.top - GAP - tip.height;
  } else if (side === 'left') {
    left = anchor.left - GAP - tip.width;
    top = anchor.top + anchor.height / 2 - tip.height / 2;
  } else if (side === 'right') {
    left = anchor.right + GAP;
    top = anchor.top + anchor.height / 2 - tip.height / 2;
  }

  const maxLeft = Math.max(MARGIN, viewport.width - tip.width - MARGIN);
  const maxTop = Math.max(MARGIN, viewport.height - tip.height - MARGIN);

  return {
    top: Math.round(Math.min(maxTop, Math.max(MARGIN, top))),
    left: Math.round(Math.min(maxLeft, Math.max(MARGIN, left))),
    side,
  };
}

function parseSide(raw: string | null): TooltipSide {
  return raw === 'top' || raw === 'left' || raw === 'right' ? raw : 'bottom';
}

export function encodeTooltipKeys(keys?: readonly string[] | undefined): string | undefined {
  if (!keys || keys.length === 0) return undefined;
  return JSON.stringify(keys);
}

export function parseTooltipKeys(raw: string | null | undefined): string[] {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((part): part is string => typeof part === 'string')
          .map((part) => part.trim())
          .filter(Boolean);
      }
    } catch {
      // Fall back to comma-delimited parsing for non-JSON attribute values.
    }
  }
  return trimmed
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

function resolveEntry(target: EventTarget | null): TooltipEntry | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest<HTMLElement>('[data-tooltip], [title]');
  if (!el) return null;
  const text = (el.getAttribute('data-tooltip') ?? el.getAttribute('title') ?? '').trim();
  if (!text) return null;
  const keys = parseTooltipKeys(el.getAttribute('data-tooltip-keys'));
  return { el, text, keys, side: parseSide(el.getAttribute('data-tooltip-side')) };
}

export function TooltipLayer() {
  const [active, setActive] = useState<TooltipEntry | null>(null);
  const [placement, setPlacement] = useState<TooltipPlacement>({
    top: -9999,
    left: -9999,
    side: 'bottom',
  });
  const { mounted, phase } = usePresence(Boolean(active), 120);

  const tipRef = useRef<HTMLDivElement | null>(null);
  const lastEntryRef = useRef<TooltipEntry | null>(null);
  const activeElRef = useRef<HTMLElement | null>(null);
  const showTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastHiddenAtRef = useRef(0);

  if (active) lastEntryRef.current = active;
  activeElRef.current = active?.el ?? null;

  const clearTimers = useCallback(() => {
    if (showTimerRef.current !== null) {
      clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
    if (hideTimerRef.current !== null) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const hideNow = useCallback(() => {
    clearTimers();
    setActive((prev) => {
      if (prev) lastHiddenAtRef.current = Date.now();
      return null;
    });
  }, [clearTimers]);

  const scheduleHide = useCallback(() => {
    clearTimers();
    if (!activeElRef.current) return;
    hideTimerRef.current = setTimeout(() => {
      hideTimerRef.current = null;
      setActive((prev) => {
        if (prev) lastHiddenAtRef.current = Date.now();
        return null;
      });
    }, 60);
  }, [clearTimers]);

  const scheduleShow = useCallback(
    (entry: TooltipEntry, baseDelay: number) => {
      clearTimers();
      if (activeElRef.current === entry.el) {
        setActive((prev) =>
          prev && prev.text === entry.text && prev.side === entry.side ? prev : entry,
        );
        return;
      }
      const warm = Boolean(activeElRef.current) || Date.now() - lastHiddenAtRef.current < 320;
      if (warm) {
        setActive(entry);
        return;
      }
      showTimerRef.current = setTimeout(() => {
        showTimerRef.current = null;
        if (entry.el.isConnected) setActive(entry);
      }, baseDelay);
    },
    [clearTimers],
  );

  useEffect(() => {
    const onPointerOver = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const entry = resolveEntry(e.target);
      if (!entry) {
        scheduleHide();
        return;
      }
      scheduleShow(entry, 260);
    };

    const onFocusIn = (e: FocusEvent) => {
      const target = e.target;
      if (!(target instanceof Element) || !target.matches(':focus-visible')) return;
      const entry = resolveEntry(target);
      if (entry) scheduleShow(entry, 180);
    };

    const onFocusOut = () => scheduleHide();

    document.addEventListener('pointerover', onPointerOver);
    document.addEventListener('pointerleave', hideNow);
    document.addEventListener('pointerdown', hideNow);
    document.addEventListener('keydown', hideNow);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    document.addEventListener('scroll', hideNow, true);
    document.addEventListener('wheel', hideNow, true);
    window.addEventListener('blur', hideNow);

    return () => {
      clearTimers();
      document.removeEventListener('pointerover', onPointerOver);
      document.removeEventListener('pointerleave', hideNow);
      document.removeEventListener('pointerdown', hideNow);
      document.removeEventListener('keydown', hideNow);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('scroll', hideNow, true);
      document.removeEventListener('wheel', hideNow, true);
      window.removeEventListener('blur', hideNow);
    };
  }, [clearTimers, hideNow, scheduleHide, scheduleShow]);

  useLayoutEffect(() => {
    if (!active || !active.el.isConnected || !tipRef.current) return;
    const anchor = active.el.getBoundingClientRect();
    const tip = tipRef.current.getBoundingClientRect();
    setPlacement(
      computeTooltipPosition(
        anchor,
        { width: tip.width, height: tip.height },
        { width: window.innerWidth, height: window.innerHeight },
        active.side,
      ),
    );
  }, [active]);

  const snapshot = active ?? lastEntryRef.current;
  if (!mounted || !snapshot) return null;

  const lines = snapshot.text.split('\n').filter((line) => line.length > 0);
  const isMultiLine = lines.length > 1;

  return (
    <div
      ref={tipRef}
      role="tooltip"
      data-phase={phase}
      data-side={placement.side}
      style={{ top: placement.top, left: placement.left }}
      className={[
        'skin-tooltip pointer-events-none fixed z-[var(--z-tooltip)] flex w-max flex-col px-2.5 py-1.5 text-[11px] leading-snug text-primary',
        isMultiLine
          ? 'max-w-[340px] items-start gap-0.5 text-left'
          : 'max-w-[260px] items-center gap-1 text-center font-medium',
      ].join(' ')}
    >
      {isMultiLine ? (
        lines.map((line, idx) => (
          <span
            key={`${idx}-${line}`}
            className={
              idx === 0
                ? 'max-w-full break-words font-mono font-semibold text-primary'
                : 'max-w-full break-words text-[10.5px] text-secondary'
            }
          >
            {line}
          </span>
        ))
      ) : (
        <span className="max-w-full break-words">{snapshot.text}</span>
      )}
      {snapshot.keys.length > 0 ? <Keycap keys={snapshot.keys} className="shrink-0" /> : null}
    </div>
  );
}
