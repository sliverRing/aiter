import { useEffect, useRef, useState } from 'react';

import { useI18n } from '@/core/i18n';
import { SkinBrandEmblem } from '@/design-system/icons';
import { usePresence } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { type ConfirmRequest, useWorkspaceStore } from './store';

export function ConfirmModal() {
  const { t } = useI18n();
  const chromeStyle = useSkinStore((s) => s.activeSkin.meta.chromeStyle);
  const confirmRequest = useWorkspaceStore((s) => s.confirmRequest);
  const clearConfirm = useWorkspaceStore((s) => s.clearConfirm);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const lastReqRef = useRef<ConfirmRequest | null>(null);
  const [typedConfirm, setTypedConfirm] = useState('');
  if (confirmRequest) lastReqRef.current = confirmRequest;
  const activeReq = confirmRequest ?? lastReqRef.current;
  const { mounted, phase } = usePresence(Boolean(confirmRequest), 160);

  useEffect(() => {
    setTypedConfirm('');
    if (!confirmRequest) return;
    requestAnimationFrame(() => cancelBtnRef.current?.focus());
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        clearConfirm();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmRequest, clearConfirm]);

  if (!mounted || !activeReq) return null;
  const expectedText = activeReq.requireConfirmText;
  const confirmDisabled = Boolean(expectedText && typedConfirm.trim() !== expectedText);

  return (
    <div
      data-phase={phase}
      className="overlay-backdrop dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) clearConfirm();
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-modal-title"
        aria-describedby="confirm-modal-body"
        data-phase={phase}
        className="overlay-sheet dialog-sheet w-full max-w-[292px] px-5 pt-6 pb-5 text-center"
      >
        <SkinBrandEmblem size={44} chromeStyle={chromeStyle} className="dialog-emblem mx-auto" />

        <h2
          id="confirm-modal-title"
          className="mt-3.5 font-display text-[14px] font-semibold leading-snug tracking-[-0.015em] text-primary"
        >
          {activeReq.title}
        </h2>
        <p
          id="confirm-modal-body"
          className="mx-auto mt-1.5 max-w-[244px] text-[12px] leading-[1.55] text-secondary"
        >
          {activeReq.body}
        </p>

        {expectedText ? (
          <div className="mt-3 space-y-1.5 text-left">
            <p className="text-center font-mono text-[11px] text-status-deleted">
              {t('confirm.typeToConfirmHint', { text: expectedText })}
            </p>
            <input
              type="text"
              value={typedConfirm}
              onChange={(e) => setTypedConfirm(e.target.value)}
              placeholder={t('confirm.typeToConfirmPlaceholder')}
              className="skin-input w-full px-2.5 py-1.5 text-center font-mono text-[11px] text-primary outline-none"
            />
          </div>
        ) : null}

        <div className="mt-5 grid grid-cols-2 gap-2">
          <button
            ref={cancelBtnRef}
            type="button"
            onClick={clearConfirm}
            className="dialog-btn-secondary inline-flex h-[34px] items-center justify-center px-3 text-[12.5px] font-medium transition-all select-none focus-visible:outline-2 focus-visible:outline-accent"
          >
            {activeReq.cancelLabel ?? t('confirm.cancel')}
          </button>
          <button
            type="button"
            disabled={confirmDisabled}
            onClick={() => {
              if (confirmDisabled) return;
              const fn = activeReq.onConfirm;
              clearConfirm();
              fn();
            }}
            className="dialog-btn-danger inline-flex h-[34px] items-center justify-center px-3 text-[12.5px] font-medium transition-all select-none disabled:cursor-not-allowed disabled:opacity-40"
          >
            {activeReq.confirmLabel ?? t('confirm.confirmClose')}
          </button>
        </div>
      </div>
    </div>
  );
}
