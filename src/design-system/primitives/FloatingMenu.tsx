import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { pushEscapeLayer } from './escapeStack';

export interface PopoverCoords {
  left: number;
  top: number;
}

export function clampPopoverCoords(
  x: number,
  y: number,
  menuWidth: number,
  menuHeight: number,
  margin = 8,
): PopoverCoords {
  if (typeof window === 'undefined') return { left: x, top: y };
  const maxLeft = Math.max(margin, window.innerWidth - menuWidth - margin);
  const maxTop = Math.max(margin, window.innerHeight - menuHeight - margin);
  return {
    left: Math.min(Math.max(margin, x), maxLeft),
    top: Math.min(Math.max(margin, y), maxTop),
  };
}

export function useDismissiblePopover(
  open: boolean,
  onClose: () => void,
  menuRef: RefObject<HTMLElement | null>,
  anchorRef?: RefObject<HTMLElement | null>,
): void {
  const popoverId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open || typeof window === 'undefined') return;

    const removeEscape = pushEscapeLayer(popoverId, () => onCloseRef.current(), 'popover');

    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if (anchorRef?.current?.contains(target)) return;
      onCloseRef.current();
    };

    const handleResize = () => {
      onCloseRef.current();
    };

    const handleScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node) {
        if (menuRef.current?.contains(target)) return;
        if (anchorRef?.current) {
          if (!target.contains(anchorRef.current)) return;
        } else if (target !== document && target !== document.documentElement) {
          return;
        }
      }
      onCloseRef.current();
    };

    window.addEventListener('mousedown', handleMouseDown, true);
    window.addEventListener('resize', handleResize);
    window.addEventListener('scroll', handleScroll, true);
    return () => {
      removeEscape();
      window.removeEventListener('mousedown', handleMouseDown, true);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [open, popoverId, menuRef, anchorRef]);
}

export interface FloatingMenuProps {
  open: boolean;
  onClose: () => void;
  anchorRef?: RefObject<HTMLElement | null> | undefined;
  position?: PopoverCoords | null | undefined;
  align?: 'start' | 'end' | undefined;
  offsetY?: number | undefined;
  matchAnchorWidth?: boolean | undefined;
  minWidth?: number | undefined;
  role?: 'menu' | 'listbox' | undefined;
  ariaLabel?: string | undefined;
  className?: string | undefined;
  children: ReactNode;
}

export function FloatingMenu({
  open,
  onClose,
  anchorRef,
  position,
  align = 'start',
  offsetY = 4,
  matchAnchorWidth = false,
  minWidth,
  role = 'menu',
  ariaLabel,
  className,
  children,
}: FloatingMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<PopoverCoords | null>(position ?? null);
  const [anchorWidth, setAnchorWidth] = useState<number | undefined>(undefined);

  useDismissiblePopover(open, onClose, menuRef, anchorRef);

  useLayoutEffect(() => {
    if (!open) return;
    const el = menuRef.current;
    if (!el) return;
    const anchor = anchorRef?.current;
    const reposition = () => {
      const width = el.offsetWidth;
      const height = el.offsetHeight;
      let next: PopoverCoords;
      if (position) {
        next = clampPopoverCoords(position.left, position.top, width, height);
      } else if (anchor) {
        const rect = anchor.getBoundingClientRect();
        if (matchAnchorWidth) setAnchorWidth(rect.width);
        const x = align === 'end' ? rect.right - Math.max(width, rect.width) : rect.left;
        const below = rect.bottom + offsetY;
        const above = rect.top - height - offsetY;
        const top = below + height > window.innerHeight - 8 && above >= 8 ? above : below;
        next = clampPopoverCoords(
          x,
          top,
          Math.max(width, matchAnchorWidth ? rect.width : 0),
          height,
        );
      } else {
        return;
      }
      setCoords((prev) => (prev?.left === next.left && prev.top === next.top ? prev : next));
    };
    reposition();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(reposition);
    observer.observe(el);
    if (anchor) observer.observe(anchor);
    return () => observer.disconnect();
  }, [open, position, anchorRef, align, offsetY, matchAnchorWidth]);

  if (!open) return null;

  const content = (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: dynamic role defaults to menu/listbox which supports aria-label
    <div
      ref={menuRef}
      role={role}
      aria-label={ariaLabel}
      onMouseDown={(e) => e.stopPropagation()}
      style={{
        top: coords?.top ?? 0,
        left: coords?.left ?? 0,
        minWidth: matchAnchorWidth && anchorWidth ? anchorWidth : minWidth,
        visibility: coords ? 'visible' : 'hidden',
      }}
      className={[
        'glass-surface context-menu-pop fixed z-[var(--z-popover)] rounded-skin-md p-1 text-[11px] text-primary select-none',
        className ?? '',
      ].join(' ')}
    >
      {children}
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(content, document.body);
  }
  return content;
}
