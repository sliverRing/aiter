import type { ReactNode } from 'react';

export interface GlassPillProps {
  children: ReactNode;
  className?: string | undefined;
  title?: string | undefined;
  ariaLabel?: string | undefined;
}

export function GlassPill({ children, className, title, ariaLabel }: GlassPillProps) {
  return (
    <div
      data-tooltip={title}
      aria-label={ariaLabel}
      className={[
        'glass-pill inline-flex items-center gap-1.5 rounded-skin-sm px-2 py-0.5 text-[11px] font-medium text-secondary tabular-nums-strict select-none',
        className ?? '',
      ].join(' ')}
    >
      {children}
    </div>
  );
}
