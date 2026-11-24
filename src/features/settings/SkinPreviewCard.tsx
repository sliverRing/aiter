import type { CSSProperties } from 'react';

import type { SkinDefinition } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { SkinBrandEmblem, SkinIcon } from '@/design-system/icons';
import { type SkinFamily, projectScopedSkinVars } from '@/skins';

export interface SkinPreviewCardProps {
  family: SkinFamily;
  activeSkinId: string;
  glassEnabled: boolean;
  fxEnabled: boolean;
  onSelectSkin: (skinId: string) => void;
}

export function SkinPreviewCard({
  family,
  activeSkinId,
  glassEnabled,
  fxEnabled,
  onSelectSkin,
}: SkinPreviewCardProps) {
  const { t } = useI18n();
  const activeVariant =
    family.variants.find((variant) => variant.meta.id === activeSkinId) ?? family.variants[0];

  if (!activeVariant) return null;

  const isSelected = family.variants.some((variant) => variant.meta.id === activeSkinId);
  const previewSkin: SkinDefinition = activeVariant;
  const scopedStyle = projectScopedSkinVars(previewSkin, {
    glassEnabled,
    fxEnabled,
  }) as CSSProperties;

  const packId = previewSkin.icons.packId;
  const chromeStyle = previewSkin.meta.chromeStyle;
  const isDual = family.variants.length > 1;
  const modeLabel =
    previewSkin.meta.mode === 'light'
      ? t('settings.appearance.badgeLightOnly')
      : t('settings.appearance.badgeDarkOnly');

  return (
    <div
      className={[
        'flex flex-col rounded-skin-md border p-2 transition-colors',
        isSelected
          ? 'border-accent ring-1 ring-inset ring-accent'
          : 'border-subtle hover:border-strong',
      ].join(' ')}
    >
      <button
        type="button"
        onClick={() => onSelectSkin(previewSkin.meta.id)}
        data-skin-preview={chromeStyle}
        data-mode={previewSkin.meta.mode}
        style={scopedStyle}
        className="skin-preview-window relative flex h-[86px] w-full cursor-pointer flex-col overflow-hidden bg-app text-left text-primary"
      >
        <div className="skin-preview-trim" aria-hidden="true" />
        <div className="flex h-[24px] shrink-0 items-center justify-between gap-2 bg-app px-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent/60" />
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-alt/60" />
            <span className="skin-preview-tab truncate border border-subtle px-1.5 py-0.5 font-display text-[9.5px] font-semibold">
              {previewSkin.meta.name}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1 text-secondary">
            <SkinIcon name="folder-closed" size={14} packId={packId} className="text-accent-alt" />
            <SkinIcon name="split-horizontal" size={14} packId={packId} />
          </div>
        </div>

        <div className="flex min-h-0 flex-1 gap-1.5 bg-app px-1.5 pb-1.5">
          <div className="flex w-[30%] flex-col justify-center gap-1.5 rounded-skin-sm border border-subtle bg-sidebar px-1.5 py-1">
            <span className="h-[3px] w-3/4 rounded-full bg-muted/40" />
            <span className="h-[4px] w-full border-l-2 border-accent bg-accent/20" />
            <span className="h-[3px] w-2/3 rounded-full bg-muted/40" />
          </div>

          <div className="flex min-w-0 flex-1 items-center gap-2 rounded-skin-sm border border-subtle bg-terminal px-2">
            <SkinBrandEmblem size={22} chromeStyle={chromeStyle} />
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <div className="flex items-center gap-1.5">
                <span className="h-[4px] w-6 rounded-full bg-accent" />
                <span className="h-[4px] w-1/2 rounded-full bg-primary/35" />
              </div>
              <div className="flex items-center gap-1.5">
                <span className="h-[4px] w-1/3 rounded-full bg-accent-alt/80" />
                <span className="h-[4px] w-1/4 rounded-full bg-muted/45" />
              </div>
            </div>
          </div>
        </div>
      </button>

      <div className="mt-2 flex items-center justify-between gap-2 px-0.5">
        <button
          type="button"
          onClick={() => onSelectSkin(previewSkin.meta.id)}
          className="flex min-w-0 flex-1 cursor-pointer items-baseline gap-2 text-left"
        >
          <span
            style={{ fontFamily: previewSkin.typography.displayFont }}
            className="shrink-0 text-[12px] font-semibold text-primary"
          >
            {family.name}
          </span>
          <span className="truncate text-[10.5px] text-muted">{t(family.descKey)}</span>
        </button>

        {isDual ? (
          <div className="flex shrink-0 items-center gap-0.5 rounded-skin-sm bg-sidebar p-0.5 text-[10px]">
            {family.variants.map((variant) => {
              const varActive = variant.meta.id === activeSkinId;
              return (
                <button
                  key={variant.meta.id}
                  type="button"
                  onClick={() => onSelectSkin(variant.meta.id)}
                  className={[
                    'cursor-pointer rounded-[4px] px-1.5 py-0.5 font-medium transition-colors',
                    varActive
                      ? 'bg-active text-primary'
                      : 'text-muted hover:bg-hover hover:text-primary',
                  ].join(' ')}
                >
                  {variant.meta.mode === 'dark'
                    ? t('settings.appearance.variantDark')
                    : t('settings.appearance.variantLight')}
                </button>
              );
            })}
          </div>
        ) : (
          <span className="shrink-0 text-[10.5px] text-muted">{modeLabel}</span>
        )}
      </div>
    </div>
  );
}
