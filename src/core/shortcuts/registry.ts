import type { NoParamMessageKey } from '@/core/i18n';

export type ActionId =
  | 'workspace.openProject'
  | 'workspace.newScratch'
  | 'workspace.toggleSidebar'
  | 'workspace.quickOpen'
  | 'workspace.commandPalette'
  | 'workspace.projectSearch'
  | 'workspace.historyCenter'
  | 'workspace.sshManager'
  | 'workspace.peerLink'
  | 'workspace.peerBeam'
  | 'workspace.kvmLockCursor'
  | 'workspace.databasePanel'
  | 'workspace.shortcutsModal'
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
  | 'terminal.jumpNextAttention'
  | 'peek.togglePin'
  | 'peek.toggleExpand'
  | 'peek.toggleWordWrap'
  | 'peek.save'
  | 'peek.sendLineRef'
  | 'peek.sendSnippet'
  | 'shell.skinSwitcher'
  | 'shell.toggleGlass'
  | 'shell.toggleLocale';

export type FocusScope = 'modal' | 'editor' | 'grid' | 'sidebar' | 'terminal';

export interface ShortcutBinding {
  id: ActionId;
  macKeycap: string[];
  winKeycap: string[];
  descriptionKey: NoParamMessageKey;
  scopes: readonly FocusScope[];
}

const GLOBAL_SCOPES: readonly FocusScope[] = ['modal', 'editor', 'grid', 'sidebar', 'terminal'];
const TAB_WINDOW_SCOPES: readonly FocusScope[] = ['terminal', 'sidebar', 'editor', 'grid'];
const TERMINAL_ONLY_SCOPES: readonly FocusScope[] = ['terminal', 'sidebar'];
const PEEK_SCOPES: readonly FocusScope[] = ['editor', 'terminal', 'sidebar'];

