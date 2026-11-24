import type { NoParamMessageKey } from '@/core/i18n';

export type ActionId =
  | 'workspace.openProject'
  | 'workspace.openProjectNewWindow'
  | 'workspace.toggleSidebar'
  | 'workspace.quickOpen'
  | 'workspace.commandPalette'
  | 'workspace.settings'
  | 'terminal.newTab'
  | 'terminal.splitRight'
  | 'terminal.splitDown'
  | 'terminal.closePane'
  | 'terminal.prevTab'
  | 'terminal.nextTab'
  | 'terminal.copySelection'
  | 'terminal.restartSession'
  | 'terminal.draftBox'
  | 'terminal.clearScreen'
  | 'terminal.find'
  | 'terminal.newline'
  | 'peek.togglePin'
  | 'peek.save'
  | 'peek.sendLineRef'
  | 'peek.sendSnippet'
  | 'shell.skinSwitcher'
  | 'shell.toggleGlass'
  | 'shell.toggleLocale';

export interface ShortcutBinding {
  id: ActionId;
  macKeycap: string[];
  winKeycap: string[];
  descriptionKey: NoParamMessageKey;
}

export const ACTION_SHORTCUTS: Record<ActionId, ShortcutBinding> = {
  'workspace.openProject': {
    id: 'workspace.openProject',
    macKeycap: ['Cmd', 'O'],
    winKeycap: ['Ctrl', 'O'],
    descriptionKey: 'titlebar.openProjectAria',
  },
  'workspace.openProjectNewWindow': {
    id: 'workspace.openProjectNewWindow',
    macKeycap: ['Cmd', 'Shift', 'O'],
    winKeycap: ['Ctrl', 'Shift', 'O'],
    descriptionKey: 'titlebar.newWindowAria',
  },
  'workspace.toggleSidebar': {
    id: 'workspace.toggleSidebar',
    macKeycap: ['Cmd', 'B'],
    winKeycap: ['Ctrl', 'B'],
    descriptionKey: 'titlebar.sidebarToggleAria',
  },
  'workspace.quickOpen': {
    id: 'workspace.quickOpen',
    macKeycap: ['Cmd', 'P'],
    winKeycap: ['Ctrl', 'P'],
    descriptionKey: 'titlebar.quickOpenAria',
  },
  'workspace.commandPalette': {
    id: 'workspace.commandPalette',
    macKeycap: ['Cmd', 'K'],
    winKeycap: ['Ctrl', 'K'],
    descriptionKey: 'titlebar.commandPaletteAria',
  },
  'workspace.settings': {
    id: 'workspace.settings',
    macKeycap: ['Cmd', ','],
    winKeycap: ['Ctrl', ','],
    descriptionKey: 'titlebar.settingsAria',
  },
  'terminal.newTab': {
    id: 'terminal.newTab',
    macKeycap: ['Cmd', 'T'],
    winKeycap: ['Ctrl', 'Shift', 'T'],
    descriptionKey: 'titlebar.newTabAria',
  },
  'terminal.splitRight': {
    id: 'terminal.splitRight',
    macKeycap: ['Cmd', 'D'],
    winKeycap: ['Ctrl', 'Shift', 'E'],
    descriptionKey: 'titlebar.splitRightAria',
  },
  'terminal.splitDown': {
    id: 'terminal.splitDown',
    macKeycap: ['Cmd', 'Shift', 'D'],
    winKeycap: ['Ctrl', 'Shift', 'O'],
    descriptionKey: 'titlebar.splitDownAria',
  },
  'terminal.closePane': {
    id: 'terminal.closePane',
    macKeycap: ['Cmd', 'W'],
    winKeycap: ['Ctrl', 'W'],
    descriptionKey: 'pane.closeAria',
  },
  'terminal.prevTab': {
    id: 'terminal.prevTab',
    macKeycap: ['Cmd', '['],
    winKeycap: ['Ctrl', 'PgUp'],
    descriptionKey: 'shortcuts.prevTab',
  },
  'terminal.nextTab': {
    id: 'terminal.nextTab',
    macKeycap: ['Cmd', ']'],
    winKeycap: ['Ctrl', 'PgDn'],
    descriptionKey: 'shortcuts.nextTab',
  },
  'terminal.copySelection': {
    id: 'terminal.copySelection',
    macKeycap: ['Cmd', 'C'],
    winKeycap: ['Ctrl', 'Shift', 'C'],
    descriptionKey: 'shortcuts.copySelection',
  },
  'terminal.restartSession': {
    id: 'terminal.restartSession',
    macKeycap: ['Cmd', 'R'],
    winKeycap: ['Ctrl', 'R'],
    descriptionKey: 'terminal.restartButton',
  },
  'terminal.draftBox': {
    id: 'terminal.draftBox',
    macKeycap: ['Cmd', 'E'],
    winKeycap: ['Ctrl', 'E'],
    descriptionKey: 'titlebar.draftBoxAria',
  },
  'terminal.clearScreen': {
    id: 'terminal.clearScreen',
    macKeycap: ['Cmd', 'Shift', 'K'],
    winKeycap: ['Ctrl', 'L'],
    descriptionKey: 'palette.cmdClearScreen',
  },
  'terminal.find': {
    id: 'terminal.find',
    macKeycap: ['Cmd', 'F'],
    winKeycap: ['Ctrl', 'Shift', 'F'],
    descriptionKey: 'palette.cmdSearchPane',
  },
  'terminal.newline': {
    id: 'terminal.newline',
    macKeycap: ['Shift', 'Enter'],
    winKeycap: ['Shift', 'Enter'],
    descriptionKey: 'shortcuts.newline',
  },
  'peek.togglePin': {
    id: 'peek.togglePin',
    macKeycap: ['Cmd', 'Shift', 'P'],
    winKeycap: ['Ctrl', 'Shift', 'P'],
    descriptionKey: 'peek.pinToggleAria',
  },
  'peek.save': {
    id: 'peek.save',
    macKeycap: ['Cmd', 'S'],
    winKeycap: ['Ctrl', 'S'],
    descriptionKey: 'peek.saveAria',
  },
  'peek.sendLineRef': {
    id: 'peek.sendLineRef',
    macKeycap: ['Cmd', 'L'],
    winKeycap: ['Ctrl', 'L'],
    descriptionKey: 'peek.sendLineRefAria',
  },
  'peek.sendSnippet': {
    id: 'peek.sendSnippet',
    macKeycap: ['Cmd', 'Shift', 'L'],
    winKeycap: ['Ctrl', 'Shift', 'L'],
    descriptionKey: 'peek.sendSnippetAria',
  },
  'shell.skinSwitcher': {
    id: 'shell.skinSwitcher',
    macKeycap: ['Cmd', 'Shift', 'T'],
    winKeycap: ['Ctrl', 'Alt', 'T'],
    descriptionKey: 'titlebar.skinSwitcherAria',
  },
  'shell.toggleGlass': {
    id: 'shell.toggleGlass',
    macKeycap: ['Cmd', 'Opt', 'G'],
    winKeycap: ['Ctrl', 'Alt', 'G'],
    descriptionKey: 'titlebar.glass.toggleAria',
  },
  'shell.toggleLocale': {
    id: 'shell.toggleLocale',
    macKeycap: ['Cmd', 'Opt', 'L'],
    winKeycap: ['Ctrl', 'Alt', 'L'],
    descriptionKey: 'titlebar.locale.toggleAria',
  },
};

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return true;
  return navigator.platform.toUpperCase().includes('MAC');
}

export function getShortcutKeycaps(id: ActionId): string[] {
  const entry = ACTION_SHORTCUTS[id];
  return isMacPlatform() ? entry.macKeycap : entry.winKeycap;
}
