import { useEffect } from 'react';

import { useI18n } from '@/core/i18n';
import { type SemanticIconId, SkinIcon } from '@/design-system/icons';
import { Keycap, usePresence } from '@/design-system/primitives';
import { type SettingsTabId, useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { AppearanceSettingsTab } from './AppearanceSettingsTab';
import { CliSettingsTab } from './CliSettingsTab';
import { GeneralSettingsTab } from './GeneralSettingsTab';
import { ShortcutsSettingsTab } from './ShortcutsSettingsTab';

export function SettingsModal() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const open = useWorkspaceStore((s) => s.settingsOpen);
  const activeTab = useWorkspaceStore((s) => s.settingsTab);
  const closeSettings = useWorkspaceStore((s) => s.closeSettings);
  const setSettingsTab = useWorkspaceStore((s) => s.setSettingsTab);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeSettings();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, closeSettings]);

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
      id: 'shortcuts',
      label: t('settings.tabShortcuts'),
      subtitle: t('settings.shortcuts.subtitle'),
      icon: 'command-palette',
    },
  ];

  const currentNav = navItems.find((item) => item.id === activeTab) ?? navItems[0];

  return (
    <div
      data-phase={phase}
      className="overlay-backdrop fixed inset-0 z-50 flex items-center justify-center bg-app/55 px-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeSettings();
      }}
    >
      <div
        data-phase={phase}
        className="overlay-sheet glass-surface skin-modal flex h-[560px] max-h-[84vh] w-[780px] max-w-[92vw] overflow-hidden rounded-skin-md"
      >
        <aside className="flex w-[200px] shrink-0 flex-col gap-1 bg-sidebar p-3 select-none">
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
                onClick={() => setSettingsTab(item.id)}
                className={[
                  'flex h-[32px] w-full items-center gap-2.5 rounded-skin-sm px-2.5 text-left text-[12px] transition-colors duration-150',
                  selected
                    ? 'bg-active font-medium text-primary'
                    : 'text-secondary hover:bg-hover hover:text-primary',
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
        </aside>

        <section className="flex min-w-0 flex-1 flex-col bg-drawer/92">
          <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3">
            <div className="min-w-0">
              <h2 className="font-display text-[14px] font-semibold text-primary">
                {currentNav?.label}
              </h2>
              <p className="mt-0.5 truncate text-[11px] text-muted">{currentNav?.subtitle}</p>
            </div>
            <button
              type="button"
              aria-label={t('confirm.cancel')}
              data-tooltip={t('quickOpen.hintClose')}
              onClick={closeSettings}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-skin-sm p-1 text-muted hover:bg-hover hover:text-primary"
            >
              <Keycap keys={['Esc']} />
              <SkinIcon name="close" size={14} packId={packId} />
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
            <div key={activeTab} className="panel-content-enter">
              {activeTab === 'general' ? <GeneralSettingsTab /> : null}
              {activeTab === 'appearance' ? <AppearanceSettingsTab /> : null}
              {activeTab === 'cli' ? <CliSettingsTab /> : null}
              {activeTab === 'shortcuts' ? <ShortcutsSettingsTab /> : null}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