export const ACTION_SHORTCUTS: Record<ActionId, ShortcutBinding> = {
  'workspace.openProject': {
    id: 'workspace.openProject',
    macKeycap: ['Cmd', 'O'],
    winKeycap: ['Ctrl', 'Shift', 'O'],
    descriptionKey: 'titlebar.openProjectAria',
    scopes: GLOBAL_SCOPES,
  },
  'workspace.newScratch': {
    id: 'workspace.newScratch',
    macKeycap: ['Cmd', 'Shift', 'N'],
    winKeycap: ['Ctrl', 'Shift', 'N'],
    descriptionKey: 'shortcuts.newScratch',
    scopes: GLOBAL_SCOPES,
  },
  'workspace.toggleSidebar': {
    id: 'workspace.toggleSidebar',
    macKeycap: ['Cmd', 'B'],
    winKeycap: ['Ctrl', 'Shift', 'B'],
    descriptionKey: 'titlebar.sidebarToggleAria',
    scopes: GLOBAL_SCOPES,
  },
  'workspace.quickOpen': {
    id: 'workspace.quickOpen',
    macKeycap: ['Cmd', 'P'],
    winKeycap: ['Ctrl', 'Shift', 'Q'],
    descriptionKey: 'titlebar.quickOpenAria',
    scopes: GLOBAL_SCOPES,
  },
  'workspace.commandPalette': {
    id: 'workspace.commandPalette',
    macKeycap: ['Cmd', 'K'],
    winKeycap: ['Ctrl', 'Shift', 'P'],
    descriptionKey: 'titlebar.commandPaletteAria',
    scopes: GLOBAL_SCOPES,
  },
  'workspace.projectSearch': {
    id: 'workspace.projectSearch',
    macKeycap: ['Cmd', 'Shift', 'F'],
    winKeycap: ['Ctrl', 'Alt', 'F'],
    descriptionKey: 'shortcuts.projectSearch',
    scopes: GLOBAL_SCOPES,
  },
  'workspace.historyCenter': {
    id: 'workspace.historyCenter',
    macKeycap: ['Cmd', 'Shift', 'H'],
    winKeycap: ['Ctrl', 'Shift', 'H'],
    descriptionKey: 'shortcuts.historyCenter',
    scopes: GLOBAL_SCOPES,
  },
  'workspace.sshManager': {
    id: 'workspace.sshManager',
    macKeycap: ['Cmd', 'Shift', 'S'],
    winKeycap: ['Ctrl', 'Shift', 'S'],
    descriptionKey: 'titlebar.sshManagerAria',
    scopes: GLOBAL_SCOPES,
  },
  'workspace.peerLink': {
    id: 'workspace.peerLink',
    macKeycap: ['Cmd', 'Opt', 'M'],
    winKeycap: ['Ctrl', 'Alt', 'M'],
    descriptionKey: 'shortcuts.peerLink',
    scopes: GLOBAL_SCOPES,
  },
  'workspace.peerBeam': {
    id: 'workspace.peerBeam',
    macKeycap: ['Cmd', 'Shift', 'B'],
    winKeycap: ['Ctrl', 'Shift', 'Y'],
    descriptionKey: 'shortcuts.peerBeam',
    scopes: GLOBAL_SCOPES,
  },
  'workspace.kvmLockCursor': {
    id: 'workspace.kvmLockCursor',
    macKeycap: ['Cmd', 'Opt', 'K'],
    winKeycap: ['Ctrl', 'Alt', 'K'],
    descriptionKey: 'shortcuts.kvmLockCursor',
    scopes: GLOBAL_SCOPES,
  },
  'workspace.databasePanel': {
    id: 'workspace.databasePanel',
    macKeycap: ['Cmd', 'Opt', 'B'],
    winKeycap: ['Ctrl', 'Alt', 'B'],
    descriptionKey: 'shortcuts.databasePanel',
    scopes: GLOBAL_SCOPES,
  },
  'workspace.shortcutsModal': {
    id: 'workspace.shortcutsModal',
    macKeycap: ['Cmd', '/'],
    winKeycap: ['Ctrl', 'Shift', '/'],
    descriptionKey: 'titlebar.shortcutsAria',
    scopes: GLOBAL_SCOPES,
  },
  'workspace.settings': {
    id: 'workspace.settings',
    macKeycap: ['Cmd', ','],
    winKeycap: ['Ctrl', ','],
    descriptionKey: 'titlebar.settingsAria',
    scopes: GLOBAL_SCOPES,
  },
  'terminal.newTab': {
    id: 'terminal.newTab',
    macKeycap: ['Cmd', 'T'],
    winKeycap: ['Ctrl', 'Shift', 'T'],
    descriptionKey: 'titlebar.newTabAria',
    scopes: TAB_WINDOW_SCOPES,
  },
  'terminal.reopenClosed': {
    id: 'terminal.reopenClosed',
    macKeycap: ['Cmd', 'Shift', 'T'],
    winKeycap: ['Ctrl', 'Alt', 'Shift', 'T'],
    descriptionKey: 'shortcuts.reopenClosed',
    scopes: TAB_WINDOW_SCOPES,
  },
  'terminal.splitRight': {
    id: 'terminal.splitRight',
    macKeycap: ['Cmd', 'D'],
    winKeycap: ['Ctrl', 'Shift', 'D'],
    descriptionKey: 'pane.splitRightAria',
    scopes: TERMINAL_ONLY_SCOPES,
  },
  'terminal.splitDown': {
    id: 'terminal.splitDown',
    macKeycap: ['Cmd', 'Shift', 'D'],
    winKeycap: ['Ctrl', 'Alt', 'D'],
    descriptionKey: 'titlebar.splitDownAria',
    scopes: TERMINAL_ONLY_SCOPES,
  },
  'terminal.closePane': {
    id: 'terminal.closePane',
    macKeycap: ['Cmd', 'W'],
    winKeycap: ['Ctrl', 'Shift', 'W'],
    descriptionKey: 'pane.closeAria',
    scopes: TAB_WINDOW_SCOPES,
  },
  'terminal.prevTab': {
    id: 'terminal.prevTab',
    macKeycap: ['Cmd', '['],
    winKeycap: ['Ctrl', 'PgUp'],
    descriptionKey: 'shortcuts.prevTab',
    scopes: TAB_WINDOW_SCOPES,
  },
  'terminal.nextTab': {
    id: 'terminal.nextTab',
    macKeycap: ['Cmd', ']'],
    winKeycap: ['Ctrl', 'PgDn'],
    descriptionKey: 'shortcuts.nextTab',
    scopes: TAB_WINDOW_SCOPES,
  },
  'terminal.copySelection': {
    id: 'terminal.copySelection',
    macKeycap: ['Cmd', 'C'],
    winKeycap: ['Ctrl', 'Shift', 'C'],
    descriptionKey: 'shortcuts.copySelection',
    scopes: TERMINAL_ONLY_SCOPES,
  },
  'terminal.restartSession': {
    id: 'terminal.restartSession',
    macKeycap: ['Cmd', 'R'],
    winKeycap: ['Ctrl', 'Shift', 'R'],
    descriptionKey: 'terminal.restartButton',
    scopes: TERMINAL_ONLY_SCOPES,
  },
  'terminal.draftBox': {
    id: 'terminal.draftBox',
    macKeycap: ['Cmd', 'E'],
    winKeycap: ['Ctrl', 'Shift', 'E'],
    descriptionKey: 'titlebar.draftBoxAria',
    scopes: TAB_WINDOW_SCOPES,
  },
  'terminal.draftSend': {
    id: 'terminal.draftSend',
    macKeycap: ['Cmd', 'Enter'],
    winKeycap: ['Ctrl', 'Enter'],
    descriptionKey: 'shortcuts.draftSend',
    scopes: TAB_WINDOW_SCOPES,
  },
  'terminal.clearScreen': {
    id: 'terminal.clearScreen',
    macKeycap: ['Cmd', 'Shift', 'K'],
    winKeycap: ['Ctrl', 'Shift', 'K'],
    descriptionKey: 'palette.cmdClearScreen',
    scopes: TERMINAL_ONLY_SCOPES,
  },
  'terminal.find': {
    id: 'terminal.find',
    macKeycap: ['Cmd', 'F'],
    winKeycap: ['Ctrl', 'Shift', 'F'],
    descriptionKey: 'palette.cmdSearchPane',
    scopes: TERMINAL_ONLY_SCOPES,
  },
  'terminal.newline': {
    id: 'terminal.newline',
    macKeycap: ['Shift', 'Enter'],
    winKeycap: ['Shift', 'Enter'],
    descriptionKey: 'shortcuts.newline',
    scopes: TERMINAL_ONLY_SCOPES,
  },
  'terminal.zoomIn': {
    id: 'terminal.zoomIn',
    macKeycap: ['Cmd', '+'],
    winKeycap: ['Ctrl', '+'],
    descriptionKey: 'shortcuts.zoomIn',
    scopes: TAB_WINDOW_SCOPES,
  },
  'terminal.zoomOut': {
    id: 'terminal.zoomOut',
    macKeycap: ['Cmd', '-'],
    winKeycap: ['Ctrl', '-'],
    descriptionKey: 'shortcuts.zoomOut',
    scopes: TAB_WINDOW_SCOPES,
  },
  'terminal.zoomReset': {
    id: 'terminal.zoomReset',
    macKeycap: ['Cmd', '0'],
    winKeycap: ['Ctrl', '0'],
    descriptionKey: 'shortcuts.zoomReset',
    scopes: TAB_WINDOW_SCOPES,
  },
  'terminal.toggleZoom': {
    id: 'terminal.toggleZoom',
    macKeycap: ['Cmd', 'Shift', 'Enter'],
    winKeycap: ['Ctrl', 'Shift', 'Enter'],
    descriptionKey: 'shortcuts.toggleZoom',
    scopes: TERMINAL_ONLY_SCOPES,
  },
  'terminal.prevCommand': {
    id: 'terminal.prevCommand',
    macKeycap: ['Cmd', '↑'],
    winKeycap: ['Ctrl', 'Shift', '↑'],
    descriptionKey: 'shortcuts.prevCommand',
    scopes: TERMINAL_ONLY_SCOPES,
  },
  'terminal.nextCommand': {
    id: 'terminal.nextCommand',
    macKeycap: ['Cmd', '↓'],
    winKeycap: ['Ctrl', 'Shift', '↓'],
    descriptionKey: 'shortcuts.nextCommand',
    scopes: TERMINAL_ONLY_SCOPES,
  },
  'terminal.copyLastOutput': {
    id: 'terminal.copyLastOutput',
    macKeycap: ['Cmd', 'Shift', 'C'],
    winKeycap: ['Ctrl', 'Alt', 'C'],
    descriptionKey: 'shortcuts.copyLastOutput',
    scopes: TERMINAL_ONLY_SCOPES,
  },
  'terminal.jumpNextAttention': {
    id: 'terminal.jumpNextAttention',
    macKeycap: ['Cmd', 'Shift', 'U'],
    winKeycap: ['Ctrl', 'Shift', 'U'],
    descriptionKey: 'shortcuts.jumpNextAttention',
    scopes: TAB_WINDOW_SCOPES,
  },
  'peek.togglePin': {
    id: 'peek.togglePin',
    macKeycap: ['Cmd', 'Shift', 'P'],
    winKeycap: ['Ctrl', 'Shift', 'G'],
    descriptionKey: 'peek.pinToggleAria',
    scopes: PEEK_SCOPES,
  },
  'peek.toggleExpand': {
    id: 'peek.toggleExpand',
    macKeycap: ['Cmd', 'Shift', 'M'],
    winKeycap: ['Ctrl', 'Shift', 'M'],
    descriptionKey: 'peek.expandToggleAria',
    scopes: PEEK_SCOPES,
  },
  'peek.toggleWordWrap': {
    id: 'peek.toggleWordWrap',
    macKeycap: ['Opt', 'Z'],
    winKeycap: ['Alt', 'Z'],
    descriptionKey: 'shortcuts.peekToggleWordWrap',
    scopes: PEEK_SCOPES,
  },
  'peek.save': {
    id: 'peek.save',
    macKeycap: ['Cmd', 'S'],
    winKeycap: ['Ctrl', 'S'],
    descriptionKey: 'peek.saveAria',
    scopes: PEEK_SCOPES,
  },
  'peek.sendLineRef': {
    id: 'peek.sendLineRef',
    macKeycap: ['Cmd', 'L'],
    winKeycap: ['Ctrl', 'L'],
    descriptionKey: 'peek.sendLineRefAria',
    scopes: PEEK_SCOPES,
  },
  'peek.sendSnippet': {
    id: 'peek.sendSnippet',
    macKeycap: ['Cmd', 'Shift', 'L'],
    winKeycap: ['Ctrl', 'Shift', 'L'],
    descriptionKey: 'peek.sendSnippetAria',
    scopes: PEEK_SCOPES,
  },
  'shell.skinSwitcher': {
    id: 'shell.skinSwitcher',
    macKeycap: ['Cmd', 'Opt', 'T'],
    winKeycap: ['Ctrl', 'Alt', 'T'],
    descriptionKey: 'titlebar.skinSwitcherAria',
    scopes: GLOBAL_SCOPES,
  },
  'shell.toggleGlass': {
    id: 'shell.toggleGlass',
    macKeycap: ['Cmd', 'Opt', 'G'],
    winKeycap: ['Ctrl', 'Alt', 'G'],
    descriptionKey: 'titlebar.glass.toggleAria',
    scopes: GLOBAL_SCOPES,
  },
  'shell.toggleLocale': {
    id: 'shell.toggleLocale',
    macKeycap: ['Cmd', 'Opt', 'L'],
    winKeycap: ['Ctrl', 'Alt', 'L'],
    descriptionKey: 'titlebar.locale.toggleAria',
    scopes: GLOBAL_SCOPES,
  },
};

