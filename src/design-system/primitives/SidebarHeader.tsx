import type { ReactNode } from 'react';

import { type SemanticIconId, SkinIcon, type SkinIconProps } from '@/design-system/icons';

export interface SidebarHeaderProps {
  icon: SemanticIconId;
  packId: SkinIconProps['packId'];
  title: string;
  tooltip?: string | undefined;
  count?: number | undefined;
  badge?: ReactNode | undefined;
  actions?: ReactNode | undefined;
}

export function SidebarHeader({
  icon,
  packId,
  title,
  tooltip,
  count,
  badge,
  actions,
}: SidebarHeaderProps) {
  return (
    <div className="flex h-pane-header shrink-0 items-center justify-between gap-2 px-2.5">
      <div
        data-tooltip={tooltip}
        className="flex min-w-0 items-center gap-1.5 text-[12px] leading-none font-semibold text-primary"
      >
        <SkinIcon name={icon} size={14} packId={packId} className="shrink-0 text-accent-alt" />
        <span className="truncate leading-[1.2]">{title}</span>
        {typeof count === 'number' && count > 0 ? (
          <span className="shrink-0 rounded-full bg-hover px-1.5 py-0.5 font-mono text-[10px] leading-none font-medium text-muted tabular-nums-strict">
            {count}
          </span>
        ) : null}
        {badge}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-0.5">{actions}</div> : null}
    </div>
  );
}

export interface SidebarHeaderActionProps {
  icon: SemanticIconId;
  packId: SkinIconProps['packId'];
  label: string;
  tooltip?: string | undefined;
  active?: boolean | undefined;
  onClick: () => void;
}

export function SidebarHeaderAction({
  icon,
  packId,
  label,
  tooltip,
  active = false,
  onClick,
}: SidebarHeaderActionProps) {
  return (
    <button
      type="button"
      aria-label={label}
      data-tooltip={tooltip ?? label}
      onClick={onClick}
      className={[
        'inline-flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-[4px] transition-colors',
        active
          ? 'bg-active text-accent-alt hover:bg-hover'
          : 'text-muted hover:bg-hover hover:text-primary',
      ].join(' ')}
    >
      <SkinIcon name={icon} size={14} packId={packId} />
    </button>
  );
}
