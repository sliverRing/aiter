import { type CSSProperties, useCallback, useEffect, useRef, useState } from 'react';

import { useI18n } from '@/core/i18n';
import { SkinBrandEmblem, SkinIcon } from '@/design-system/icons';
import { Switch, usePresence } from '@/design-system/primitives';
import { useWorkspaceStore } from '@/features/workspace';
import { BUILTIN_SKINS, projectScopedSkinVars, useSkinStore } from '@/skins';

export function SkinSwitcherModal() {
  const { t } = useI18n();
  const open = useWorkspaceStore((s) => s.skinSwitcherOpen);
  const setOpen = useWorkspaceStore((s) => s.setSkinSwitcherOpen);

  const activeSkin = useSkinStore((s) => s.activeSkin);
  const committedSkin = useSkinStore((s) => s.committedSkin);
  const glassEnabled = useSkinStore((s) => s.glassEnabled);
  const fxEnabled = useSkinStore((s) => s.fxEnabled);
  const previewSkinById = useSkinStore((s) => s.previewSkinById);
  const setSkinById = useSkinStore((s) => s.setSkinById);
  const cancelPreview = useSkinStore((s) => s.cancelPreview);
  const toggleGlass = useSkinStore((s) => s.toggleGlass);
  const toggleFx = useSkinStore((s) => s.toggleFx);

  const [activeIdx, setActiveIdx] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);
  const prevOpenRef = useRef(false);

  useEffect(() => {
    if (prevOpenRef.current && !open && useSkinStore.getState().isPreviewing) {
      void cancelPreview();
    }
    prevOpenRef.current = open;
  }, [open, cancelPreview]);

  useEffect(() => {
    if (!open) return;
    const idx = BUILTIN_SKINS.findIndex((skin) => skin.meta.id === committedSkin.meta.id);
    setActiveIdx(idx >= 0 ? idx : 0);
  }, [open, committedSkin.meta.id]);

  useEffect(() => {
    if (!open || activeIdx < 0) return;
    listRef.current
      ?.querySelector<HTMLElement>('[data-active="true"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIdx]);

  const handleCancel = useCallback(() => {
    void cancelPreview();
    setOpen(false);
  }, [cancelPreview, setOpen]);

  const handleCommitIdx = useCallback(
    (idx: number) => {
      const target = BUILTIN_SKINS[idx];
      if (target) {
        void setSkinById(target.meta.id);
      }
      setOpen(false);
    },
    [setOpen, setSkinById],
  );

  useEffect(() => {
    if (!open) return;
    const moveIdx = (delta: number) => {
      setActiveIdx((prev) => {
        const next = (prev + delta + BUILTIN_SKINS.length) % BUILTIN_SKINS.length;
        const target = BUILTIN_SKINS[next];
        if (target) void previewSkinById(target.meta.id);
        return next;
      });
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleCancel();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        moveIdx(1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        moveIdx(-1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        handleCommitIdx(activeIdx);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, activeIdx, handleCancel, handleCommitIdx, previewSkinById]);

  const { mounted, phase } = usePresence(open, 150);

  if (!mounted) return null;

  return (
    <div
      data-phase={phase}
      className="overlay-backdrop fixed inset-0 z-50 flex items-start justify-center bg-app/55 px-4 pt-[76px] backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleCancel();
      }}
    >
      <div
        data-phase={phase}
        className="overlay-sheet glass-surface skin-modal w-full max-w-[480px] overflow-hidden rounded-skin-md"
      >
        <div className="flex items-center justify-between gap-3 border-b border-subtle px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <SkinIcon
              name="skin-switcher"
              size={16}
              packId={activeSkin.icons.packId}
              className="shrink-0 text-accent-alt"
            />
            <h2 className="truncate font-display text-[13px] font-semibold text-primary">
              {t('skinSwitcher.title')}
            </h2>
          </div>
          <button
            type="button"
            aria-label={t('common.close')}
            data-tooltip={t('common.close')}
            data-tooltip-keys="Esc"
            onClick={handleCancel}
            className="inline-flex shrink-0 cursor-pointer items-center justify-center rounded-skin-sm p-1 text-muted hover:bg-hover hover:text-primary"
          >
            <SkinIcon name="close" size={14} packId={activeSkin.icons.packId} />
          </button>
        </div>

        <div ref={listRef} className="max-h-[340px] space-y-0.5 overflow-y-auto p-1.5">
          {BUILTIN_SKINS.map((skin, idx) => {
            const isHighlighted = idx === activeIdx;
            const isCommitted = skin.meta.id === committedSkin.meta.id;
            const isObsidian = skin.meta.id.startsWith('obsidian-');
            const scopedRowStyle = projectScopedSkinVars(skin, {
              glassEnabled,
              fxEnabled,
            }) as CSSProperties;
            const modeLabel = isObsidian
              ? skin.meta.mode === 'dark'
                ? t('settings.appearance.variantDark')
                : t('settings.appearance.variantLight')
              : skin.meta.mode === 'light'
                ? t('settings.appearance.badgeLightOnly')
                : t('settings.appearance.badgeDarkOnly');

            return (
              <button
                key={skin.meta.id}
                type="button"
                data-active={isHighlighted ? 'true' : 'false'}
                onMouseEnter={() => {
                  setActiveIdx(idx);
                  void previewSkinById(skin.meta.id);
                }}
                onClick={() => handleCommitIdx(idx)}
                className="skin-list-item flex w-full cursor-pointer items-center justify-between gap-3 rounded-skin-sm px-2.5 py-2 text-left text-secondary"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span style={scopedRowStyle} className="inline-flex shrink-0 text-primary">
                    <SkinBrandEmblem size={24} chromeStyle={skin.meta.chromeStyle} />
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        style={{ fontFamily: skin.typography.displayFont }}
                        className="truncate text-[12.5px] font-semibold text-primary"
                      >
                        {skin.meta.name}
                      </span>
                      {isCommitted ? (
                        <span className="skin-row-badge rounded-[4px] bg-accent/20 px-1.5 py-0.5 text-[9.5px] font-medium text-accent">
                          {t('skinSwitcher.activeTag')}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <span style={scopedRowStyle} className="inline-flex shrink-0 text-primary">
                    <SkinIcon name="command-palette" size={14} packId={skin.icons.packId} />
                  </span>
                  <div className="flex items-center gap-1">
                    {[skin.tokens.bgTerminal, skin.tokens.accent, skin.tokens.accentAlt].map(
                      (color, cIdx) => (
                        <span
                          key={`${skin.meta.id}-dot-${cIdx}`}
                          style={{ backgroundColor: color }}
                          className="h-2.5 w-2.5 rounded-full border border-subtle"
                        />
                      ),
                    )}
                  </div>
                  <span className="skin-row-badge min-w-[40px] rounded-[4px] bg-sidebar/85 px-1.5 py-0.5 text-center text-[10px] text-muted">
                    {modeLabel}
                  </span>
                </div>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-subtle bg-sidebar/65 px-4 py-2.5 text-[11px]">
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <span className="text-secondary">{t('settings.appearance.glassLabel')}</span>
              <Switch
                checked={glassEnabled}
                onCheckedChange={() => void toggleGlass()}
                label={t('settings.appearance.glassLabel')}
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-secondary">{t('settings.appearance.fxLabel')}</span>
              <Switch
                checked={fxEnabled}
                onCheckedChange={() => void toggleFx()}
                label={t('settings.appearance.fxLabel')}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
