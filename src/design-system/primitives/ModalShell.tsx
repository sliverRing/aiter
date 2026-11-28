import { type ReactNode, useEffect, useId, useRef } from 'react';

import { useI18n } from '@/core/i18n';
import { SkinIcon } from '@/design-system/icons';
import { IconButton } from './IconButton';
import { Keycap } from './Keycap';
import { hasOpenModalInStack, pushEscapeLayer } from './escapeStack';

import type { PresencePhase } from './usePresence';

export { hasOpenModalInStack };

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
  const modalId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open || phase === 'exiting') return;
    return pushEscapeLayer(modalId, () => onCloseRef.current(), 'modal');
  }, [open, phase, modalId]);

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
        if (phase !== 'exiting' && closeOnBackdrop && e.target === e.currentTarget) {
          onClose();
        }
      }}
      className={[
        'overlay-backdrop fixed inset-0 flex justify-center bg-app/55 px-4',
        isPalette ? 'items-start pt-[76px]' : 'items-center',
        nested ? 'z-[var(--z-modal-nested)]' : 'z-[var(--z-modal)]',
        phase === 'exiting' ? 'pointer-events-none' : '',
        backdropClassName ?? '',
      ].join(' ')}
    >
      <div
        data-phase={phase}
        className={[
          'overlay-sheet glass-surface skin-modal flex w-full flex-col overflow-hidden rounded-skin-md text-[12px] text-primary',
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
                    <SkinIcon name="close" size={14} />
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
