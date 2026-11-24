import type { DragEvent } from 'react';

import type { GitFileStatus } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { SkinIcon } from '@/design-system/icons';
import { useSkinStore } from '@/skins';
import {
  GIT_STATUS_BADGE,
  GIT_STATUS_LABEL_KEY,
  buildSortedGitChanges,
  gitStatusToneClass,
} from './gitTreeHelpers';

export interface GitChangesListProps {
  projectRoot: string;
  entries: Record<string, GitFileStatus>;
  pulseMap: Record<string, number>;
  filterQuery: string;
  selectedPath: string | null;
  onSelectChange: (relPath: string) => void;
  onOpenCode: (relPath: string) => void;
  onSendToTerminal: (relPath: string) => void;
  onDiscard: (relPath: string, status: GitFileStatus) => void;
}

export function GitChangesList({
  projectRoot,
  entries,
  pulseMap,
  filterQuery,
  selectedPath,
  onSelectChange,
  onOpenCode,
  onSendToTerminal,
  onDiscard,
}: GitChangesListProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const now = Date.now();
  const items = buildSortedGitChanges(entries, pulseMap, now, filterQuery);

  if (items.length === 0) {
    return (
      <div className="px-3 py-6 text-center text-[11px] text-muted">
        {filterQuery.trim()
          ? t('sidebar.emptyFilter', { query: filterQuery.trim() })
          : t('sidebar.changesEmpty')}
      </div>
    );
  }

  const handleDragStart = (e: DragEvent<HTMLDivElement>, relPath: string) => {
    const absPath = `${projectRoot}/${relPath}`;
    e.dataTransfer.setData('application/x-aicli-path', JSON.stringify({ relPath, absPath }));
    e.dataTransfer.effectAllowed = 'copy';
  };

  return (
    <div className="space-y-0.5 px-1.5 py-0.5">
      {items.map((item) => {
        const selected = selectedPath === item.relPath;
        return (
          <div
            key={item.relPath}
            draggable
            onDragStart={(e) => handleDragStart(e, item.relPath)}
            className={[
              'skin-tree-row group flex h-[30px] items-center gap-1.5 rounded-skin-sm pr-1.5 pl-2 text-[12px] select-none',
              selected
                ? 'bg-active text-primary'
                : 'text-secondary hover:bg-hover hover:text-primary',
            ].join(' ')}
          >
            <button
              type="button"
              onClick={() => onSelectChange(item.relPath)}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
              title={item.relPath}
            >
              <SkinIcon
                name="view-diff"
                size={14}
                packId={packId}
                className="shrink-0 text-muted"
              />
              <span className="truncate font-medium text-primary">{item.fileName}</span>
              {item.dirPath ? (
                <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-muted">
                  {item.dirPath}
                </span>
              ) : null}
            </button>

            <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
              <button
                type="button"
                aria-label={t('sidebar.menu.sendToTerminal')}
                title={t('sidebar.menu.sendToTerminal')}
                onClick={() => onSendToTerminal(item.relPath)}
                className="cursor-pointer rounded-[4px] p-0.5 text-muted hover:bg-hover hover:text-primary"
              >
                <SkinIcon name="send-to-terminal" size={14} packId={packId} />
              </button>
              <button
                type="button"
                aria-label={t('peek.viewCodeAria')}
                title={t('peek.viewCodeAria')}
                onClick={() => onOpenCode(item.relPath)}
                className="cursor-pointer rounded-[4px] p-0.5 text-muted hover:bg-hover hover:text-primary"
              >
                <SkinIcon name="view-code" size={14} packId={packId} />
              </button>
              <button
                type="button"
                aria-label={t('peek.discardAria')}
                title={t('peek.discardAria')}
                onClick={() => onDiscard(item.relPath, item.status)}
                className="cursor-pointer rounded-[4px] p-0.5 text-muted hover:bg-hover hover:text-status-deleted"
              >
                <SkinIcon name="discard" size={14} packId={packId} />
              </button>
            </div>

            {item.pulsing ? (
              <span className="fs-pulse-dot h-1.5 w-1.5 shrink-0 rounded-full" />
            ) : null}

            <span
              title={t(GIT_STATUS_LABEL_KEY[item.status])}
              className={[
                'w-[14px] shrink-0 text-right font-mono text-[10px] font-semibold',
                gitStatusToneClass(item.status),
              ].join(' ')}
            >
              {GIT_STATUS_BADGE[item.status]}
            </span>
          </div>
        );
      })}
    </div>
  );
}
