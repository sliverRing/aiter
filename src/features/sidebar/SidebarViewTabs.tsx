import type { TranslateFn } from '@/core/i18n';
import type { SkinIconProps } from '@/design-system/icons';
import { AdaptiveTabBar, type AdaptiveTabItem } from '@/design-system/primitives';
import type { SidebarViewMode } from './store';

export interface SidebarViewTabsProps {
  activeView: SidebarViewMode;
  isGitRepo: boolean;
  showDatabase?: boolean | undefined;
  changeCount: number;
  packId: SkinIconProps['packId'];
  t: TranslateFn;
  onChangeView: (view: SidebarViewMode) => void;
}

export function SidebarViewTabs({
  activeView,
  isGitRepo,
  showDatabase = true,
  changeCount,
  packId,
  t,
  onChangeView,
}: SidebarViewTabsProps) {
  const tabs: AdaptiveTabItem<SidebarViewMode>[] = [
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
    ...(showDatabase
      ? [
          {
            id: 'database' as const,
            icon: 'database' as const,
            label: t('sidebar.databaseTab'),
            tooltip: t('sidebar.databaseTab'),
            badge: null,
          },
        ]
      : []),
  ];

  return (
    <div className="shrink-0 px-2 pb-1.5">
      <AdaptiveTabBar value={activeView} tabs={tabs} packId={packId} onChange={onChangeView} />
    </div>
  );
}
