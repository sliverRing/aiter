import { useI18n } from '@/core/i18n';
import { ACTION_SHORTCUTS, getShortcutKeycaps } from '@/core/shortcuts/registry';
import { Keycap } from '@/design-system/primitives';

export function ShortcutsSettingsTab() {
  const { tPlain } = useI18n();
  const entries = Object.values(ACTION_SHORTCUTS);

  return (
    <div className="skin-card-section space-y-1 p-2 text-[12px]">
      {entries.map((item) => (
        <div
          key={item.id}
          className="skin-list-item flex items-center justify-between gap-3 rounded-skin-sm px-2.5 py-2"
        >
          <span className="truncate text-primary">{tPlain(item.descriptionKey)}</span>
          <Keycap keys={getShortcutKeycaps(item.id)} />
        </div>
      ))}
    </div>
  );
}
