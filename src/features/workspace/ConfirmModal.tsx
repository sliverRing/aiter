import { useEffect } from 'react';

import { useI18n } from '@/core/i18n';
import { SkinBrandEmblem } from '@/design-system/icons';
import { useSkinStore } from '@/skins';
import { useWorkspaceStore } from './store';

export function ConfirmModal() {
  const { t } = useI18n();
  const chromeStyle = useSkinStore((s) => s.activeSkin.meta.chromeStyle);
  const confirmRequest = useWorkspaceStore((s) => s.confirmRequest);
  const clearConfirm = useWorkspaceStore((s) => s.clearConfirm);

  useEffect(() => {
    if (!confirmRequest) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        clearConfirm();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const fn = confirmRequest.onConfirm;
        clearConfirm();
        fn();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmRequest, clearConfirm]);

  if (!confirmRequest) return null;

  return (
    <div
      className="dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) clearConfirm();
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-modal-title"
        aria-describedby="confirm-modal-body"
        className="dialog-sheet modal-enter w-full max-w-[292px] px-5 pt-6 pb-5 text-center"
      >
        <SkinBrandEmblem size={44} chromeStyle={chromeStyle} className="dialog-emblem mx-auto" />

        <h2
          id="confirm-modal-title"
          className="mt-3.5 font-display text-[14px] font-semibold leading-snug tracking-[-0.015em] text-primary"
        >
          {confirmRequest.title}
        </h2>
        <p
          id="confirm-modal-body"
          className="mx-auto mt-1.5 max-w-[244px] text-[12px] leading-[1.55] text-secondary"
        >
          {confirmRequest.body}
        </p>

        <div className="mt-5 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={clearConfirm}
            className="dialog-btn-secondary inline-flex h-[34px] items-center justify-center px-3 text-[12.5px] font-medium transition-all select-none"
          >
            {t('confirm.cancel')}
          </button>
          <button
            type="button"
            onClick={() => {
              const fn = confirmRequest.onConfirm;
              clearConfirm();
              fn();
            }}
            className="dialog-btn-danger inline-flex h-[34px] items-center justify-center px-3 text-[12.5px] font-medium transition-all select-none"
          >
            {t('confirm.confirmClose')}
          </button>
        </div>
      </div>
    </div>
  );
}
