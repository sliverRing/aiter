import { useEffect } from 'react';

import { useI18n } from '@/core/i18n';
import { clipboardWriteText } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { ModalShell, usePresence } from '@/design-system/primitives';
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
    <ModalShell
      open
      onClose={() => setOpen(false)}
      phase={phase}
      maxWidthClassName="max-w-[560px]"
      headerIcon={
        <SkinIcon name="tunnel-link" size={16} packId={packId} className="text-accent-alt" />
      }
      title={t('db.mcpTitle')}
    >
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
    </ModalShell>
  );
}
