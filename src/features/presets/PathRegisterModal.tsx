import { useEffect, useState } from 'react';

import type { PathRegisterPlan } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import {
  envApplyPathRegister,
  envPlanPathRegister,
  envUndoPathRegister,
  normalizeIpcError,
} from '@/core/ipc';
import { SkinIcon } from '@/design-system/icons';
import { usePresence } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { usePresetStore } from './store';

export interface PathRegisterModalProps {
  onToast: (text: string, tone?: 'info' | 'error') => void;
}

export function PathRegisterModal({ onToast }: PathRegisterModalProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const targetDir = usePresetStore((s) => s.pathRegisterTargetDir);
  const closeModal = usePresetStore((s) => s.closePathRegisterModal);
  const rescanPresets = usePresetStore((s) => s.rescanPresets);
  const { mounted, phase } = usePresence(targetDir !== null, 150);

  const [plan, setPlan] = useState<PathRegisterPlan | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!targetDir) {
      setPlan(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void envPlanPathRegister(targetDir).then(
      (next) => {
        if (!cancelled) {
          setPlan(next);
          setLoading(false);
        }
      },
      (err: unknown) => {
        if (!cancelled) {
          setLoading(false);
          onToast(formatAppError(normalizeIpcError(err)), 'error');
          closeModal();
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [targetDir, closeModal, onToast]);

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

  if (!mounted || !targetDir) return null;

  const handleApply = async () => {
    setSubmitting(true);
    try {
      const res = await envApplyPathRegister(targetDir);
      await rescanPresets();
      onToast(t('pathRegister.appliedToast', { path: res.configPath }), 'info');
      closeModal();
    } catch (err: unknown) {
      onToast(formatAppError(normalizeIpcError(err)), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUndo = async () => {
    setSubmitting(true);
    try {
      const res = await envUndoPathRegister();
      await rescanPresets();
      onToast(t('pathRegister.undoneToast', { path: res.configPath }), 'info');
      closeModal();
    } catch (err: unknown) {
      onToast(formatAppError(normalizeIpcError(err)), 'error');
    } finally {
      setSubmitting(false);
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
            <SkinIcon name="cli-shell" size={16} packId={packId} className="text-accent-alt" />
            <span>{t('pathRegister.title')}</span>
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

        {loading || !plan ? (
          <div className="py-6 text-center text-[12px] text-muted">{t('peek.loading')}</div>
        ) : (
          <div className="space-y-3 text-[12px]">
            <div className="space-y-1.5 rounded-skin-sm bg-sidebar/75 p-2.5 text-[11px]">
              <div className="flex items-baseline justify-between gap-3">
                <span className="shrink-0 text-muted">{t('pathRegister.targetDir')}</span>
                <span className="truncate font-mono text-primary">{plan.targetDir}</span>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <span className="shrink-0 text-muted">{t('pathRegister.configFile')}</span>
                <span className="truncate font-mono text-secondary">{plan.configPath}</span>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <span className="shrink-0 text-muted">{t('pathRegister.backupFile')}</span>
                <span className="truncate font-mono text-secondary">{plan.backupPath}</span>
              </div>
            </div>

            <div>
              <div className="mb-1 text-[11px] text-secondary">
                {t('pathRegister.snippetLabel')}
              </div>
              <pre className="overflow-x-auto rounded-skin-sm bg-terminal px-3 py-2 font-mono text-[11px] text-primary">
                {plan.snippet}
              </pre>
            </div>

            {plan.alreadyRegistered ? (
              <div className="rounded-skin-sm bg-active px-2.5 py-1.5 text-[11px] text-accent-alt">
                {t('pathRegister.alreadyRegistered')}
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-2 pt-1">
              {plan.canUndo ? (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleUndo()}
                  className="glass-pill mr-auto cursor-pointer rounded-skin-sm px-3 py-1.5 text-[11px] text-secondary hover:text-primary disabled:opacity-50"
                >
                  {t('pathRegister.undoBtn')}
                </button>
              ) : null}
              <button
                type="button"
                onClick={closeModal}
                className="cursor-pointer rounded-skin-sm px-3 py-1.5 text-[11px] text-secondary hover:bg-hover hover:text-primary"
              >
                {t('confirm.cancel')}
              </button>
              <button
                type="button"
                disabled={submitting || plan.alreadyRegistered}
                onClick={() => void handleApply()}
                className="skin-btn-primary cursor-pointer px-3.5 py-1.5 text-[11px] font-medium disabled:opacity-45"
              >
                {t('pathRegister.confirmBtn')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
