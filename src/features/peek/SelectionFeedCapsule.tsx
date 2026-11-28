import { useEffect, useState } from 'react';

import { useI18n } from '@/core/i18n';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { SkinIcon } from '@/design-system/icons';
import { Keycap, SegmentedControl } from '@/design-system/primitives';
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
      data-selection-capsule="true"
      style={{ top: `${selection.top}px`, left: `${selection.left}px` }}
      onMouseDown={(e) => e.preventDefault()}
      className="glass-surface modal-enter absolute z-30 flex flex-wrap items-center gap-1.5 rounded-skin-md px-2 py-1 text-[11px] select-none"
    >
      <span className="rounded-[4px] bg-terminal/80 px-1.5 py-0.5 font-mono text-[10px] text-accent-alt tabular-nums-strict">
        {rangeLabel}
      </span>

      <SegmentedControl
        size="xs"
        value={
          target === 'active'
            ? (panes.find((p) => p.focused)?.id ?? panes[0]?.id ?? 'active')
            : target
        }
        onChange={setTarget}
        ariaLabel={t('peek.targetActive')}
        options={[
          ...(panes.length > 0
            ? panes.map((pane) => ({
                id: pane.id,
                title: pane.title,
                label: (
                  <span className="inline-flex items-center gap-1">
                    <span className="font-mono tabular-nums-strict">{pane.index}</span>
                    {panes.length <= 3 ? (
                      <span className="max-w-[54px] truncate">{pane.title}</span>
                    ) : null}
                  </span>
                ),
              }))
            : [{ id: 'active', label: t('peek.targetActive') }]),
          ...(panes.length > 1 || panes.length === 0
            ? [
                {
                  id: 'all',
                  label: (
                    <span className="inline-flex items-center gap-1">
                      <SkinIcon name="broadcast" size={14} packId={packId} />
                      <span>{t('peek.targetAll')}</span>
                    </span>
                  ),
                },
              ]
            : []),
        ]}
      />

      <button
        type="button"
        onClick={() => onSendLineRef(target)}
        className="glass-pill inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-skin-sm px-2 text-[11px] font-medium text-primary"
      >
        <SkinIcon name="send-to-terminal" size={14} packId={packId} className="text-accent-alt" />
        <span>{t('peek.sendLineRefButton')}</span>
        <Keycap keys={getShortcutKeycaps('peek.sendLineRef')} />
      </button>

      <button
        type="button"
        onClick={() => onSendSnippet(target)}
        className="skin-btn-primary inline-flex h-[22px] cursor-pointer items-center gap-1 px-2 text-[11px] font-medium"
      >
        <SkinIcon name="snippet" size={14} packId={packId} />
        <span>{t('peek.sendSnippetButton')}</span>
        <Keycap keys={getShortcutKeycaps('peek.sendSnippet')} />
      </button>
    </div>
  );
}
