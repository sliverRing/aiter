import type { HTMLAttributes, ReactNode } from 'react';

export type BadgeTone = 'neutral' | 'accent' | 'added' | 'modified' | 'deleted';

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone | undefined;
  mono?: boolean | undefined;
  children: ReactNode;
}

const TONE_CLASS: Record<BadgeTone, string> = {
  neutral: 'border-subtle bg-surface/75 text-secondary',
  accent: 'border-accent/35 bg-active/80 text-accent-alt',
  added: 'border-status-added/35 bg-status-added/15 text-status-added',
  modified: 'border-status-modified/35 bg-status-modified/15 text-status-modified',
  deleted: 'border-status-deleted/35 bg-status-deleted/15 text-status-deleted',
};

export function Badge({
  tone = 'neutral',
  mono = false,
  children,
  className,
  ...rest
}: BadgeProps) {
  return (
    <span
      data-badge="true"
      data-tone={tone}
      {...rest}
      className={[
        'inline-flex shrink-0 items-center justify-center rounded-skin-sm border px-1.5 py-0.5 text-[10px] leading-none font-semibold select-none',
        mono ? 'font-mono tabular-nums-strict' : 'font-ui',
        TONE_CLASS[tone],
        className ?? '',
      ].join(' ')}
    >
      {children}
    </span>
  );
}
