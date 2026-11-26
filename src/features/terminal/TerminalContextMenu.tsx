import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { useI18n } from '@/core/i18n';
import { type SemanticIconId, SkinIcon } from '@/design-system/icons';
import { usePresence } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';

export interface TerminalContextMenuState {
  x: number;
  y: number;
}

export type TerminalContextAction =
  | 'copy'
  | 'paste'
  | 'select-all'
  | 'find'
  | 'copy-last-output'
  | 'clear'
  | 'export'
  | 'rename-pane'
  | 'split-right'
  | 'split-down'
  | 'toggle-zoom'
  | 'resume'
  | 'restart'
  | 'close';

export interface TerminalContextMenuProps {
  menu: TerminalContextMenuState | null;
  hasSelection: boolean;
  hasLastOutput: boolean;
  canZoom: boolean;
  isZoomed: boolean;
  canRename?: boolean | undefined;
  canSplit?: boolean | undefined;
  canSplitRight?: boolean | undefined;
  canSplitDown?: boolean | undefined;
  canResume?: boolean | undefined;
  canClose: boolean;
  onClose: () => void;
  onAction: (action: TerminalContextAction) => void;
}

export function TerminalContextMenu({
  menu,
  hasSelection,
  hasLastOutput,
  canZoom,
  isZoomed,
  canRename = true,
  canSplit = true,
  canSplitRight = canSplit,
  canSplitDown = canSplit,
  canResume = false,
  canClose,
  onClose,
  onAction,
}: TerminalContextMenuProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const lastMenuRef = useRef<TerminalContextMenuState | null>(null);
  if (menu) lastMenuRef.current = menu;
  const activeMenu = menu ?? lastMenuRef.current;
  const { mounted, phase } = usePresence(Boolean(menu), 140);
  const [pos, setPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  useLayoutEffect(() => {
    if (!menu) return;
    const el = menuRef.current;
    const width = el?.offsetWidth || 204;
    const height = el?.offsetHeight || 340;
    const maxX = Math.max(8, window.innerWidth - width - 8);
    const maxY = Math.max(8, window.innerHeight - height - 8);
    setPos({
      x: Math.max(8, Math.min(menu.x, maxX)),
      y: Math.max(8, Math.min(menu.y, maxY)),
    });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose();
    };
    const onBlur = () => onClose();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [menu, onClose]);

  if (!mounted || !activeMenu) return null;

  type MenuItem = {
    id: TerminalContextAction;
    label: string;
    icon: SemanticIconId;
    disabled?: boolean;
    danger?: boolean;
  };

  const groups: MenuItem[][] = [
    [
      { id: 'copy', label: t('terminal.menu.copy'), icon: 'copy-path', disabled: !hasSelection },
      { id: 'paste', label: t('terminal.menu.paste'), icon: 'draft-box' },
      { id: 'select-all', label: t('terminal.menu.selectAll'), icon: 'view-code' },
    ],
    [
      { id: 'find', label: t('terminal.menu.find'), icon: 'search' },
      {
        id: 'copy-last-output',
        label: t('terminal.menu.copyLastOutput'),
        icon: 'snippet',
        disabled: !hasLastOutput,
      },
      { id: 'clear', label: t('terminal.menu.clear'), icon: 'trash' },
      { id: 'export', label: t('terminal.menu.export'), icon: 'save' },
    ],
    [
      ...(canRename
        ? [
            {
              id: 'rename-pane' as const,
              label: t('terminal.menu.rename'),
              icon: 'draft-box' as const,
            },
          ]
        : []),
      ...(canSplit
        ? [
            {
              id: 'split-right' as const,
              label: t('terminal.menu.splitRight'),
              icon: 'split-horizontal' as const,
              disabled: !canSplitRight,
            },
            {
              id: 'split-down' as const,
              label: t('terminal.menu.splitDown'),
              icon: 'split-vertical' as const,
              disabled: !canSplitDown,
            },
          ]
        : []),
      ...(canZoom || canSplit
        ? [
            {
              id: 'toggle-zoom' as const,
              label: isZoomed ? t('terminal.menu.unzoom') : t('terminal.menu.zoom'),
              icon: isZoomed ? ('pane-unzoom' as const) : ('pane-zoom' as const),
              disabled: !canZoom,
            },
          ]
        : []),
      ...(canResume
        ? [
            {
              id: 'resume' as const,
              label: t('terminal.menu.resume'),
              icon: 'resume-session' as const,
            },
          ]
        : []),
      { id: 'restart', label: t('terminal.menu.restart'), icon: 'resume-session' },
      ...(canClose
        ? [
            {
              id: 'close' as const,
              label: t('terminal.menu.close'),
              icon: 'close' as const,
              danger: true,
            },
          ]
        : []),
    ],
  ];

  const menuNode = (
    <div
      ref={menuRef}
      data-phase={phase}
      style={{ top: pos.y, left: pos.x }}
      className="context-menu-pop glass-surface fixed z-[var(--z-popover)] min-w-[200px] rounded-skin-md p-1 text-[12px]"
    >
      {groups.map((group, groupIdx) => (
        <div key={group[0]?.id ?? groupIdx}>
          {groupIdx > 0 ? <div className="my-1 h-[1px] bg-subtle" /> : null}
          {group.map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={item.disabled}
              onClick={() => {
                if (item.disabled) return;
                onAction(item.id);
                onClose();
              }}
              className={[
                'skin-list-item flex h-[26px] w-full items-center gap-2 rounded-skin-sm px-2 text-left',
                item.disabled
                  ? 'cursor-not-allowed opacity-40 text-muted'
                  : item.danger
                    ? 'cursor-pointer text-status-deleted'
                    : 'cursor-pointer text-primary',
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
