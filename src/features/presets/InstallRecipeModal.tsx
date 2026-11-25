import { useEffect, useState } from 'react';

import type { CliPreset } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { normalizeIpcError, openExternalUrl, pickExecutableFile } from '@/core/ipc';
import { CliBrandEmblem, SkinIcon } from '@/design-system/icons';
import { usePresence } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { usePresetStore } from './store';

export interface InstallRecipeModalProps {
  onRunInstall: (
    paneId: string | null,
    preset: CliPreset,
    command: string,
    autoRegisterPath: boolean,
  ) => void;
  onToast?: (text: string, tone?: 'info' | 'error') => void;
}

export function InstallRecipeModal({ onRunInstall, onToast }: InstallRecipeModalProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const target = usePresetStore((s) => s.installModalTarget);
  const presets = usePresetStore((s) => s.presets);
  const recipesById = usePresetStore((s) => s.installRecipes);
  const savePresets = usePresetStore((s) => s.savePresets);
  const rescanPresets = usePresetStore((s) => s.rescanPresets);
  const closeModal = usePresetStore((s) => s.closeInstallModal);
  const { mounted, phase } = usePresence(target !== null, 150);

  const spec = target ? recipesById[target.preset.id] : undefined;
  const recipes = spec?.recipes ?? [];
  const [selectedId, setSelectedId] = useState<string>('');
  const [autoRegister, setAutoRegister] = useState(true);

  useEffect(() => {
    if (!target) return;
    const list = usePresetStore.getState().installRecipes[target.preset.id]?.recipes ?? [];
    const defaultRecipe = list.find((r) => r.recommended) ?? list[0];
    setSelectedId(defaultRecipe?.id ?? '');
    setAutoRegister(true);
  }, [target]);

  useEffect(() => {
    if (selectedId || recipes.length === 0) return;
    const defaultRecipe = recipes.find((r) => r.recommended) ?? recipes[0];
    if (defaultRecipe) setSelectedId(defaultRecipe.id);
  }, [selectedId, recipes]);

  useEffect(() => {
    if (!mounted) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeModal();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [mounted, closeModal]);

  if (!mounted || !target) return null;

  const activeRecipe = recipes.find((r) => r.id === selectedId) ?? recipes[0] ?? null;
  const anyAvailable = recipes.some((r) => r.available);

  const handleRun = () => {
    if (!activeRecipe) return;
    const { paneId, preset } = target;
    closeModal();
    onRunInstall(paneId, preset, activeRecipe.command, autoRegister);
  };

  const handleLocateExisting = async () => {
    const selected = await pickExecutableFile(t('launcher.locateBinTitle'));
    if (!selected) return;
    try {
      const next = presets.map((p) =>
        p.id === target.preset.id ? { ...p, command: selected, detectBin: selected } : p,
      );
      await savePresets(next);
      await rescanPresets();
      onToast?.(t('launcher.binUpdatedToast', { name: target.preset.name }), 'info');
      closeModal();
    } catch (err: unknown) {
      onToast?.(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  return (
    <div
      data-phase={phase}
      className="overlay-backdrop fixed inset-0 z-[60] flex items-center justify-center bg-app/55 px-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeModal();
      }}
    >
      <div
        data-phase={phase}
        className="overlay-sheet glass-surface skin-modal w-full max-w-[540px] rounded-skin-md p-4"
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-display text-[13px] font-semibold text-primary">
            <CliBrandEmblem icon={target.preset.icon} size="sm" />
            <span>{t('installModal.title', { name: target.preset.name })}</span>
          </div>
          <button
            type="button"
            aria-label={t('common.close')}
            onClick={closeModal}
            className="cursor-pointer rounded-skin-sm p-1 text-muted hover:bg-hover hover:text-primary"
          >
            <SkinIcon name="close" size={14} packId={packId} />
          </button>
        </div>

        <div className="space-y-3 text-[12px]">
          <div className="flex flex-wrap gap-1.5">
            {recipes.map((recipe) => {
              const active = recipe.id === activeRecipe?.id;
              return (
                <button
                  key={recipe.id}
                  type="button"
                  data-active={active ? 'true' : 'false'}
                  onClick={() => setSelectedId(recipe.id)}
                  className={[
                    'glass-pill inline-flex cursor-pointer items-center gap-1.5 rounded-skin-sm px-2.5 py-1 text-[11px]',
                    active ? 'bg-active font-medium text-primary' : 'text-secondary',
                  ].join(' ')}
                >
                  <span>{recipe.label}</span>
                  {recipe.recommended ? (
                    <span className="rounded-[4px] bg-accent/20 px-1 py-0.5 text-[9px] text-accent">
                      {t('installModal.recommendedBadge')}
                    </span>
                  ) : !recipe.available ? (
                    <span className="text-[9px] text-muted">
                      ({t('installModal.unavailableBadge')})
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {!anyAvailable ? (
            <div className="rounded-skin-sm bg-sidebar/75 px-2.5 py-1.5 text-[11px] text-muted">
              {t('installModal.noManagerHint')}
            </div>
          ) : null}

          {activeRecipe ? (
            <div>
              <div className="mb-1 text-[11px] text-secondary">
                {t('installModal.commandLabel')}
              </div>
              <pre className="overflow-x-auto rounded-skin-sm bg-terminal px-3 py-2 font-mono text-[11px] text-primary">
                {activeRecipe.command}
              </pre>
            </div>
          ) : null}

          <label className="flex cursor-pointer items-center gap-2 text-[11px] text-secondary">
            <input
              type="checkbox"
              checked={autoRegister}
              onChange={(e) => setAutoRegister(e.target.checked)}
              className="accent-accent"
            />
            <span>{t('installModal.autoRegisterLabel')}</span>
          </label>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <div className="mr-auto flex items-center gap-3">
              {spec?.docsUrl ? (
                <button
                  type="button"
                  onClick={() => void openExternalUrl(spec.docsUrl)}
                  className="cursor-pointer text-[11px] text-accent-alt hover:underline"
                >
                  {t('installModal.docsLink')}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => void handleLocateExisting()}
                className="cursor-pointer text-[11px] text-muted transition-colors hover:text-primary"
              >
                {t('installModal.locateExistingBtn')}
              </button>
            </div>
            <button
              type="button"
              onClick={closeModal}
              className="cursor-pointer rounded-skin-sm px-3 py-1.5 text-[11px] text-secondary hover:bg-hover hover:text-primary"
            >
              {t('confirm.cancel')}
            </button>
            <button
              type="button"
              disabled={!activeRecipe}
              onClick={handleRun}
              className="skin-btn-primary cursor-pointer px-3.5 py-1.5 text-[11px] font-medium disabled:opacity-45"
            >
              {t('installModal.runInTerminalBtn')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
