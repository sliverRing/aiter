import type { ButtonHTMLAttributes, ReactNode } from 'react';

import type { TooltipSide } from './TooltipLayer';

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  active?: boolean | undefined;
  shortcut?: string[] | undefined;
  tooltipSide?: TooltipSide | undefined;
  children: ReactNode;
}

export function IconButton({
  label,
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
      data-tooltip-keys={shortcut && shortcut.length > 0 ? shortcut.join(',') : undefined}
      data-tooltip-side={tooltipSide}
      {...rest}
      className={[
        'glass-pill inline-flex h-[24px] items-center gap-1 rounded-skin-sm px-2 text-[11px] font-medium transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-45 select-none',
        active ? 'border-strong bg-active text-primary' : 'text-secondary hover:text-primary',
        className ?? '',
      ].join(' ')}
    >
      {children}
    </button>
  );
}
