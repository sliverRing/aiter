import { type MouseEvent as ReactMouseEvent, useRef, useState } from 'react';

import { useI18n } from '@/core/i18n';
import {
  clipboardReadText,
  clipboardWriteText,
  closeCurrentWindow,
  toggleMaximizeCurrentWindow,
  windowOpenDbWorkbench,
  windowOpenScratch,
  windowOpenSshWorkbench,
} from '@/core/ipc';
import { getShortcutKeycaps, isMacPlatform } from '@/core/shortcuts/registry';
import { SkinBrandEmblem } from '@/design-system/icons';
import { FloatingMenu, Keycap, type PopoverCoords } from '@/design-system/primitives';
import { runPaneEditAction, useTerminalStore } from '@/features/terminal';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { executeAction } from './actionDispatcher';

type TopMenuId = 'file' | 'edit' | 'view' | 'help';

interface MenuItemSpec {
  id: string;
  label: string;
  keycaps?: string[] | undefined;
  checked?: boolean | undefined;
  disabled?: boolean | undefined;
  separatorBefore?: boolean | undefined;
  run: () => void;
}

export interface WindowMenuBarProps {
  hasSidebar?: boolean | undefined;
}

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  if (el.classList.contains('xterm-helper-textarea') || Boolean(el.closest('.xterm'))) {
    return false;
  }
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return true;
  return (el as HTMLElement).isContentEditable || Boolean(el.closest('.cm-content'));
}

function getFocusedPaneId(): string | null {
  const term = useTerminalStore.getState();
  const activeTab = term.tabs.find((tab) => tab.id === term.activeTabId) ?? term.tabs[0];
  return activeTab?.focusedPaneId ?? null;
}

