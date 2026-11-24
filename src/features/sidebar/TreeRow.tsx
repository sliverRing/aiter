import { type DragEvent, type MouseEvent, useEffect, useRef, useState } from 'react';

import type { DirEntryNode, GitFileStatus } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { FileTypeIcon, SkinIcon } from '@/design-system/icons';
import { useSkinStore } from '@/skins';
import { GIT_STATUS_BADGE, GIT_STATUS_LABEL_KEY, gitStatusToneClass } from './gitTreeHelpers';
import type { FlatTreeRow } from './store';

export interface TreeRowProps {
  row: FlatTreeRow;
  projectRoot: string;
  selected: boolean;
  isRenaming: boolean;
  gitStatus?: GitFileStatus | undefined;
  pulsing?: boolean | undefined;
  onSelect: (node: DirEntryNode) => void;
  onContextMenu: (e: MouseEvent<HTMLButtonElement>, node: DirEntryNode) => void;
  onSubmitRename: (newName: string) => void;
  onCancelRename: () => void;
}

export function TreeRow({
  row,
  projectRoot,
  selected,
  isRenaming,
  gitStatus,
  pulsing = false,
  onSelect,
  onContextMenu,
  onSubmitRename,
  onCancelRename,
}: TreeRowProps) {
  const { t } = useI18n();
  const { node, depth, expanded } = row;
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const [draftName, setDraftName] = useState(node.name);
  const renameRef = useRef<HTMLInputElement | null>(null);
  const renameSettledRef = useRef(false);
  const indentPx = 8 + depth * 12;

  useEffect(() => {
    if (!isRenaming) return;
    renameSettledRef.current = false;
    setDraftName(node.name);
    requestAnimationFrame(() => {
      const el = renameRef.current;
      if (!el) return;
      el.focus();
      const dot = node.isDir ? -1 : node.name.lastIndexOf('.');
      el.setSelectionRange(0, dot > 0 ? dot : node.name.length);
    });
  }, [isRenaming, node.name, node.isDir]);

  if (isRenaming) {
    const submitRenameOnce = () => {
      if (renameSettledRef.current) return;
      renameSettledRef.current = true;
      onSubmitRename(draftName);
    };
    const cancelRenameOnce = () => {
      if (renameSettledRef.current) return;
      renameSettledRef.current = true;
      onCancelRename();
    };
    return (
      <div
        className="flex h-tree-row w-full items-center gap-1.5 pr-2"
        style={{ paddingLeft: `${indentPx}px` }}
      >
        {node.isDir ? (
          <SkinIcon
            name={expanded ? 'folder-open' : 'folder-closed'}
            size={14}
            packId={packId}
            className="shrink-0 text-accent-alt"
          />
        ) : (
          <FileTypeIcon fileName={node.name} size={14} />
        )}
        <input
          ref={renameRef}
          type="text"
          value={draftName}
          onChange={(e) => setDraftName(e.target.value)}
          onBlur={submitRenameOnce}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              submitRenameOnce();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              cancelRenameOnce();
            }
          }}
          className="skin-input h-[22px] min-w-0 flex-1 border-strong px-1.5 text-[12px] text-primary outline-none"
        />
      </div>
    );
  }

  const handleDragStart = (e: DragEvent<HTMLButtonElement>) => {
    const absPath = `${projectRoot}/${node.relPath}`;
    e.dataTransfer.setData(
      'application/x-aiter-path',
      JSON.stringify({ relPath: node.relPath, absPath }),
    );
    e.dataTransfer.effectAllowed = 'copy';
  };

  return (
    <div className="px-1.5">
      <button
        type="button"
        draggable
        data-selected={selected ? 'true' : 'false'}
        onDragStart={handleDragStart}
        onClick={() => onSelect(node)}
        onContextMenu={(e) => onContextMenu(e, node)}
        style={{ paddingLeft: `${indentPx}px` }}
        className={[
          'skin-tree-row flex h-tree-row w-full cursor-pointer items-center gap-1.5 rounded-skin-sm pr-2 text-left text-[12px] select-none',
          selected ? 'bg-active text-primary' : 'text-secondary hover:bg-hover hover:text-primary',
          node.isIgnored ? 'opacity-60 hover:opacity-90' : '',
        ].join(' ')}
      >
        <span className="inline-flex w-[14px] shrink-0 items-center justify-center text-muted">
          {node.isDir ? (
            <SkinIcon
              name="chevron-right"
              size={14}
              packId={packId}
              className={[
                'transition-transform duration-150',
                expanded ? 'rotate-90' : 'rotate-0',
              ].join(' ')}
            />
          ) : null}
        </span>
        {node.isDir ? (
          <SkinIcon
            name={expanded ? 'folder-open' : 'folder-closed'}
            size={14}
            packId={packId}
            className="shrink-0 text-accent-alt"
          />
        ) : (
          <FileTypeIcon fileName={node.name} size={14} />
        )}
        <span className="min-w-0 flex-1 truncate">{node.name}</span>
        {pulsing ? <span className="fs-pulse-dot h-1.5 w-1.5 shrink-0 rounded-full" /> : null}
        {gitStatus ? (
          node.isDir ? (
            <span
              data-tooltip={t(GIT_STATUS_LABEL_KEY[gitStatus])}
              className={[
                'h-1.5 w-1.5 shrink-0 rounded-full bg-current',
                gitStatusToneClass(gitStatus),
              ].join(' ')}
            />
          ) : (
            <span
              data-tooltip={t(GIT_STATUS_LABEL_KEY[gitStatus])}
              className={[
                'shrink-0 font-mono text-[10px] font-semibold',
                gitStatusToneClass(gitStatus),
              ].join(' ')}
            >
              {GIT_STATUS_BADGE[gitStatus]}
            </span>
          )
        ) : null}
      </button>
    </div>
  );
}