export type HostOsPlatform = 'macos' | 'windows' | 'linux';

export function detectHostPlatform(): HostOsPlatform {
  if (typeof navigator === 'undefined') return 'macos';
  const plat = (navigator.platform ?? '').toUpperCase();
  if (plat.includes('MAC')) return 'macos';
  if (plat.includes('WIN')) return 'windows';
  if (plat.includes('LINUX') || plat.includes('X11')) return 'linux';
  const ua = (navigator.userAgent ?? '').toUpperCase();
  if (ua.includes('MAC')) return 'macos';
  if (ua.includes('WIN')) return 'windows';
  if (ua.includes('LINUX') || ua.includes('X11')) return 'linux';
  return 'macos';
}

export function isMacPlatform(): boolean {
  return detectHostPlatform() === 'macos';
}

export function supportsNativeGlass(): boolean {
  return isMacPlatform();
}

export interface AltGraphKeyEventLike {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  getModifierState?: ((keyArg: string) => boolean) | undefined;
}

export function isAltGraphEvent(event: AltGraphKeyEventLike, isMac = isMacPlatform()): boolean {
  if (isMac) return false;
  if (typeof event.getModifierState === 'function' && event.getModifierState('AltGraph')) {
    return true;
  }
  if (event.ctrlKey && event.altKey && !event.metaKey) {
    return (event.key.length === 1 && !/^[a-zA-Z0-9]$/.test(event.key)) || event.key === 'Dead';
  }
  return false;
}