export function WindowMenuBar({ hasSidebar = false }: WindowMenuBarProps) {
  const { t } = useI18n();
  const isMac = isMacPlatform();
  const chromeStyle = useSkinStore((s) => s.activeSkin.meta.chromeStyle);
  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const sidebarCollapsed = useWorkspaceStore((s) => s.sidebarCollapsed);
  const barRef = useRef<HTMLElement | null>(null);
  const [openMenu, setOpenMenu] = useState<{ id: TopMenuId; coords: PopoverCoords } | null>(null);

  if (isMac) return null;

  const isWelcome = workspaceKind === 'welcome';

  const openAtTarget = (id: TopMenuId, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    setOpenMenu({ id, coords: { left: rect.left, top: rect.bottom + 4 } });
  };

  const handleTriggerClick = (id: TopMenuId, e: ReactMouseEvent<HTMLButtonElement>) => {
    if (openMenu?.id === id) {
      setOpenMenu(null);
      return;
    }
    openAtTarget(id, e.currentTarget);
  };

  const handleTriggerHover = (id: TopMenuId, e: ReactMouseEvent<HTMLButtonElement>) => {
    if (!openMenu || openMenu.id === id) return;
    openAtTarget(id, e.currentTarget);
  };

  const runAndClose = (fn: () => void) => {
    setOpenMenu(null);
    fn();
  };

  const menus: Record<TopMenuId, MenuItemSpec[]> = {
    file: [
      {
        id: 'open-project',
        label: t('winMenu.openProject'),
        keycaps: getShortcutKeycaps('workspace.openProject'),
        run: () => void executeAction('workspace.openProject'),
      },
      {
        id: 'new-scratch',
        label: t('winMenu.newScratch'),
        run: () => {
          const ws = useWorkspaceStore.getState();
          if (ws.workspaceKind === 'welcome' && ws.homeDir) {
            ws.enterScratchHome(ws.homeDir);
          } else {
            void windowOpenScratch(null);
          }
        },
      },
      {
        id: 'db-workbench',
        label: t('winMenu.dbWorkbench'),
        run: () => {
          const ws = useWorkspaceStore.getState();
          if (ws.workspaceKind === 'welcome') ws.enterDatabaseWorkbench();
          else void windowOpenDbWorkbench();
        },
      },
      {
        id: 'ssh-workbench',
        label: t('winMenu.sshWorkbench'),
        run: () => {
          const ws = useWorkspaceStore.getState();
          if (ws.workspaceKind === 'welcome') ws.enterSshWorkbench();
          else void windowOpenSshWorkbench(null);
        },
      },
      {
        id: 'close-pane',
        label: t('winMenu.closePane'),
        keycaps: getShortcutKeycaps('terminal.closePane'),
        disabled: isWelcome,
        separatorBefore: true,
        run: () => void executeAction('terminal.closePane'),
      },
      {
        id: 'close-window',
        label: t('winMenu.closeWindow'),
        run: () => void closeCurrentWindow(),
      },
    ],
    edit: [
      {
        id: 'copy',
        label: t('winMenu.copy'),
        run: () => {
          const active = document.activeElement;
          const paneId = !isEditableElement(active) ? getFocusedPaneId() : null;
          if (paneId && runPaneEditAction(paneId, 'copy')) return;
          const sel = window.getSelection()?.toString() ?? '';
          if (sel) {
            void clipboardWriteText(sel);
          } else {
            document.execCommand('copy');
          }
        },
      },
      {
        id: 'paste',
        label: t('winMenu.paste'),
        run: () => {
          const active = document.activeElement;
          const paneId = !isEditableElement(active) ? getFocusedPaneId() : null;
          if (paneId && runPaneEditAction(paneId, 'paste')) return;
          void clipboardReadText().then((text) => {
            if (!text) return;
            if (isEditableElement(active)) {
              document.execCommand('insertText', false, text);
            } else {
              useTerminalStore.getState().sendBracketedTextToActivePane(text);
            }
          });
        },
      },
      {
        id: 'select-all',
        label: t('winMenu.selectAll'),
        run: () => {
          const active = document.activeElement;
          const paneId = !isEditableElement(active) ? getFocusedPaneId() : null;
          if (paneId && runPaneEditAction(paneId, 'select-all')) return;
          document.execCommand('selectAll');
        },
      },
      {
        id: 'find',
        label: t('winMenu.find'),
        keycaps: getShortcutKeycaps('terminal.find'),
        disabled: isWelcome,
        separatorBefore: true,
        run: () => void executeAction('terminal.find'),
      },
    ],
    view: [
      {
        id: 'toggle-sidebar',
        label: t('winMenu.toggleSidebar'),
        keycaps: getShortcutKeycaps('workspace.toggleSidebar'),
        checked: hasSidebar && !sidebarCollapsed,
        disabled: !hasSidebar,
        run: () => void executeAction('workspace.toggleSidebar'),
      },
      {
        id: 'draft-box',
        label: t('winMenu.draftBox'),
        keycaps: getShortcutKeycaps('terminal.draftBox'),
        disabled: isWelcome,
        run: () => void executeAction('terminal.draftBox'),
      },
      {
        id: 'project-search',
        label: t('winMenu.projectSearch'),
        keycaps: getShortcutKeycaps('workspace.projectSearch'),
        disabled: isWelcome,
        run: () => void executeAction('workspace.projectSearch'),
      },
      {
        id: 'history-center',
        label: t('winMenu.historyCenter'),
        keycaps: getShortcutKeycaps('workspace.historyCenter'),
        run: () => void executeAction('workspace.historyCenter'),
      },
      {
        id: 'skin-switcher',
        label: t('winMenu.skinSwitcher'),
        keycaps: getShortcutKeycaps('shell.skinSwitcher'),
        separatorBefore: true,
        run: () => void executeAction('shell.skinSwitcher'),
      },
      {
        id: 'toggle-maximize',
        label: t('winMenu.toggleMaximize'),
        run: () => void toggleMaximizeCurrentWindow(),
      },
    ],
    help: [
      {
        id: 'command-palette',
        label: t('winMenu.commandPalette'),
        keycaps: getShortcutKeycaps('workspace.commandPalette'),
        run: () => void executeAction('workspace.commandPalette'),
      },
      {
        id: 'shortcuts',
        label: t('winMenu.shortcuts'),
        keycaps: getShortcutKeycaps('workspace.shortcutsModal'),
        run: () => void executeAction('workspace.shortcutsModal'),
      },
      {
        id: 'settings',
        label: t('winMenu.settings'),
        keycaps: getShortcutKeycaps('workspace.settings'),
        separatorBefore: true,
        run: () => void executeAction('workspace.settings'),
      },
    ],
  };

  const topBarItems: Array<{ id: TopMenuId; label: string }> = [
    { id: 'file', label: t('winMenu.file') },
    { id: 'edit', label: t('winMenu.edit') },
    { id: 'view', label: t('winMenu.view') },
    { id: 'help', label: t('winMenu.help') },
  ];

  const activeItems = openMenu ? menus[openMenu.id] : [];

  return (
    <nav
      ref={barRef}
      data-tauri-drag-region="false"
      data-win-menubar="true"
      aria-label={t('winMenu.barAria')}
      className="flex h-full shrink-0 items-center gap-0.5 pl-1 pr-1 select-none"
    >
      <span className="mr-1 flex h-[22px] w-[22px] shrink-0 items-center justify-center">
        <SkinBrandEmblem size={16} chromeStyle={chromeStyle} />
      </span>

      {topBarItems.map((item) => {
        const active = openMenu?.id === item.id;
        return (
          <button
            key={item.id}
            type="button"
            aria-expanded={active}
            aria-haspopup="menu"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => handleTriggerClick(item.id, e)}
            onMouseEnter={(e) => handleTriggerHover(item.id, e)}
            className={[
              'inline-flex h-[24px] cursor-pointer items-center rounded-skin-sm px-2 text-[11.5px] transition-colors',
              active
                ? 'bg-active font-medium text-primary'
                : 'text-secondary hover:bg-hover hover:text-primary',
            ].join(' ')}
          >
            {item.label}
          </button>
        );
      })}

      <FloatingMenu
        open={Boolean(openMenu)}
        onClose={() => setOpenMenu(null)}
        anchorRef={barRef}
        position={openMenu?.coords ?? null}
        minWidth={216}
      >
        {activeItems.map((entry) => (
          <div key={entry.id}>
            {entry.separatorBefore ? <div className="my-1 border-t border-subtle" /> : null}
            <button
              type="button"
              role="menuitem"
              disabled={entry.disabled}
              onClick={() => runAndClose(entry.run)}
              className="flex h-[27px] w-full cursor-pointer items-center justify-between gap-4 rounded-skin-sm px-2.5 text-left text-[11.5px] text-primary transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              <span className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className={[
                    'h-1.5 w-1.5 shrink-0 rounded-full',
                    entry.checked ? 'bg-accent-alt' : 'opacity-0',
                  ].join(' ')}
                />
                <span className="truncate">{entry.label}</span>
              </span>
              {entry.keycaps && entry.keycaps.length > 0 ? <Keycap keys={entry.keycaps} /> : null}
            </button>
          </div>
        ))}
      </FloatingMenu>
    </nav>
  );
}
