import { useEffect, useState } from 'react';

import type { CliPreset } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import {
  clipboardWriteText,
  normalizeIpcError,
  openExternalUrl,
  pickExecutableFile,
} from '@/core/ipc';
import { CliBrandEmblem, SkinIcon } from '@/design-system/icons';
import {
  CodeSnippetBlock,
  ModalShell,
  SegmentedControl,
  Switch,
  usePresence,
} from '@/design-system/primitives';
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
    <ModalShell
      open
      nested
      onClose={closeModal}
      phase={phase}
      maxWidthClassName="max-w-[520px]"
      headerIcon={<CliBrandEmblem icon={target.preset.icon} size="sm" />}
      title={t('installModal.title', { name: target.preset.name })}
      footer={
        <>
          <div className="flex items-center gap-1">
            {spec?.docsUrl ? (
              <button
                type="button"
                onClick={() => void openExternalUrl(spec.docsUrl)}
                className="inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-skin-sm px-2.5 text-[11.5px] text-secondary transition-colors hover:bg-hover hover:text-primary"
              >
                <SkinIcon name="reveal-os" size={14} packId={packId} className="text-muted" />
                <span>{t('installModal.docsLink')}</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => void handleLocateExisting()}
              className="inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-skin-sm px-2.5 text-[11.5px] text-secondary transition-colors hover:bg-hover hover:text-primary"
            >
              <SkinIcon name="folder-open" size={14} packId={packId} className="text-muted" />
              <span>{t('installModal.locateExistingBtn')}</span>
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={closeModal}
              className="skin-btn-secondary h-[30px] cursor-pointer px-3 text-[11.5px]"
            >
              {t('confirm.cancel')}
            </button>
            <button
              type="button"
              disabled={!activeRecipe}
              onClick={handleRun}
              className="skin-btn-primary inline-flex h-[30px] cursor-pointer items-center gap-1.5 px-3.5 text-[11.5px] font-medium disabled:opacity-45"
            >
              <SkinIcon name="send-to-terminal" size={14} packId={packId} />
              <span>{t('installModal.runInTerminalBtn')}</span>
            </button>
          </div>
        </>
      }
    >
      <div className="space-y-3.5 p-5 text-[12px]">
        {recipes.length > 1 ? (
          <SegmentedControl
            fullWidth
            value={activeRecipe?.id ?? ''}
            onChange={setSelectedId}
            ariaLabel={t('installModal.title', { name: target.preset.name })}
            options={recipes.map((recipe) => ({
              id: recipe.id,
              label: recipe.label,
              badge: recipe.recommended ? (
                <span className="rounded-[4px] bg-accent/18 px-1 py-0.5 text-[9.5px] font-medium text-accent">
                  {t('installModal.recommendedBadge')}
                </span>
              ) : !recipe.available ? (
                <span className="text-[10px] text-muted">
                  ({t('installModal.unavailableBadge')})
                </span>
              ) : undefined,
            }))}
          />
        ) : null}

        {!anyAvailable ? (
          <div className="skin-card-section px-3 py-2 text-[11px] text-muted">
            {t('installModal.noManagerHint')}
          </div>
        ) : null}

        {activeRecipe ? (
          <div className="space-y-1.5">
            <div className="px-0.5 text-[11px] font-medium text-secondary">
              {t('installModal.commandLabel')}
            </div>
            <CodeSnippetBlock
              language="shell"
              showPrompt
              code={activeRecipe.command}
              label={activeRecipe.label}
              headerBadge={
                activeRecipe.recommended ? (
                  <span className="rounded-[4px] bg-accent/18 px-1.5 py-0.5 text-[9.5px] font-medium text-accent">
                    {t('installModal.recommendedBadge')}
                  </span>
                ) : !activeRecipe.available ? (
                  <span className="text-[10px] text-muted">
                    ({t('installModal.unavailableBadge')})
                  </span>
                ) : null
              }
              onCopy={(cmd) => void clipboardWriteText(cmd)}
            />
          </div>
        ) : null}

        <div className="skin-card-section flex items-center justify-between gap-3 px-3.5 py-2.5">
          <span className="text-[11.5px] text-secondary">
            {t('installModal.autoRegisterLabel')}
          </span>
          <Switch
            checked={autoRegister}
            onCheckedChange={setAutoRegister}
            label={t('installModal.autoRegisterLabel')}
          />
        </div>
      </div>
    </ModalShell>
  );
}