export function getRevealInOsKey():
  | 'sidebar.menu.revealOs'
  | 'sidebar.menu.revealExplorer'
  | 'sidebar.menu.revealFileManager' {
  const os = detectHostPlatform();
  if (os === 'windows') return 'sidebar.menu.revealExplorer';
  if (os === 'linux') return 'sidebar.menu.revealFileManager';
  return 'sidebar.menu.revealOs';
}

export function getTrashInOsKey(): 'sidebar.menu.trash' | 'sidebar.menu.trashRecycleBin' {
  return detectHostPlatform() === 'windows' ? 'sidebar.menu.trashRecycleBin' : 'sidebar.menu.trash';
}

export function getPrimaryModPrefix(): string {
  return isMacPlatform() ? '⌘' : 'Ctrl+';
}

export function getShortcutKeycaps(id: ActionId): string[] {
  const entry = ACTION_SHORTCUTS[id];
  return isMacPlatform() ? entry.macKeycap : entry.winKeycap;
}

/** Inline (non-global) key hints shown inside the Peer Link modal. */
export type PeerInlineKeyId = 'beamSendText' | 'dismissModal' | 'kvmEscapeChord';

const PEER_INLINE_KEYCAPS: Record<PeerInlineKeyId, { mac: string[]; win: string[] }> = {
  beamSendText: { mac: ['Cmd', 'Enter'], win: ['Ctrl', 'Enter'] },
  dismissModal: { mac: ['Esc'], win: ['Esc'] },
  kvmEscapeChord: { mac: ['Ctrl', 'Opt', 'Cmd', 'Esc'], win: ['Ctrl', 'Alt', 'Shift', 'Esc'] },
};

