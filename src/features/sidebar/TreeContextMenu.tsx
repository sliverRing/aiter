import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type { DirEntryNode } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { getRevealInOsKey, getTrashInOsKey } from '@/core/shortcuts/registry';
import { type SemanticIconId, SkinIcon } from '@/design-system/icons';
import { clampPopoverCoords, pushEscapeLayer, usePresence } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';

export function clampContextMenuPos(
  x: number,
  y: number,
  width: number,
  height: number,
  viewportW: number,
  viewportH: number,
  margin = 8,
): { x: number; y: number } {
  const maxX = Math.max(margin, viewportW - width - margin);
  const maxY = Math.max(margin, viewportH - height - margin);
  void clampPopoverCoords;
  return {
    x: Math.max(margin, Math.min(x, maxX)),
    y: Math.max(margin, Math.min(y, maxY)),
  };
}

export interface ContextMenuState {
  x: number;
  y: number;
  node: DirEntryNode;
}

export type ContextMenuAction =
  | 'open-peek'
  | 'view-diff'
  | 'sftp-download'
  | 'cd-terminal'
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
  isRemoteSftp?: boolean | undefined;
  onClose: () => void;
  onAction: (action: ContextMenuAction, node: DirEntryNode) => void;
}

export function TreeContextMenu({
  menu,
  hasGitChange,
  isRemoteSftp = false,
  onClose,
  onAction,
}: TreeContextMenuProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const menuId = useId();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const lastMenuRef = useRef<ContextMenuState | null>(null);
  if (menu) lastMenuRef.current = menu;
  const activeMenu = menu ?? lastMenuRef.current;
  const { mounted, phase } = usePresence(Boolean(menu), 140);
  const [pos, setPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  useLayoutEffect(() => {
    if (!menu) return;
    const el = menuRef.current;
    const width = el?.offsetWidth || 196;
    const height = el?.offsetHeight || 280;
    setPos(
      clampContextMenuPos(menu.x, menu.y, width, height, window.innerWidth, window.innerHeight),
    );
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose();
    };
    const onScroll = (e: Event) => {
      const target = e.target;
      if (target instanceof Node && menuRef.current?.contains(target)) return;
      if (
        target instanceof Element &&
        (target.classList.contains('xterm-viewport') ||
          target.closest('[data-focus-scope="terminal"], .glass-peek-panel'))
      ) {
        return;
      }
      onClose();
    };
    const onBlur = () => onCloseRef.current();
    const releaseEscape = pushEscapeLayer(menuId, () => onCloseRef.current(), 'popover');
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('blur', onBlur);
    return () => {
      releaseEscape();
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [menu, menuId, onClose]);

  if (!mounted || !activeMenu) return null;

  type MenuItem = {
    id: ContextMenuAction;
    label: string;
    icon: SemanticIconId;
    danger?: boolean;
  };

  const groups: MenuItem[][] = [
    ...(!activeMenu.node.isDir
      ? [
          [
            {
              id: 'open-peek' as const,
              label: t('sidebar.menu.openPeek'),
              icon: 'view-code' as const,
            },
            ...(!isRemoteSftp && hasGitChange
              ? [
                  {
                    id: 'view-diff' as const,
                    label: t('sidebar.menu.viewDiff'),
                    icon: 'view-diff' as const,
                  },
                ]
              : []),
            ...(isRemoteSftp
              ? [
                  {
                    id: 'sftp-download' as const,
                    label: t('sftp.downloadAction'),
                    icon: 'scroll-bottom' as const,
                  },
                ]
              : []),
          ],
        ]
      : []),
    [
      ...(activeMenu.node.isDir
        ? [
            {
              id: 'cd-terminal' as const,
              label: t('sidebar.menu.cdInTerminal'),
              icon: 'cli-shell' as const,
            },
          ]
        : []),
      { id: 'send-terminal', label: t('sidebar.menu.sendToTerminal'), icon: 'send-to-terminal' },
      { id: 'copy-rel', label: t('sidebar.menu.copyRelPath'), icon: 'copy-path' },
      { id: 'copy-abs', label: t('sidebar.menu.copyAbsPath'), icon: 'copy-path' },
    ],
    [
      { id: 'new-file', label: t('sidebar.menu.newFile'), icon: 'file-new' },
      { id: 'new-folder', label: t('sidebar.menu.newFolder'), icon: 'folder-new' },
      { id: 'rename', label: t('sidebar.menu.rename'), icon: 'file-config' },
      ...(!isRemoteSftp
        ? [
            {
              id: 'reveal' as const,
              label: t(getRevealInOsKey()),
              icon: 'reveal-os' as const,
            },
          ]
        : []),
    ],
    [
      ...(!isRemoteSftp && hasGitChange && !activeMenu.node.isDir
        ? [
            {
              id: 'discard' as const,
              label: t('sidebar.menu.discard'),
              icon: 'discard' as const,
              danger: true,
            },
          ]
        : []),
      { id: 'trash', label: t(getTrashInOsKey()), icon: 'trash', danger: true },
    ],
  ];

  const menuNode = (
    <div
      ref={menuRef}
      data-phase={phase}
      style={{ top: pos.y, left: pos.x }}
      className="context-menu-pop glass-surface fixed z-[var(--z-popover)] min-w-[188px] rounded-skin-md p-1 text-[12px]"
    >
      {groups.map((group, groupIdx) => (
        <div key={group[0]?.id ?? groupIdx}>
          {groupIdx > 0 ? <div className="my-1 h-[1px] bg-subtle" /> : null}
          {group.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onAction(item.id, activeMenu.node);
                onClose();
              }}
              className={[
                'skin-list-item flex h-[26px] w-full cursor-pointer items-center gap-2 rounded-skin-sm px-2 text-left',
                item.danger ? 'text-status-deleted' : 'text-primary',
              ].join(' ')}
            >
              <SkinIcon name={item.icon} size={14} packId={packId} className="shrink-0" />
              <span className="whitespace-nowrap">{item.label}</span>
            </button>
          ))}
        </div>
      ))}
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(menuNode, document.body) : menuNode;
}
