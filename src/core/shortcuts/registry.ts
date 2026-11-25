import type { NoParamMessageKey } from '@/core/i18n';

export type ActionId =
  | 'workspace.openProject'
  | 'workspace.openProjectNewWindow'
  | 'workspace.newScratch'
  | 'workspace.toggleSidebar'
  | 'workspace.quickOpen'
  | 'workspace.commandPalette'
  | 'workspace.historyCenter'
  | 'workspace.settings'
  | 'terminal.newTab'
  | 'terminal.reopenClosed'
  | 'terminal.splitRight'
  | 'terminal.splitDown'
  | 'terminal.closePane'
  | 'terminal.prevTab'
  | 'terminal.nextTab'
  | 'terminal.copySelection'
  | 'terminal.restartSession'
  | 'terminal.draftBox'
  | 'terminal.draftSend'
  | 'terminal.clearScreen'
  | 'terminal.find'
  | 'terminal.newline'
  | 'terminal.zoomIn'
  | 'terminal.zoomOut'
  | 'terminal.zoomReset'
  | 'terminal.toggleZoom'
  | 'terminal.prevCommand'
  | 'terminal.nextCommand'
  | 'terminal.copyLastOutput'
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
  'workspace.newScratch': {
    id: 'workspace.newScratch',
    macKeycap: ['Cmd', 'Shift', 'N'],
    winKeycap: ['Ctrl', 'Shift', 'N'],
    descriptionKey: 'shortcuts.newScratch',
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
  'workspace.historyCenter': {
    id: 'workspace.historyCenter',
    macKeycap: ['Cmd', 'Shift', 'H'],
    winKeycap: ['Ctrl', 'Shift', 'H'],
    descriptionKey: 'shortcuts.historyCenter',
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
    winKeycap: ['Ctrl', 'T'],
    descriptionKey: 'titlebar.newTabAria',
  },
  'terminal.reopenClosed': {
    id: 'terminal.reopenClosed',
    macKeycap: ['Cmd', 'Shift', 'T'],
    winKeycap: ['Ctrl', 'Shift', 'T'],
    descriptionKey: 'shortcuts.reopenClosed',
  },
  'terminal.splitRight': {
    id: 'terminal.splitRight',
    macKeycap: ['Cmd', 'D'],
    winKeycap: ['Ctrl', 'Shift', 'D'],
    descriptionKey: 'pane.splitRightAria',
  },
  'terminal.splitDown': {
    id: 'terminal.splitDown',
    macKeycap: ['Cmd', 'Shift', 'D'],
    winKeycap: ['Ctrl', 'Alt', 'D'],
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
    winKeycap: ['Ctrl', 'Shift', 'R'],
    descriptionKey: 'terminal.restartButton',
  },
  'terminal.draftBox': {
    id: 'terminal.draftBox',
    macKeycap: ['Cmd', 'E'],
    winKeycap: ['Ctrl', 'E'],
    descriptionKey: 'titlebar.draftBoxAria',
  },
  'terminal.draftSend': {
    id: 'terminal.draftSend',
    macKeycap: ['Cmd', 'Enter'],
    winKeycap: ['Ctrl', 'Enter'],
    descriptionKey: 'shortcuts.draftSend',
  },
  'terminal.clearScreen': {
    id: 'terminal.clearScreen',
    macKeycap: ['Cmd', 'Shift', 'K'],
    winKeycap: ['Ctrl', 'Shift', 'K'],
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
  'terminal.zoomIn': {
    id: 'terminal.zoomIn',
    macKeycap: ['Cmd', '+'],
    winKeycap: ['Ctrl', '+'],
    descriptionKey: 'shortcuts.zoomIn',
  },
  'terminal.zoomOut': {
    id: 'terminal.zoomOut',
    macKeycap: ['Cmd', '-'],
    winKeycap: ['Ctrl', '-'],
    descriptionKey: 'shortcuts.zoomOut',
  },
  'terminal.zoomReset': {
    id: 'terminal.zoomReset',
    macKeycap: ['Cmd', '0'],
    winKeycap: ['Ctrl', '0'],
    descriptionKey: 'shortcuts.zoomReset',
  },
  'terminal.toggleZoom': {
    id: 'terminal.toggleZoom',
    macKeycap: ['Cmd', 'Shift', 'Enter'],
    winKeycap: ['Ctrl', 'Shift', 'Enter'],
    descriptionKey: 'shortcuts.toggleZoom',
  },
  'terminal.prevCommand': {
    id: 'terminal.prevCommand',
    macKeycap: ['Cmd', '↑'],
    winKeycap: ['Ctrl', 'Shift', '↑'],
    descriptionKey: 'shortcuts.prevCommand',
  },
  'terminal.nextCommand': {
    id: 'terminal.nextCommand',
    macKeycap: ['Cmd', '↓'],
    winKeycap: ['Ctrl', 'Shift', '↓'],
    descriptionKey: 'shortcuts.nextCommand',
  },
  'terminal.copyLastOutput': {
    id: 'terminal.copyLastOutput',
    macKeycap: ['Cmd', 'Shift', 'C'],
    winKeycap: ['Ctrl', 'Alt', 'C'],
    descriptionKey: 'shortcuts.copyLastOutput',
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
    macKeycap: ['Cmd', 'Opt', 'T'],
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