export function getPeerInlineKeycaps(id: PeerInlineKeyId): string[] {
  const entry = PEER_INLINE_KEYCAPS[id];
  return isMacPlatform() ? entry.mac : entry.win;
}

/** Inline option keycaps (`Opt+1..4` on macOS, `Alt+1..4` elsewhere) for `PaneDialogueStrip`. */
export function getOmniDialogueOptionKeycaps(index: number): string[] {
  return [isMacPlatform() ? 'Opt' : 'Alt', String(index + 1)];
}

/** `Cmd+Enter` on macOS, `Ctrl+Enter` elsewhere — matches {@link getPeerInlineKeycaps}. */
export function isPeerBeamSendTextKey(
  e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
): boolean {
  if (e.key !== 'Enter' || e.altKey || e.shiftKey) return false;
  return isMacPlatform() ? e.metaKey : e.ctrlKey;
}

export function matchDetachedPeekAction(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>,
): ActionId | null {
  const isMac = isMacPlatform();
  const key = e.key.toLowerCase();
  if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && (key === 'z' || e.code === 'KeyZ')) {
    return 'peek.toggleWordWrap';
  }
  const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || e.altKey) return null;
  if (!e.shiftKey && (key === 's' || e.code === 'KeyS')) {
    return 'peek.save';
  }
  if ((isMac ? !e.shiftKey : true) && (key === 'w' || e.code === 'KeyW')) {
    return 'terminal.closePane';
  }
  if (isMac) {
    if (!e.shiftKey && (e.key === '[' || e.code === 'BracketLeft')) return 'terminal.prevTab';
    if (!e.shiftKey && (e.key === ']' || e.code === 'BracketRight')) return 'terminal.nextTab';
  } else {
    if (!e.shiftKey && e.key === 'PageUp') return 'terminal.prevTab';
    if (!e.shiftKey && e.key === 'PageDown') return 'terminal.nextTab';
  }
  return null;
}

