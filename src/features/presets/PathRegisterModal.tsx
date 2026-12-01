import { useEffect, useState } from 'react';

import type { PathRegisterPlan } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import {
  clipboardWriteText,
  envApplyPathRegister,
  envPlanPathRegister,
  envUndoPathRegister,
  normalizeIpcError,
} from '@/core/ipc';
import { SkinIcon } from '@/design-system/icons';
import { CodeSnippetBlock, ModalShell, usePresence } from '@/design-system/primitives';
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
      const res = await envUndoPathRegister(targetDir);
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
    <ModalShell
      open
      nested
      onClose={closeModal}
      phase={phase}
      maxWidthClassName="max-w-[540px]"
      headerIcon={
        <SkinIcon name="cli-shell" size={16} packId={packId} className="text-accent-alt" />
      }
      title={t('pathRegister.title')}
      footer={
        plan ? (
          <>
            <div>
              {plan.canUndo ? (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleUndo()}
                  className="glass-pill h-[30px] cursor-pointer rounded-skin-sm px-3 text-[11.5px] text-secondary hover:text-primary disabled:opacity-50"
                >
                  {t('pathRegister.undoDir')}
                </button>
              ) : null}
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
                disabled={submitting || plan.alreadyRegistered}
                onClick={() => void handleApply()}
                className="skin-btn-primary h-[30px] cursor-pointer px-3.5 text-[11.5px] font-medium disabled:opacity-45"
              >
                {t('pathRegister.confirmBtn')}
              </button>
            </div>
          </>
        ) : undefined
      }
    >
      <div className="p-5 text-[12px]">
        {loading || !plan ? (
          <div className="py-6 text-center text-[12px] text-muted">{t('peek.loading')}</div>
        ) : (
          <div className="space-y-3 text-[12px]">
            <div className="skin-card-section space-y-1.5 p-2.5 text-[11px]">
              <div className="flex items-baseline justify-between gap-3">
                <span className="shrink-0 text-muted">{t('pathRegister.targetDir')}</span>
                <span className="truncate font-mono text-primary">{plan.targetDir}</span>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <span className="shrink-0 text-muted">{t('pathRegister.configFile')}</span>
                <span className="truncate font-mono text-secondary">{plan.configPath}</span>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <span className="shrink-0 text-muted">
                  {t(
                    plan.shell === 'Windows'
                      ? 'pathRegister.backupFile'
                      : 'pathRegister.configBackup',
                  )}
                </span>
                <span className="truncate font-mono text-secondary">{plan.backupPath}</span>
              </div>
            </div>

            <CodeSnippetBlock
              language="shell"
              code={plan.snippet}
              label={t('pathRegister.snippetLabel')}
              onCopy={(snippet) => void clipboardWriteText(snippet)}
            />

            {plan.alreadyRegistered ? (
              <div className="rounded-skin-sm bg-active px-2.5 py-1.5 text-[11px] text-accent-alt">
                {t('pathRegister.alreadyRegistered')}
              </div>
            ) : null}
          </div>
        )}
      </div>
    </ModalShell>
  );
}
