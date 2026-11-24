import { useEffect, useState } from 'react';

import { useI18n } from '@/core/i18n';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { SkinIcon } from '@/design-system/icons';
import { Keycap } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import type { PeekSelection } from './store';

export interface FeedTargetPane {
  id: string;
  index: number;
  title: string;
  focused: boolean;
}

export interface SelectionFeedCapsuleProps {
  selection: PeekSelection;
  panes: FeedTargetPane[];
  onSendLineRef: (target: 'active' | 'all' | string) => void;
  onSendSnippet: (target: 'active' | 'all' | string) => void;
}

export function SelectionFeedCapsule({
  selection,
  panes,
  onSendLineRef,
  onSendSnippet,
}: SelectionFeedCapsuleProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const [target, setTarget] = useState<'active' | 'all' | string>('active');

  useEffect(() => {
    if (target !== 'active' && target !== 'all' && !panes.some((p) => p.id === target)) {
      setTarget('active');
    }
  }, [panes, target]);

  const rangeLabel =
    selection.startLine === selection.endLine
      ? `L${selection.startLine}`
      : `L${selection.startLine}-${selection.endLine}`;

  return (
    <div
      style={{ top: `${selection.top}px`, left: `${selection.left}px` }}
      onMouseDown={(e) => e.preventDefault()}
      className="glass-surface modal-enter absolute z-30 flex flex-wrap items-center gap-1.5 rounded-skin-md px-2 py-1 text-[11px] select-none"
    >
      <span className="rounded-[4px] bg-terminal/80 px-1.5 py-0.5 font-mono text-[10px] text-accent-alt tabular-nums-strict">
        {rangeLabel}
      </span>

      <div className="flex items-center gap-0.5 rounded-skin-sm bg-terminal/55 p-0.5">
        {panes.length > 0 ? (
          panes.map((pane) => {
            const active = target === pane.id || (target === 'active' && pane.focused);
            return (
              <button
                key={pane.id}
                type="button"
                onClick={() => setTarget(pane.id)}
                title={pane.title}
                className={[
                  'inline-flex h-[20px] cursor-pointer items-center gap-1 rounded-[4px] px-1.5 text-[10px] font-medium transition-colors',
                  active ? 'bg-active text-primary' : 'text-muted hover:text-primary',
                ].join(' ')}
              >
                <span className="font-mono tabular-nums-strict">{pane.index}</span>
                {panes.length <= 3 ? (
                  <span className="max-w-[54px] truncate">{pane.title}</span>
                ) : null}
              </button>
            );
          })
        ) : (
          <button
            type="button"
            onClick={() => setTarget('active')}
            className={[
              'inline-flex h-[20px] cursor-pointer items-center rounded-[4px] px-1.5 text-[10px] font-medium transition-colors',
              target === 'active' ? 'bg-active text-primary' : 'text-muted hover:text-primary',
            ].join(' ')}
          >
            {t('peek.targetActive')}
          </button>
        )}

        {panes.length > 1 || panes.length === 0 ? (
          <button
            type="button"
            onClick={() => setTarget('all')}
            className={[
              'inline-flex h-[20px] cursor-pointer items-center gap-1 rounded-[4px] px-1.5 text-[10px] font-medium transition-colors',
              target === 'all' ? 'bg-active text-accent-alt' : 'text-muted hover:text-primary',
            ].join(' ')}
          >
            <SkinIcon name="broadcast" size={14} packId={packId} />
            <span>{t('peek.targetAll')}</span>
          </button>
        ) : null}
      </div>

      <button
        type="button"
        onClick={() => onSendLineRef(target)}
        className="inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-skin-sm bg-surface/80 px-2 text-[11px] font-medium text-primary hover:bg-active"
      >
        <SkinIcon name="send-to-terminal" size={14} packId={packId} className="text-accent-alt" />
        <span>{t('peek.sendLineRefButton')}</span>
        <Keycap keys={getShortcutKeycaps('peek.sendLineRef')} />
      </button>

      <button
        type="button"
        onClick={() => onSendSnippet(target)}
        className="inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-skin-sm bg-surface/80 px-2 text-[11px] font-medium text-primary hover:bg-active"
      >
        <SkinIcon name="snippet" size={14} packId={packId} className="text-accent-alt" />
        <span>{t('peek.sendSnippetButton')}</span>
        <Keycap keys={getShortcutKeycaps('peek.sendSnippet')} />
      </button>
    </div>
  );
}
