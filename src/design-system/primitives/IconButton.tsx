import type { ButtonHTMLAttributes, ReactNode } from 'react';

import { encodeTooltipKeys, type TooltipSide } from './TooltipLayer';

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  variant?: 'pill' | 'ghost' | undefined;
  active?: boolean | undefined;
  shortcut?: string[] | undefined;
  tooltipSide?: TooltipSide | undefined;
  children: ReactNode;
}

export function IconButton({
  label,
  variant = 'pill',
  active = false,
  shortcut,
  tooltipSide,
  children,
  className,
  type = 'button',
  ...rest
}: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      data-active={active ? 'true' : 'false'}
      data-tooltip={label}
      data-tooltip-keys={encodeTooltipKeys(shortcut)}
      data-tooltip-side={tooltipSide}
      {...rest}
      className={[
        variant === 'pill'
          ? 'glass-pill inline-flex h-[24px] items-center gap-1 rounded-skin-sm px-2 text-[11px] font-medium transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-45 select-none'
          : 'skin-ghost-btn inline-flex h-[24px] items-center justify-center gap-1 rounded-skin-sm px-1.5 text-[11px] font-medium transition-colors cursor-pointer hover:bg-hover disabled:cursor-not-allowed disabled:opacity-45 select-none',
        active
          ? variant === 'pill'
            ? 'border-strong bg-active text-primary'
            : 'bg-active text-primary'
          : 'text-secondary hover:text-primary',
        className ?? '',
      ].join(' ')}
    >
      {children}
    </button>
  );
}
