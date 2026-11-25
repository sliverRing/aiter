import { useMemo, useState } from 'react';

import { useI18n } from '@/core/i18n';
import { clipboardWriteText } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { collectLeafPaneIds, useTerminalStore } from '@/features/terminal';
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

  const tabs = useTerminalStore((s) => s.tabs);
  const activeTabId = useTerminalStore((s) => s.activeTabId);
  const panes = useTerminalStore((s) => s.panes);
  const injectDraftToTarget = useTerminalStore((s) => s.injectDraftToTarget);
  const countActiveTabBroadcastTargets = useTerminalStore((s) => s.countActiveTabBroadcastTargets);
  const showToast = useToastStore((s) => s.showToast);

  const runningPanes = useMemo(() => {
    const active = tabs.find((tab) => tab.id === activeTabId);
    if (!active) return [];
    return collectLeafPaneIds(active.root)
      .map((id, idx) => {
        const p = panes[id];
        if (!p || p.mode !== 'terminal') return null;
        return { id, index: idx + 1, title: p.title, focused: id === active.focusedPaneId };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
  }, [tabs, activeTabId, panes]);

  const sendTo = async (target: 'active' | 'all' | string) => {
    setOpen(false);
    const payload = buildPayload();
    if (!payload.trim()) return;
    const count = injectDraftToTarget(target, payload);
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
        type="button"
        onClick={() => setOpen((v) => !v)}
        data-tooltip={label}
        className="inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-skin-sm border border-subtle bg-surface/65 px-2 text-[11px] font-medium text-accent-alt transition-colors hover:border-strong hover:bg-hover"
      >
        <SkinIcon name="send-to-terminal" size={14} packId={packId} />
        {!compact ? <span className="truncate">{label}</span> : null}
      </button>

      {open ? (
        <div
          onMouseLeave={() => setOpen(false)}
          className="glass-surface skin-modal absolute right-0 top-[28px] z-50 min-w-[200px] rounded-skin-sm border border-strong p-1 shadow-lg"
        >
          <button
            type="button"
            onClick={() => void sendTo('active')}
            className="flex w-full cursor-pointer items-center justify-between rounded-[4px] px-2 py-1 text-left text-[11px] text-primary hover:bg-hover"
          >
            <span>{t('db.feedTargetActive')}</span>
          </button>
          {runningPanes.map((pane) => (
            <button
              key={pane.id}
              type="button"
              onClick={() => void sendTo(pane.id)}
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[4px] px-2 py-1 text-left text-[11px] text-secondary hover:bg-hover hover:text-primary"
            >
              <span className="truncate">
                [{pane.index}] {pane.title}
              </span>
            </button>
          ))}
          <button
            type="button"
            onClick={() => void sendTo('all')}
            className="mt-0.5 flex w-full cursor-pointer items-center justify-between border-t border-subtle rounded-[4px] px-2 pt-1.5 pb-1 text-left text-[11px] text-accent-alt hover:bg-hover"
          >
            <span>{t('db.feedTargetAll')}</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
