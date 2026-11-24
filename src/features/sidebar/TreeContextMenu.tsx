import { useEffect, useRef } from 'react';

import type { DirEntryNode } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { type SemanticIconId, SkinIcon } from '@/design-system/icons';
import { usePresence } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';

export interface ContextMenuState {
  x: number;
  y: number;
  node: DirEntryNode;
}

export type ContextMenuAction =
  | 'open-peek'
  | 'view-diff'
  | 'new-file'
  | 'new-folder'
  | 'rename'
  | 'trash'
  | 'discard'
  | 'reveal'
  | 'copy-rel'
  | 'copy-abs'
  | 'send-terminal';

export interface TreeContextMenuProps {
  menu: ContextMenuState | null;
  hasGitChange: boolean;
  onClose: () => void;
  onAction: (action: ContextMenuAction, node: DirEntryNode) => void;
}

export function TreeContextMenu({ menu, hasGitChange, onClose, onAction }: TreeContextMenuProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const lastMenuRef = useRef<ContextMenuState | null>(null);
  if (menu) lastMenuRef.current = menu;
  const activeMenu = menu ?? lastMenuRef.current;
  const { mounted, phase } = usePresence(Boolean(menu), 140);

  useEffect(() => {
    if (!menu) return;
    const dismiss = () => onClose();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('click', dismiss);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', dismiss);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu, onClose]);

  if (!mounted || !activeMenu) return null;

  const items: Array<{
    id: ContextMenuAction;
    label: string;
    icon: SemanticIconId;
    danger?: boolean;
  }> = [
    ...(!activeMenu.node.isDir
      ? [
          {
            id: 'open-peek' as const,
            label: t('sidebar.menu.openPeek'),
            icon: 'view-code' as const,
          },
          ...(hasGitChange
            ? [
                {
                  id: 'view-diff' as const,
                  label: t('sidebar.menu.viewDiff'),
                  icon: 'view-diff' as const,
                },
              ]
            : []),
        ]
      : []),
    { id: 'send-terminal', label: t('sidebar.menu.sendToTerminal'), icon: 'send-to-terminal' },
    { id: 'copy-rel', label: t('sidebar.menu.copyRelPath'), icon: 'copy-path' },
    { id: 'copy-abs', label: t('sidebar.menu.copyAbsPath'), icon: 'copy-path' },
    { id: 'new-file', label: t('sidebar.menu.newFile'), icon: 'file-new' },
    { id: 'new-folder', label: t('sidebar.menu.newFolder'), icon: 'folder-new' },
    { id: 'rename', label: t('sidebar.menu.rename'), icon: 'file-config' },
    { id: 'reveal', label: t('sidebar.menu.revealOs'), icon: 'reveal-os' },
    ...(hasGitChange && !activeMenu.node.isDir
      ? [
          {
            id: 'discard' as const,
            label: t('sidebar.menu.discard'),
            icon: 'discard' as const,
            danger: true,
          },
        ]
      : []),
    { id: 'trash', label: t('sidebar.menu.trash'), icon: 'trash', danger: true },
  ];

  return (
    <div
      data-phase={phase}
      style={{ top: activeMenu.y, left: activeMenu.x }}
      className="context-menu-pop glass-surface fixed z-50 min-w-[188px] rounded-skin-md p-1 text-[12px]"
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          onClick={() => {
            onAction(item.id, activeMenu.node);
            onClose();
          }}
          className={[
            'flex h-[26px] w-full cursor-pointer items-center gap-2 rounded-skin-sm px-2 text-left transition-colors hover:bg-hover',
            item.danger ? 'text-status-deleted' : 'text-primary',
          ].join(' ')}
        >
          <SkinIcon name={item.icon} size={14} packId={packId} />
          <span>{item.label}</span>
        </button>
      ))}
    </div>
  );
}
