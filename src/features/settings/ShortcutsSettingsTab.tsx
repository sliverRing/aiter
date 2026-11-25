import { useI18n } from '@/core/i18n';
import {
  ACTION_SHORTCUTS,
  type ShortcutBinding,
  getShortcutKeycaps,
} from '@/core/shortcuts/registry';
import { Keycap } from '@/design-system/primitives';

export function ShortcutsSettingsTab() {
  const { t, tPlain } = useI18n();
  const entries = Object.values(ACTION_SHORTCUTS);

  const groups: Array<{
    titleKey:
      | 'settings.shortcuts.groupWorkspace'
      | 'settings.shortcuts.groupTerminal'
      | 'settings.shortcuts.groupPeek'
      | 'settings.shortcuts.groupAppearance';
    items: ShortcutBinding[];
  }> = [
    {
      titleKey: 'settings.shortcuts.groupWorkspace',
      items: entries.filter((item) => item.id.startsWith('workspace.')),
    },
    {
      titleKey: 'settings.shortcuts.groupTerminal',
      items: entries.filter((item) => item.id.startsWith('terminal.')),
    },
    {
      titleKey: 'settings.shortcuts.groupPeek',
      items: entries.filter((item) => item.id.startsWith('peek.')),
    },
    {
      titleKey: 'settings.shortcuts.groupAppearance',
      items: entries.filter((item) => item.id.startsWith('shell.')),
    },
  ];

  return (
    <div className="space-y-5 text-[12px]">
      {groups.map((group) =>
        group.items.length === 0 ? null : (
          <section key={group.titleKey} className="space-y-1.5">
            <h3 className="px-0.5 text-[11px] font-semibold text-muted">{t(group.titleKey)}</h3>
            <div className="skin-card-section divide-y divide-subtle/45 overflow-hidden">
              {group.items.map((item) => (
                <div
                  key={item.id}
                  className="skin-list-item flex items-center justify-between gap-3 px-4 py-2.5"
                >
                  <span className="truncate text-primary">{tPlain(item.descriptionKey)}</span>
                  <Keycap keys={getShortcutKeycaps(item.id)} />
                </div>
              ))}
            </div>
          </section>
        ),
      )}
    </div>
  );
}
