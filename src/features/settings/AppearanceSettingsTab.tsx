import { useI18n } from '@/core/i18n';
import { Switch } from '@/design-system/primitives';
import { SKIN_FAMILIES, supportsNativeGlass, useSkinStore } from '@/skins';
import { BackgroundSettingsSection } from './BackgroundSettingsSection';
import { SkinPreviewCard } from './SkinPreviewCard';

export function AppearanceSettingsTab() {
  const { t } = useI18n();
  const activeSkin = useSkinStore((s) => s.activeSkin);
  const glassEnabled = useSkinStore((s) => s.glassEnabled);
  const fxEnabled = useSkinStore((s) => s.fxEnabled);
  const setSkinById = useSkinStore((s) => s.setSkinById);
  const toggleGlass = useSkinStore((s) => s.toggleGlass);
  const toggleFx = useSkinStore((s) => s.toggleFx);

  return (
    <div className="space-y-5 text-[12px]">
      <div className="px-0.5">
        <h3 className="text-[11px] font-semibold text-muted">
          {t('settings.appearance.skinLabel')}
        </h3>
      </div>

      <div data-skin-grid="true" className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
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
        {supportsNativeGlass() ? (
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
                glassEnabled
                  ? t('settings.appearance.toggleOn')
                  : t('settings.appearance.toggleOff')
              }
            />
          </div>
        ) : null}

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
