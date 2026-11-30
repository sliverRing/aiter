import { useEffect, useState } from 'react';

import type { CliPreset, InstallRecipe } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { clipboardWriteText, openExternalUrl } from '@/core/ipc';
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
    recipe: InstallRecipe,
    autoRegisterPath: boolean,
  ) => void;
}

export function InstallRecipeModal({ onRunInstall }: InstallRecipeModalProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const target = usePresetStore((s) => s.installModalTarget);
  const locatePresetBinary = usePresetStore((s) => s.locatePresetBinary);
  const isDetecting = usePresetStore((s) => s.isDetecting);
  const recipesById = usePresetStore((s) => s.installRecipes);
  const closeModal = usePresetStore((s) => s.closeInstallModal);
  const { mounted, phase } = usePresence(target !== null, 150);

  const spec = target ? recipesById[target.preset.id] : undefined;
  const recipes = spec?.recipes ?? [];
  const [selectedId, setSelectedId] = useState<string>('');
  const [autoRegister, setAutoRegister] = useState(true);

  useEffect(() => {
    if (!target) return;
    setSelectedId('');
    setAutoRegister(true);
  }, [target]);

  if (!mounted || !target) return null;

  const activeRecipe =
    recipes.find((r) => r.id === selectedId && r.available) ??
    recipes.find((r) => r.recommended && r.available) ??
    recipes.find((r) => r.available) ??
    recipes[0];
  const anyAvailable = recipes.some((r) => r.available);

  const handleRun = () => {
    if (isDetecting || !activeRecipe?.available) return;
    const { paneId, preset } = target;
    closeModal();
    onRunInstall(paneId, preset, activeRecipe, autoRegister);
  };

  const handleLocateExisting = async () => {
    if (await locatePresetBinary(target.preset)) closeModal();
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
              disabled={isDetecting || !activeRecipe?.available}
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
              disabled: !recipe.available,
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

        {!anyAvailable && !isDetecting ? (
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
