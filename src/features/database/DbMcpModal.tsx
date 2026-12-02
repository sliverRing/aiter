import { useEffect, useState } from 'react';

import { useI18n } from '@/core/i18n';
import { clipboardWriteText } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { quoteShellArg, stripWindowsVerbatimPrefix } from '@/core/utils';
import { SkinIcon } from '@/design-system/icons';
import { ModalShell, SegmentedControl, usePresence } from '@/design-system/primitives';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { useDatabaseStore } from './store';

type McpSnippetFormat = 'claude' | 'codex' | 'json';

export function DbMcpModal() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);
  const projectRoot = useWorkspaceStore((s) => s.projectRoot);
  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const [format, setFormat] = useState<McpSnippetFormat>('claude');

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

  const binPath = stripWindowsVerbatimPrefix(mcpStatus?.binaryPath || 'aiter-mcp');
  const cleanProjectRoot = projectRoot ? stripWindowsVerbatimPrefix(projectRoot) : null;
  const isLocalProject = workspaceKind === 'local-project' && Boolean(cleanProjectRoot);
  const mcpArgs =
    isLocalProject && cleanProjectRoot ? ['--project-root', cleanProjectRoot] : ['--workbench'];
  const cliArgTail = mcpArgs.map((arg) => quoteShellArg(arg)).join(' ');

  const snippet =
    format === 'claude'
      ? `claude mcp add aiterDbReadonly -- ${quoteShellArg(binPath)} ${cliArgTail}`
      : format === 'codex'
        ? `[mcp_servers.aiterDbReadonly]\ncommand = ${JSON.stringify(binPath)}\nargs = ${JSON.stringify(mcpArgs)}`
        : JSON.stringify(
            {
              mcpServers: {
                aiterDbReadonly: {
                  command: binPath,
                  args: mcpArgs,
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
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl
              value={format}
              onChange={setFormat}
              ariaLabel={t('db.mcpTitle')}
              options={[
                { id: 'claude', label: 'Claude CLI' },
                { id: 'codex', label: 'Codex (TOML)' },
                { id: 'json', label: 'JSON' },
              ]}
            />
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
          <div className="truncate font-mono text-[10.5px] text-muted">{binPath}</div>
          <pre className="overflow-x-auto rounded-skin-sm border border-subtle bg-terminal/70 p-2.5 font-mono text-[11px] text-primary">
            {snippet}
          </pre>
        </div>
      </div>
    </ModalShell>
  );
}
