import { useMemo, useRef, useState } from 'react';

import { useI18n } from '@/core/i18n';
import { clipboardWriteText } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { FloatingMenu } from '@/design-system/primitives';
import { collectLeafPaneIds, useDraftStore, useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';

export interface DbFeedMenuProps {
  label: string;
  buildPayload: () => string;
  compact?: boolean | undefined;
}

export function DbFeedMenu({ label, buildPayload, compact = false }: DbFeedMenuProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);

  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const dbTerminalOpen = useWorkspaceStore((s) => s.dbTerminalOpen);
  const setDbTerminalOpen = useWorkspaceStore((s) => s.setDbTerminalOpen);
  const terminalHiddenInDb = workspaceKind === 'database-workbench' && !dbTerminalOpen;

  const runningKey = useTerminalStore((s) => {
    const active = s.tabs.find((tab) => tab.id === s.activeTabId);
    if (!active) return '';
    return collectLeafPaneIds(active.root)
      .map((id, idx) => {
        const p = s.panes[id];
        if (!p || p.mode !== 'terminal') return '';
        return `${id}\0${idx + 1}\0${p.title}\0${id === active.focusedPaneId ? '1' : '0'}`;
      })
      .filter(Boolean)
      .join('\n');
  });
  const injectDraftToTarget = useTerminalStore((s) => s.injectDraftToTarget);
  const countActiveTabBroadcastTargets = useTerminalStore((s) => s.countActiveTabBroadcastTargets);
  const showToast = useToastStore((s) => s.showToast);

  const runningPanes = useMemo(() => {
    if (!runningKey) return [];
    return runningKey.split('\n').map((row) => {
      const [id = '', indexStr = '1', title = '', focusedStr = '0'] = row.split('\0');
      return {
        id,
        index: Number.parseInt(indexStr, 10) || 1,
        title,
        focused: focusedStr === '1',
      };
    });
  }, [runningKey]);

  const sendTo = async (target: 'active' | 'all' | string) => {
    setOpen(false);
    const payload = buildPayload();
    if (!payload.trim()) return;
    const { sent: count, failed } = await injectDraftToTarget(target, payload);
    if (failed.length) return;
    if (count === 0) {
      await clipboardWriteText(payload).catch(() => {});
      showToast(t('db.feedCopiedToast'), 'info');
      return;
    }
    const skipped = target === 'all' ? countActiveTabBroadcastTargets().remoteSshRunning : 0;
    if (skipped > 0) {
      showToast(t('draft.broadcastSkippedRemoteToast', { count, skipped }), 'info');
    } else {
      showToast(t('db.feedSentToast', { count }), 'info');
    }
    window.dispatchEvent(new Event('aiter:focus-terminal'));
  };

  return (
    <div className="relative inline-flex">
      <button
        ref={anchorRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        data-tooltip={label}
        className="inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-skin-sm border border-subtle bg-surface/65 px-2 text-[11px] font-medium text-accent-alt transition-colors hover:border-strong hover:bg-hover"
      >
        <SkinIcon name="send-to-terminal" size={14} packId={packId} />
        {!compact ? <span className="truncate">{label}</span> : null}
      </button>

      <FloatingMenu
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchorRef}
        align="end"
        minWidth={200}
      >
        {terminalHiddenInDb ? (
          <>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                const payload = buildPayload();
                if (!payload.trim()) return;
                setDbTerminalOpen(true);
                useDraftStore.getState().openDraft(payload);
              }}
              className="flex w-full cursor-pointer items-center justify-between rounded-skin-sm px-2 py-1 text-left text-[11px] text-accent-alt hover:bg-hover"
            >
              <span>{t('db.feedOpenTerminalAndInject')}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                const payload = buildPayload();
                if (!payload.trim()) return;
                void clipboardWriteText(payload).catch(() => {});
                showToast(t('db.feedCopiedToast'), 'info');
              }}
              className="mt-0.5 flex w-full cursor-pointer items-center justify-between border-t border-subtle rounded-skin-sm px-2 pt-1.5 pb-1 text-left text-[11px] text-primary hover:bg-hover"
            >
              <span>{t('common.copy')}</span>
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              role="menuitem"
              onClick={() => void sendTo('active')}
              className="flex w-full cursor-pointer items-center justify-between rounded-skin-sm px-2 py-1 text-left text-[11px] text-primary hover:bg-hover"
            >
              <span>{t('db.feedTargetActive')}</span>
            </button>
            {runningPanes.map((pane) => (
              <button
                key={pane.id}
                type="button"
                role="menuitem"
                onClick={() => void sendTo(pane.id)}
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-skin-sm px-2 py-1 text-left text-[11px] text-secondary hover:bg-hover hover:text-primary"
              >
                <span className="truncate">
                  [{pane.index}] {pane.title}
                </span>
              </button>
            ))}
            <button
              type="button"
              role="menuitem"
              onClick={() => void sendTo('all')}
              className="mt-0.5 flex w-full cursor-pointer items-center justify-between border-t border-subtle rounded-skin-sm px-2 pt-1.5 pb-1 text-left text-[11px] text-accent-alt hover:bg-hover"
            >
              <span>{t('db.feedTargetAll')}</span>
            </button>
          </>
        )}
      </FloatingMenu>
    </div>
  );
}
