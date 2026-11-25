import type { TranslateFn } from '@/core/i18n';
import { type SemanticIconId, SkinIcon, type SkinIconProps } from '@/design-system/icons';
import type { SidebarViewMode } from './store';

export interface SidebarViewTabsProps {
  activeView: SidebarViewMode;
  isGitRepo: boolean;
  changeCount: number;
  packId: SkinIconProps['packId'];
  t: TranslateFn;
  onChangeView: (view: SidebarViewMode) => void;
}

interface SidebarTabItem {
  id: SidebarViewMode;
  icon: SemanticIconId;
  label: string;
  tooltip: string;
  badge: number | null;
}

export function SidebarViewTabs({
  activeView,
  isGitRepo,
  changeCount,
  packId,
  t,
  onChangeView,
}: SidebarViewTabsProps) {
  const tabs: SidebarTabItem[] = [
    {
      id: 'tree',
      icon: 'tree-view',
      label: t('sidebar.explorerTitle'),
      tooltip: t('sidebar.explorerTitle'),
      badge: null,
    },
    ...(isGitRepo
      ? [
          {
            id: 'changes' as const,
            icon: 'git-changes' as const,
            label: t('sidebar.changesTab'),
            tooltip:
              changeCount > 0
                ? `${t('sidebar.changesTab')} (${changeCount})`
                : t('sidebar.changesTab'),
            badge: changeCount > 0 ? changeCount : null,
          },
        ]
      : []),
    {
      id: 'search',
      icon: 'search',
      label: t('sidebar.searchTab'),
      tooltip: t('sidebar.searchTab'),
      badge: null,
    },
    {
      id: 'database',
      icon: 'database',
      label: t('sidebar.databaseTab'),
      tooltip: t('sidebar.databaseTab'),
      badge: null,
    },
  ];

  return (
    <div className="shrink-0 px-2 pb-1.5">
      <div
        role="tablist"
        className="skin-segmented-track flex items-center gap-0.5 rounded-skin-sm bg-terminal/55 p-0.5"
      >
        {tabs.map((tab) => {
          const isActive = activeView === tab.id;
          const showBadge = tab.badge !== null;
          const widthClass = isActive
            ? 'min-w-0 flex-1 px-2 text-primary'
            : showBadge
              ? 'shrink-0 px-1.5 text-muted hover:text-primary'
              : 'w-[28px] shrink-0 px-0 text-muted hover:text-primary';

          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-label={tab.label}
              data-active={isActive ? 'true' : 'false'}
              data-tooltip={tab.tooltip}
              onClick={() => onChangeView(tab.id)}
              className={[
                'skin-segmented-btn relative flex h-[22px] cursor-pointer items-center justify-center rounded-[4px] text-[11px] font-medium transition-colors',
                widthClass,
              ].join(' ')}
            >
              {isActive ? (
                <span
                  aria-hidden="true"
                  className="skin-segmented-thumb skin-segmented-thumb-inline"
                />
              ) : null}
              <span className="relative z-10 flex min-w-0 items-center justify-center gap-1">
                <SkinIcon name={tab.icon} size={14} packId={packId} className="shrink-0" />
                {isActive ? <span className="truncate whitespace-nowrap">{tab.label}</span> : null}
                {showBadge ? (
                  <span className="shrink-0 rounded-full bg-surface/90 px-1 font-mono text-[10px] text-accent-alt tabular-nums-strict">
                    {tab.badge}
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
