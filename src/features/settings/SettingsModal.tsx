import { AITER_APP_VERSION } from '@/core/appMeta';
import { useI18n } from '@/core/i18n';
import { type SemanticIconId, SkinIcon } from '@/design-system/icons';
import { IconButton, Keycap, ModalShell, usePresence } from '@/design-system/primitives';
import { type SettingsTabId, useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { AdvancedSettingsTab } from './AdvancedSettingsTab';
import { AppearanceSettingsTab } from './AppearanceSettingsTab';
import { CliSettingsTab } from './CliSettingsTab';
import { GeneralSettingsTab } from './GeneralSettingsTab';

export function SettingsModal() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const open = useWorkspaceStore((s) => s.settingsOpen);
  const activeTab = useWorkspaceStore((s) => s.settingsTab);
  const closeSettings = useWorkspaceStore((s) => s.closeSettings);
  const setSettingsTab = useWorkspaceStore((s) => s.setSettingsTab);

  const { mounted, phase } = usePresence(open, 160);

  if (!mounted) return null;

  const navItems: Array<{
    id: SettingsTabId;
    label: string;
    subtitle: string;
    icon: SemanticIconId;
  }> = [
    {
      id: 'general',
      label: t('settings.tabGeneral'),
      subtitle: t('settings.general.subtitle'),
      icon: 'settings',
    },
    {
      id: 'appearance',
      label: t('settings.tabAppearance'),
      subtitle: t('settings.appearance.subtitle'),
      icon: 'skin-switcher',
    },
    {
      id: 'cli',
      label: t('settings.tabCli'),
      subtitle: t('settings.cli.subtitle'),
      icon: 'cli-shell',
    },
    {
      id: 'advanced',
      label: t('settings.tabAdvanced'),
      subtitle: t('settings.advanced.subtitle'),
      icon: 'settings-advanced',
    },
  ];

  const currentNav = navItems.find((item) => item.id === activeTab) ?? navItems[0];

  return (
    <ModalShell
      open
      onClose={closeSettings}
      hideHeader
      phase={phase}
      maxWidthClassName="max-w-[900px]"
      sheetClassName="h-[620px] max-h-[86vh] !flex-row"
      ariaLabel={t('settings.title')}
    >
      <aside className="flex w-[196px] shrink-0 flex-col gap-1 border-r border-subtle/50 bg-sidebar/75 p-3.5 select-none">
        <div className="mb-2 flex items-center gap-2 px-2 py-1 font-display text-[13px] font-semibold text-primary">
          <SkinIcon name="settings" size={16} packId={packId} className="text-accent-alt" />
          <span>{t('settings.title')}</span>
        </div>
        {navItems.map((item) => {
          const selected = item.id === activeTab;
          return (
            <button
              key={item.id}
              type="button"
              data-active={selected ? 'true' : 'false'}
              onClick={() => setSettingsTab(item.id)}
              className={[
                'skin-list-item flex h-[34px] w-full items-center gap-2.5 rounded-skin-sm px-2.5 text-left text-[12px]',
                selected ? 'font-medium text-primary' : 'text-secondary',
              ].join(' ')}
            >
              <SkinIcon
                name={item.icon}
                size={14}
                packId={packId}
                className={selected ? 'text-accent-alt' : 'text-muted'}
              />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}

        {AITER_APP_VERSION.startsWith('0.') ? (
          <div className="mt-auto rounded-skin-sm border border-subtle/60 bg-surface/45 px-2.5 py-2">
            <div className="flex items-center justify-between gap-1.5">
              <span className="font-mono text-[11px] font-semibold text-primary">
                v{AITER_APP_VERSION}
              </span>
              <span className="rounded-[4px] bg-status-modified/15 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-status-modified">
                {t('settings.previewBadge')}
              </span>
            </div>
            <p className="mt-1 text-[10.5px] leading-[1.45] text-muted select-text">
              {t('settings.previewBreakingNote')}
            </p>
          </div>
        ) : null}
      </aside>

      <section className="flex min-w-0 flex-1 flex-col bg-drawer/88">
        <div className="flex items-center justify-between gap-3 border-b border-subtle px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="truncate font-display text-[14px] font-semibold text-primary">
              {currentNav?.label}
            </h2>
            {currentNav?.subtitle ? (
              <p className="mt-0.5 truncate text-[11px] text-muted">{currentNav.subtitle}</p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Keycap keys={['Esc']} />
            <IconButton
              variant="ghost"
              label={t('common.close')}
              onClick={closeSettings}
              className="h-[24px] w-[24px] px-0"
            >
              <SkinIcon name="close" size={14} packId={packId} />
            </IconButton>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          <div key={activeTab} className="panel-content-enter">
            {activeTab === 'general' ? <GeneralSettingsTab /> : null}
            {activeTab === 'appearance' ? <AppearanceSettingsTab /> : null}
            {activeTab === 'advanced' ? <AdvancedSettingsTab /> : null}
            {activeTab === 'cli' ? <CliSettingsTab /> : null}
          </div>
        </div>
      </section>
    </ModalShell>
  );
}
