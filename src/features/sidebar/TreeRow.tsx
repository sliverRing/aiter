import { type DragEvent, type MouseEvent, useState } from 'react';

import type { DirEntryNode, GitFileStatus } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { type SemanticIconId, SkinIcon } from '@/design-system/icons';
import { useSkinStore } from '@/skins';
import { GIT_STATUS_BADGE, GIT_STATUS_LABEL_KEY, gitStatusToneClass } from './gitTreeHelpers';
import type { FlatTreeRow } from './store';

function resolveFileIcon(node: DirEntryNode, expanded: boolean): SemanticIconId {
  if (node.isDir) return expanded ? 'folder-open' : 'folder-closed';
  const lower = node.name.toLowerCase();
  if (lower.endsWith('.md') || lower.endsWith('.mdx')) return 'file-markdown';
  if (/\.(png|jpg|jpeg|gif|webp|svg|ico)$/.test(lower)) return 'file-image';
  if (/\.(json|toml|ya?ml|ini|env|lock)$/.test(lower) || lower.startsWith('.')) {
    return 'file-config';
  }
  if (/\.(ts|tsx|js|jsx|rs|py|go|css|html|sh|zsh|mjs)$/.test(lower)) {
    return 'file-code';
  }
  return 'file-generic';
}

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
  const indentPx = 8 + depth * 12;

  if (isRenaming) {
    return (
      <div
        className="flex h-tree-row w-full items-center gap-1.5 pr-2"
        style={{ paddingLeft: `${indentPx}px` }}
      >
        <SkinIcon name={resolveFileIcon(node, expanded)} size={14} packId={packId} />
        <input
          type="text"
          // biome-ignore lint/a11y/noAutofocus: inline rename input intentionally claims focus when activated
          autoFocus
          value={draftName}
          onChange={(e) => setDraftName(e.target.value)}
          onBlur={() => onSubmitRename(draftName)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onSubmitRename(draftName);
            if (e.key === 'Escape') onCancelRename();
          }}
          className="h-[22px] min-w-0 flex-1 rounded-[4px] border border-strong bg-surface px-1.5 text-[12px] text-primary outline-none"
        />
      </div>
    );
  }

  const handleDragStart = (e: DragEvent<HTMLButtonElement>) => {
    const absPath = `${projectRoot}/${node.relPath}`;
    e.dataTransfer.setData(
      'application/x-aicli-path',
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
          node.isIgnored ? 'opacity-50' : '',
        ].join(' ')}
      >
        <span className="inline-flex w-[14px] shrink-0 items-center justify-center text-muted">
          {node.isDir ? (
            <SkinIcon
              name={expanded ? 'chevron-down' : 'chevron-right'}
              size={14}
              packId={packId}
            />
          ) : null}
        </span>
        <SkinIcon
          name={resolveFileIcon(node, expanded)}
          size={14}
          packId={packId}
          className={node.isDir ? 'shrink-0 text-accent-alt' : 'shrink-0 text-secondary'}
        />
        <span className="min-w-0 flex-1 truncate">{node.name}</span>
        {pulsing ? <span className="fs-pulse-dot h-1.5 w-1.5 shrink-0 rounded-full" /> : null}
        {gitStatus ? (
          node.isDir ? (
            <span
              title={t(GIT_STATUS_LABEL_KEY[gitStatus])}
              className={[
                'h-1.5 w-1.5 shrink-0 rounded-full bg-current',
                gitStatusToneClass(gitStatus),
              ].join(' ')}
            />
          ) : (
            <span
              title={t(GIT_STATUS_LABEL_KEY[gitStatus])}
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
