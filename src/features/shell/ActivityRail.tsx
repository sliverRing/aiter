import { useI18n } from '@/core/i18n';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { type SemanticIconId, SkinIcon } from '@/design-system/icons';
import { encodeTooltipKeys } from '@/design-system/primitives';
import { type ProjectRailDomain, useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';

export const ACTIVITY_RAIL_WIDTH_PX = 40;

export interface ActivityRailProps {
  hasActiveRemote?: boolean | undefined;
  hasActiveDatabase?: boolean | undefined;
}

interface RailItemSpec {
  id: ProjectRailDomain;
  icon: SemanticIconId;
  label: string;
  shortcut?: readonly string[] | undefined;
  dot?: boolean | undefined;
}

export function ActivityRail({
  hasActiveRemote = false,
  hasActiveDatabase = false,
}: ActivityRailProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const activeDomain = useWorkspaceStore((s) => s.activeRailDomain);
  const sidebarCollapsed = useWorkspaceStore((s) => s.sidebarCollapsed);
  const selectRailDomain = useWorkspaceStore((s) => s.selectRailDomain);
  const settingsOpen = useWorkspaceStore((s) => s.settingsOpen);
  const openSettings = useWorkspaceStore((s) => s.openSettings);

  const items: readonly RailItemSpec[] = [
    {
      id: 'project',
      icon: 'project-folder',
      label: t('rail.project'),
    },
    {
      id: 'remote',
      icon: 'remote-server',
      label: t('rail.remote'),
      shortcut: getShortcutKeycaps('workspace.sshManager'),
      dot: hasActiveRemote,
    },
    {
      id: 'database',
      icon: 'database',
      label: t('rail.database'),
      shortcut: getShortcutKeycaps('workspace.databasePanel'),
      dot: hasActiveDatabase,
    },
  ];

  const settingsShortcut = getShortcutKeycaps('workspace.settings');

  return (
    <nav
      aria-label={t('rail.ariaLabel')}
      data-activity-rail="true"
      className="flex h-full w-[38px] shrink-0 flex-col items-center justify-between pr-1.5 pb-1 pt-0.5 select-none"
    >
      <div className="flex flex-col items-center gap-1">
        {items.map((item) => {
          const isSelected = !sidebarCollapsed && activeDomain === item.id;
          return (
            <button
              key={item.id}
              type="button"
              data-rail-domain={item.id}
              aria-label={item.label}
              aria-pressed={isSelected}
              data-tooltip={item.label}
              data-tooltip-keys={
                item.shortcut && item.shortcut.length > 0
                  ? encodeTooltipKeys(item.shortcut)
                  : undefined
              }
              onClick={() => selectRailDomain(item.id)}
              className={[
                'relative inline-flex h-[32px] w-[32px] cursor-pointer items-center justify-center rounded-skin-md transition-colors duration-150 focus-visible:outline-none',
                isSelected
                  ? 'bg-active text-primary'
                  : 'text-muted hover:bg-hover/65 hover:text-primary',
              ].join(' ')}
            >
              <SkinIcon name={item.icon} size={18} packId={packId} />
              {item.dot ? (
                <span
                  aria-hidden="true"
                  className="top-[5px] right-[5px] absolute h-1.5 w-1.5 rounded-full bg-status-added"
                />
              ) : null}
            </button>
          );
        })}
      </div>

      <button
        type="button"
        data-rail-action="settings"
        aria-label={t('titlebar.settingsAria')}
        aria-pressed={settingsOpen}
        data-tooltip={t('titlebar.settingsAria')}
        data-tooltip-keys={
          settingsShortcut.length > 0 ? encodeTooltipKeys(settingsShortcut) : undefined
        }
        onClick={() => openSettings()}
        className={[
          'inline-flex h-[32px] w-[32px] cursor-pointer items-center justify-center rounded-skin-md transition-colors duration-150 focus-visible:outline-none',
          settingsOpen
            ? 'bg-active text-primary'
            : 'text-muted hover:bg-hover/65 hover:text-primary',
        ].join(' ')}
      >
        <SkinIcon name="settings" size={18} packId={packId} />
      </button>
    </nav>
  );
}