const TERMINAL_CTRL_CODES = new Set(['Space', 'BracketLeft', 'Backslash', 'BracketRight', 'Slash']);
const TERMINAL_CTRL_KEYS = new Set([' ', '[', '\\', ']', '/', '^', '_']);

export function shouldYieldCtrlKeyToTerminal(
  event: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'key' | 'code'>,
  activeElement: Element | null | undefined,
  isMac: boolean,
): boolean {
  if (isMac || !event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
    return false;
  }
  if (!activeElement?.closest('.xterm, .xterm-helper-textarea')) {
    return false;
  }
  const lower = event.key.toLowerCase();
  if (/^[a-z]$/.test(lower) || TERMINAL_CTRL_KEYS.has(lower)) {
    return true;
  }
  return /^Key[A-Z]$/.test(event.code) || TERMINAL_CTRL_CODES.has(event.code);
}

const BLOCKED_CTRL_BROWSER_CODES = new Set([
  'KeyR',
  'KeyU',
  'KeyP',
  'KeyF',
  'KeyG',
  'KeyJ',
  'Equal',
  'Minus',
  'Digit0',
  'NumpadAdd',
  'NumpadSubtract',
  'Numpad0',
]);

export function isBlockedBrowserShortcut(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  isMac = isMacPlatform(),
  isDev = Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV),
): boolean {
  if (isMac) return false;
  if (
    event.key === 'F5' ||
    event.code === 'F5' ||
    event.key === 'BrowserRefresh' ||
    event.key === 'BrowserBack' ||
    event.key === 'BrowserForward'
  ) {
    return true;
  }
  if (!isDev && (event.key === 'F12' || event.code === 'F12')) {
    return true;
  }
  if (
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
  ) {
    return true;
  }
  if (!event.ctrlKey || event.metaKey || event.altKey) return false;
  if (event.shiftKey) {
    if (event.code === 'KeyR' || event.key.toLowerCase() === 'r') return true;
    if (!isDev && (event.code === 'KeyI' || event.code === 'KeyJ')) return true;
    return false;
  }
  return (
    BLOCKED_CTRL_BROWSER_CODES.has(event.code) ||
    event.key === '+' ||
    event.key === '=' ||
    event.key === '-' ||
    event.key === '0'
  );
}

export function formatAcceleratorKeycaps(accelerator: string, isMac = isMacPlatform()): string[] {
  return accelerator
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      if (part === 'CmdOrCtrl' || part === 'CommandOrControl') {
        return isMac ? 'Cmd' : 'Ctrl';
      }
      if (part === 'Option') return isMac ? 'Opt' : 'Alt';
      return part;
    });
}
