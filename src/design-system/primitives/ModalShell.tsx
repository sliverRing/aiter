import { type ReactNode, useEffect, useId, useRef } from 'react';

import { useI18n } from '@/core/i18n';
import { SkinIcon } from '@/design-system/icons';
import { useSkinStore } from '@/skins';
import { IconButton } from './IconButton';
import { Keycap } from './Keycap';

import type { PresencePhase } from './usePresence';

interface ModalStackEntry {
  id: string;
  onClose: () => void;
}

const modalStack: ModalStackEntry[] = [];
let listenerAttached = false;

function handleStackKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
  const top = modalStack[modalStack.length - 1];
  if (!top) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  top.onClose();
}

function syncGlobalListener(): void {
  if (typeof window === 'undefined') return;
  if (modalStack.length > 0 && !listenerAttached) {
    window.addEventListener('keydown', handleStackKeyDown, true);
    listenerAttached = true;
  } else if (modalStack.length === 0 && listenerAttached) {
    window.removeEventListener('keydown', handleStackKeyDown, true);
    listenerAttached = false;
  }
}

export function hasOpenModalInStack(): boolean {
  return modalStack.length > 0;
}

export interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  variant?: 'dialog' | 'palette' | undefined;
  nested?: boolean | undefined;
  title?: ReactNode | undefined;
  subtitle?: ReactNode | undefined;
  headerIcon?: ReactNode | undefined;
  headerExtra?: ReactNode | undefined;
  footer?: ReactNode | undefined;
  hideHeader?: boolean | undefined;
  showCloseButton?: boolean | undefined;
  closeOnBackdrop?: boolean | undefined;
  maxWidthClassName?: string | undefined;
  sheetClassName?: string | undefined;
  backdropClassName?: string | undefined;
  phase?: PresencePhase | undefined;
  ariaLabel?: string | undefined;
  children: ReactNode;
}

export function ModalShell({
  open,
  onClose,
  variant = 'dialog',
  nested = false,
  title,
  subtitle,
  headerIcon,
  headerExtra,
  footer,
  hideHeader = false,
  showCloseButton = true,
  closeOnBackdrop = true,
  maxWidthClassName = 'max-w-[540px]',
  sheetClassName,
  backdropClassName,
  phase = 'entered',
  ariaLabel,
  children,
}: ModalShellProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const modalId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const entry: ModalStackEntry = {
      id: modalId,
      onClose: () => onCloseRef.current(),
    };
    const existingIdx = modalStack.findIndex((item) => item.id === modalId);
    if (existingIdx >= 0) modalStack.splice(existingIdx, 1);
    modalStack.push(entry);
    syncGlobalListener();

    return () => {
      const idx = modalStack.findIndex((item) => item.id === modalId);
      if (idx >= 0) modalStack.splice(idx, 1);
      syncGlobalListener();
    };
  }, [open, modalId]);

  if (!open) return null;

  const isPalette = variant === 'palette';

  return (
    // biome-ignore lint/a11y/useSemanticElements: portal modal overlay manages custom z-index stack and Escape layering
    <div
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      data-phase={phase}
      onMouseDown={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget) {
          onClose();
        }
      }}
      className={[
        'overlay-backdrop fixed inset-0 flex justify-center bg-app/55 px-4 backdrop-blur-xs',
        isPalette ? 'items-start pt-[76px]' : 'items-center',
        nested ? 'z-[var(--z-modal-nested)]' : 'z-[var(--z-modal)]',
        backdropClassName ?? '',
      ].join(' ')}
    >
      <div
        data-phase={phase}
        className={[
          'overlay-sheet glass-surface skin-modal modal-enter flex w-full flex-col overflow-hidden rounded-skin-md text-[12px] text-primary',
          maxWidthClassName,
          sheetClassName ?? '',
        ].join(' ')}
      >
        {!hideHeader && (title || headerExtra || showCloseButton) ? (
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-subtle px-5 py-3.5">
            <div className="flex min-w-0 items-center gap-2.5">
              {headerIcon}
              <div className="min-w-0">
                {title ? (
                  <h2 className="truncate text-[14px] font-semibold text-primary">{title}</h2>
                ) : null}
                {subtitle ? (
                  <p className="mt-0.5 truncate text-[11px] text-muted">{subtitle}</p>
                ) : null}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {headerExtra}
              {showCloseButton ? (
                <div className="flex items-center gap-1.5">
                  <Keycap keys={['Esc']} />
                  <IconButton
                    variant="ghost"
                    label={t('common.close')}
                    onClick={onClose}
                    className="h-[24px] w-[24px] px-0"
                  >
                    <SkinIcon name="close" size={14} packId={packId} />
                  </IconButton>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {children}

        {footer ? (
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-subtle px-5 py-3">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}
