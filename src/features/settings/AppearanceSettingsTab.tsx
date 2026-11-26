import { useI18n } from '@/core/i18n';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { SkinIcon } from '@/design-system/icons';
import { Keycap, Switch } from '@/design-system/primitives';
import { useWorkspaceStore } from '@/features/workspace';
import { SKIN_FAMILIES, useSkinStore } from '@/skins';
import { BackgroundSettingsSection } from './BackgroundSettingsSection';
import { SkinPreviewCard } from './SkinPreviewCard';

export function AppearanceSettingsTab() {
  const { t } = useI18n();
  const activeSkin = useSkinStore((s) => s.activeSkin);
  const packId = activeSkin.icons.packId;
  const glassEnabled = useSkinStore((s) => s.glassEnabled);
  const fxEnabled = useSkinStore((s) => s.fxEnabled);
  const setSkinById = useSkinStore((s) => s.setSkinById);
  const toggleGlass = useSkinStore((s) => s.toggleGlass);
  const toggleFx = useSkinStore((s) => s.toggleFx);
  const closeSettings = useWorkspaceStore((s) => s.closeSettings);
  const setSkinSwitcherOpen = useWorkspaceStore((s) => s.setSkinSwitcherOpen);

  return (
    <div className="space-y-5 text-[12px]">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <h3 className="text-[11px] font-semibold text-muted">
          {t('settings.appearance.skinLabel')}
        </h3>
        <button
          type="button"
          onClick={() => {
            closeSettings();
            setSkinSwitcherOpen(true);
          }}
          className="glass-pill inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-1.5 rounded-skin-sm px-2.5 text-[11px] font-medium text-secondary hover:border-strong hover:text-primary"
        >
          <SkinIcon name="skin-switcher" size={14} packId={packId} className="text-accent-alt" />
          <span>{t('settings.appearance.openSwitcher')}</span>
          <Keycap keys={getShortcutKeycaps('shell.skinSwitcher')} />
        </button>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {SKIN_FAMILIES.map((family) => (
          <SkinPreviewCard
            key={family.id}
            family={family}
            activeSkinId={activeSkin.meta.id}
            glassEnabled={glassEnabled}
            fxEnabled={fxEnabled}
            onSelectSkin={(skinId) => void setSkinById(skinId)}
          />
        ))}
      </div>

      <div className="skin-card-section divide-y divide-subtle/45 overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <div>
            <div className="font-medium text-primary">{t('settings.appearance.glassLabel')}</div>
            <div className="mt-0.5 text-[11px] text-muted">
              {t('settings.appearance.glassDesc')}
            </div>
          </div>
          <Switch
            checked={glassEnabled}
            onCheckedChange={() => void toggleGlass()}
            label={t('settings.appearance.glassLabel')}
            title={
              glassEnabled ? t('settings.appearance.toggleOn') : t('settings.appearance.toggleOff')
            }
          />
        </div>

        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <div>
            <div className="font-medium text-primary">{t('settings.appearance.fxLabel')}</div>
            <div className="mt-0.5 text-[11px] text-muted">{t('settings.appearance.fxDesc')}</div>
          </div>
          <Switch
            checked={fxEnabled}
            onCheckedChange={() => void toggleFx()}
            label={t('settings.appearance.fxLabel')}
            title={
              fxEnabled ? t('settings.appearance.toggleOn') : t('settings.appearance.toggleOff')
            }
          />
        </div>
      </div>

      <BackgroundSettingsSection />
    </div>
  );
}
