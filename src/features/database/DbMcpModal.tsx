import { useEffect } from 'react';

import { useI18n } from '@/core/i18n';
import { clipboardWriteText } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { IconButton, usePresence } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { useDatabaseStore } from './store';

export function DbMcpModal() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);

  const open = useDatabaseStore((s) => s.mcpModalOpen);
  const setOpen = useDatabaseStore((s) => s.setMcpModalOpen);
  const mcpStatus = useDatabaseStore((s) => s.mcpStatus);
  const loadMcpStatus = useDatabaseStore((s) => s.loadMcpStatus);
  const connections = useDatabaseStore((s) => s.connections);

  useEffect(() => {
    if (open) void loadMcpStatus();
  }, [open, loadMcpStatus]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, setOpen]);

  const { mounted, phase } = usePresence(open, 150);
  if (!mounted) return null;

  const binPath = mcpStatus?.binaryPath || 'aiter-mcp';
  const snippet = JSON.stringify(
    {
      mcpServers: {
        aiterDbReadonly: {
          command: binPath,
          args: [],
        },
      },
    },
    null,
    2,
  );
  const authorizedNames = connections
    .filter((c) => c.mcpReadonlyAllowed && c.envTag !== 'prod')
    .map((c) => `${c.name} (${c.envTag.toUpperCase()})`);

  return (
    <div
      data-phase={phase}
      className="overlay-backdrop fixed inset-0 z-50 flex items-center justify-center bg-app/60 backdrop-blur-xs"
      onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}
    >
      <div
        data-phase={phase}
        className="overlay-sheet glass-surface skin-modal flex w-full max-w-[560px] flex-col overflow-hidden rounded-skin-md"
      >
        <div className="flex items-center justify-between border-b border-subtle/60 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <SkinIcon name="tunnel-link" size={16} packId={packId} className="text-accent-alt" />
            <span className="font-display text-[13px] font-semibold text-primary">
              {t('db.mcpTitle')}
            </span>
          </div>
          <IconButton label={t('confirm.cancel')} onClick={() => setOpen(false)}>
            <SkinIcon name="close" size={14} packId={packId} />
          </IconButton>
        </div>

        <div className="space-y-3.5 p-5 text-[12px]">
          <div className="text-secondary">{t('db.mcpSubtitle')}</div>

          <div className="skin-card-section space-y-1 p-3.5 text-[11px] text-secondary">
            <div>{t('db.mcpFuse1')}</div>
            <div>{t('db.mcpFuse2')}</div>
            <div>{t('db.mcpFuse3')}</div>
            <div>{t('db.mcpFuse4')}</div>
          </div>

          <div className="skin-card-section px-3.5 py-2.5 text-[11px]">
            <div className="font-medium text-accent-alt">
              {t('db.mcpAuthorizedCount', { count: authorizedNames.length })}
            </div>
            {authorizedNames.length > 0 ? (
              <div className="mt-1 font-mono text-primary">{authorizedNames.join(', ')}</div>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10.5px] text-muted">{binPath}</span>
              <button
                type="button"
                onClick={() => {
                  void clipboardWriteText(snippet);
                  showToast(t('db.mcpCopiedToast'), 'info');
                }}
                className="skin-btn-primary cursor-pointer px-2.5 py-1 text-[11px] font-medium"
              >
                {t('db.mcpCopySnippet')}
              </button>
            </div>
            <pre className="overflow-x-auto rounded-skin-sm border border-subtle bg-terminal/70 p-2.5 font-mono text-[11px] text-primary">
              {snippet}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
