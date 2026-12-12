import type { NoParamMessageKey } from '@/core/i18n';
import { ACTION_SHORTCUTS, type ActionId, isMacPlatform } from './registry';

export type ShortcutSurfaceContext =
  | 'terminal'
  | 'code'
  | 'git'
  | 'database'
  | 'remote'
  | 'welcome';

export type ShortcutCategoryId = 'workspace' | 'terminal' | 'codeGit' | 'database' | 'remoteShell';

export type ShortcutSubgroupId =
  | 'paneLayout'
  | 'cliInput'
  | 'terminalOutput'
  | 'codePeek'
  | 'gitFlow'
  | 'dbWorkbench'
  | 'remoteShell'
  | 'globalNav';

export interface ShortcutSheetEntry {
  id: string;
  actionId?: ActionId | undefined;
  macKeycap: readonly string[];
  winKeycap: readonly string[];
  descriptionKey: NoParamMessageKey;
  category: ShortcutCategoryId;
  subgroup: ShortcutSubgroupId;
  contexts: readonly ShortcutSurfaceContext[];
  essentialGlobal?: boolean | undefined;
}

const MAC_KEY_GLYPHS: Record<string, string> = {
  Cmd: '⌘',
  Shift: '⇧',
  Opt: '⌥',
  Alt: '⌥',
  Ctrl: '⌃',
  Enter: '↵',
  Backspace: '⌫',
};

export function formatDisplayKeyToken(rawKey: string): { text: string; isSymbol: boolean } {
  if (isMacPlatform()) {
    const mapped = MAC_KEY_GLYPHS[rawKey];
    if (mapped) return { text: mapped, isSymbol: true };
  }
  if (rawKey === '↑' || rawKey === '↓' || rawKey === '←' || rawKey === '→') {
    return { text: rawKey, isSymbol: true };
  }
  return { text: rawKey === '1-9' ? '1–9' : rawKey, isSymbol: false };
}

export function distributeGroupsIntoTwoColumns<T extends { items: readonly unknown[] }>(
  groups: readonly T[],
): [T[], T[]] {
  const left: T[] = [];
  const right: T[] = [];
  let leftWeight = 0;
  let rightWeight = 0;
  for (const group of groups) {
    const w = group.items.length + 2;
    if (leftWeight <= rightWeight) {
      left.push(group);
      leftWeight += w;
    } else {
      right.push(group);
      rightWeight += w;
    }
  }
  return [left, right];
}

export type ActiveDomZone = 'database' | 'code' | 'git' | 'sidebar-db' | 'terminal' | null;

export interface ShortcutContextSnapshot {
  workspaceKind:
    | 'welcome'
    | 'local-project'
    | 'scratch-home'
    | 'remote-sftp'
    | 'database-workbench'
    | 'ssh-workbench';
  hasProject: boolean;
  sidebarCollapsed: boolean;
  sidebarView: 'tree' | 'changes' | 'search' | 'database';
  peekOpen: boolean;
  peekPresentation: 'overlay' | 'pinned' | 'expanded' | 'detached';
  activeWorkbenchKind: 'code' | 'diff' | 'database' | null;
  focusedTerminalIsSsh: boolean;
  activeDomZone: ActiveDomZone;
}

export function detectActiveShortcutContext(
  snapshot: ShortcutContextSnapshot,
): ShortcutSurfaceContext {
  if (snapshot.workspaceKind === 'welcome' && !snapshot.hasProject) {
    return 'welcome';
  }
  if (snapshot.workspaceKind === 'database-workbench') {
    return snapshot.activeDomZone === 'terminal' ? 'terminal' : 'database';
  }
  if (snapshot.activeDomZone === 'database') return 'database';
  if (snapshot.activeDomZone === 'git') return 'git';
  if (snapshot.activeDomZone === 'code') return 'code';

  if (
    snapshot.peekOpen &&
    (snapshot.peekPresentation === 'expanded' || snapshot.peekPresentation === 'overlay')
  ) {
    if (snapshot.activeWorkbenchKind === 'database') return 'database';
    if (
      snapshot.activeWorkbenchKind === 'diff' &&
      !snapshot.sidebarCollapsed &&
      snapshot.sidebarView === 'changes'
    ) {
      return 'git';
    }
    if (snapshot.activeWorkbenchKind === 'code' || snapshot.activeWorkbenchKind === 'diff') {
      return 'code';
    }
  }

  if (
    snapshot.workspaceKind === 'remote-sftp' ||
    snapshot.workspaceKind === 'ssh-workbench' ||
    snapshot.focusedTerminalIsSsh
  ) {
    return 'remote';
  }

  if (!snapshot.sidebarCollapsed && snapshot.activeDomZone !== 'terminal') {
    if (snapshot.sidebarView === 'database' || snapshot.activeDomZone === 'sidebar-db') {
      return 'database';
    }
    if (snapshot.sidebarView === 'changes') return 'git';
    if (snapshot.sidebarView === 'search') return 'code';
  }

  if (snapshot.peekOpen && snapshot.activeWorkbenchKind === 'database') {
    return 'database';
  }

  return 'terminal';
}

export function getSheetEntryKeycaps(entry: ShortcutSheetEntry): string[] {
  return [...(isMacPlatform() ? entry.macKeycap : entry.winKeycap)];
}

const MODIFIER_ONLY_KEYS = new Set(['Meta', 'Control', 'Alt', 'Shift', 'CapsLock']);

export function captureEventKeycaps(e: {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): string[] | null {
  if (MODIFIER_ONLY_KEYS.has(e.key)) return null;
  const isMac = isMacPlatform();
  const out: string[] = [];
  if (isMac) {
    if (e.ctrlKey) out.push('Ctrl');
    if (e.altKey) out.push('Opt');
    if (e.shiftKey) out.push('Shift');
    if (e.metaKey) out.push('Cmd');
    // Normalize order to Cmd -> Ctrl -> Opt -> Shift for Aiter registry convention
    out.sort((a, b) => {
      const rank: Record<string, number> = { Cmd: 0, Ctrl: 1, Opt: 2, Shift: 3 };
      return (rank[a] ?? 9) - (rank[b] ?? 9);
    });
  } else {
    if (e.ctrlKey) out.push('Ctrl');
    if (e.altKey) out.push('Alt');
    if (e.shiftKey) out.push('Shift');
    if (e.metaKey) out.push('Meta');
  }

  let base = e.key;
  if (/^Key[A-Z]$/.test(e.code)) base = e.code.slice(3);
  else if (/^Digit[0-9]$/.test(e.code)) base = e.code.slice(5);
  else if (e.code === 'Comma') base = ',';
  else if (e.code === 'Slash') base = '/';
  else if (e.code === 'BracketLeft') base = '[';
  else if (e.code === 'BracketRight') base = ']';
  else if (e.code === 'Equal' || e.code === 'NumpadAdd') base = '+';
  else if (e.code === 'Minus' || e.code === 'NumpadSubtract') base = '-';
  else if (e.key === ' ') base = 'Space';
  else if (e.key === 'Escape') base = 'Esc';
  else if (e.key === 'ArrowUp') base = '↑';
  else if (e.key === 'ArrowDown') base = '↓';
  else if (e.key === 'ArrowLeft') base = '←';
  else if (e.key === 'ArrowRight') base = '→';
  else if (e.key === 'PageUp') base = 'PgUp';
  else if (e.key === 'PageDown') base = 'PgDn';
  else if (base.length === 1) base = base.toUpperCase();

  out.push(base);
  return out;
}

export function matchesKeycaps(
  entryKeys: readonly string[],
  recordedKeys: readonly string[],
): boolean {
  if (recordedKeys.length === 0) return true;
  if (entryKeys.length === 4 && entryKeys[0] === '↑' && recordedKeys.length === 1) {
    return entryKeys.includes(recordedKeys[0] ?? '');
  }
  if (entryKeys.length !== recordedKeys.length) return false;
  for (let i = 0; i < entryKeys.length; i++) {
    const expected = entryKeys[i] ?? '';
    const actual = recordedKeys[i] ?? '';
    if (expected === '1-9' && /^[1-9]$/.test(actual)) continue;
    if (expected.toLowerCase() !== actual.toLowerCase()) return false;
  }
  return true;
}

function fromAction(
  actionId: ActionId,
  category: ShortcutCategoryId,
  subgroup: ShortcutSubgroupId,
  contexts: readonly ShortcutSurfaceContext[],
  essentialGlobal = false,
): ShortcutSheetEntry {
  const b = ACTION_SHORTCUTS[actionId];
  return {
    id: actionId,
    actionId,
    macKeycap: b.macKeycap,
    winKeycap: b.winKeycap,
    descriptionKey: b.descriptionKey,
    category,
    subgroup,
    contexts,
    essentialGlobal,
  };
}

export const SHORTCUT_SHEET_CATALOG: readonly ShortcutSheetEntry[] = [
  // Multi-Pane Layout & Views
  fromAction('terminal.splitRight', 'terminal', 'paneLayout', ['terminal', 'remote']),
  fromAction('terminal.splitDown', 'terminal', 'paneLayout', ['terminal', 'remote']),
  fromAction('terminal.toggleZoom', 'terminal', 'paneLayout', ['terminal', 'remote']),
  fromAction('terminal.newTab', 'terminal', 'paneLayout', ['terminal', 'remote']),
  fromAction('terminal.reopenClosed', 'terminal', 'paneLayout', ['terminal']),
  fromAction('terminal.prevTab', 'terminal', 'paneLayout', ['terminal', 'remote']),
  fromAction('terminal.nextTab', 'terminal', 'paneLayout', ['terminal', 'remote']),
  {
    id: 'ctx.switchViewIndex',
    macKeycap: ['Cmd', '1-9'],
    winKeycap: ['Ctrl', '1-9'],
    descriptionKey: 'shortcuts.ctx.switchViewIndex',
    category: 'terminal',
    subgroup: 'paneLayout',
    contexts: ['terminal', 'remote'],
  },
  {
    id: 'ctx.focusPaneIndex',
    macKeycap: ['Cmd', 'Opt', '1-9'],
    winKeycap: ['Ctrl', 'Alt', '1-9'],
    descriptionKey: 'shortcuts.ctx.focusPaneIndex',
    category: 'terminal',
    subgroup: 'paneLayout',
    contexts: ['terminal', 'remote'],
  },
  fromAction('terminal.closePane', 'terminal', 'paneLayout', ['terminal', 'code', 'remote']),

  // CLI Input & Session Control
  fromAction('terminal.draftBox', 'terminal', 'cliInput', ['terminal', 'remote']),
  fromAction('terminal.draftSend', 'terminal', 'cliInput', ['terminal']),
  fromAction('terminal.newline', 'terminal', 'cliInput', ['terminal', 'remote']),
  fromAction('terminal.jumpNextAttention', 'terminal', 'cliInput', ['terminal']),
  fromAction('terminal.restartSession', 'terminal', 'cliInput', ['terminal', 'remote']),

  // Terminal Output, Command Stream & Font Zoom
  fromAction('terminal.prevCommand', 'terminal', 'terminalOutput', ['terminal', 'remote']),
  fromAction('terminal.nextCommand', 'terminal', 'terminalOutput', ['terminal', 'remote']),
  fromAction('terminal.copyLastOutput', 'terminal', 'terminalOutput', ['terminal', 'remote']),
  fromAction('terminal.copySelection', 'terminal', 'terminalOutput', ['terminal', 'remote']),
  fromAction('terminal.find', 'terminal', 'terminalOutput', ['terminal', 'remote']),
  fromAction('terminal.clearScreen', 'terminal', 'terminalOutput', ['terminal', 'remote']),
  fromAction('terminal.zoomIn', 'terminal', 'terminalOutput', ['terminal']),
  fromAction('terminal.zoomOut', 'terminal', 'terminalOutput', ['terminal']),
  fromAction('terminal.zoomReset', 'terminal', 'terminalOutput', ['terminal']),

  // Code Peek & Editor
  fromAction('peek.sendLineRef', 'codeGit', 'codePeek', ['code', 'git']),
  fromAction('peek.sendSnippet', 'codeGit', 'codePeek', ['code', 'git']),
  fromAction('peek.save', 'codeGit', 'codePeek', ['code']),
  fromAction('peek.togglePin', 'codeGit', 'codePeek', ['code', 'git']),
  fromAction('peek.toggleExpand', 'codeGit', 'codePeek', ['code', 'git']),
  fromAction('peek.toggleWordWrap', 'codeGit', 'codePeek', ['code']),
  fromAction('workspace.projectSearch', 'codeGit', 'codePeek', ['code', 'git']),
  {
    id: 'ctx.peekTabIndex',
    macKeycap: ['Cmd', '1-9'],
    winKeycap: ['Ctrl', '1-9'],
    descriptionKey: 'shortcuts.ctx.peekTabIndex',
    category: 'codeGit',
    subgroup: 'codePeek',
    contexts: ['code'],
  },
  {
    id: 'ctx.editorFind',
    macKeycap: ['Cmd', 'F'],
    winKeycap: ['Ctrl', 'F'],
    descriptionKey: 'shortcuts.ctx.editorFind',
    category: 'codeGit',
    subgroup: 'codePeek',
    contexts: ['code', 'database'],
  },
  {
    id: 'ctx.dismissOverlay',
    macKeycap: ['Esc'],
    winKeycap: ['Esc'],
    descriptionKey: 'shortcuts.ctx.dismissOverlay',
    category: 'codeGit',
    subgroup: 'codePeek',
    contexts: ['code', 'git'],
  },

  // Git Workflow
  {
    id: 'ctx.gitCommit',
    macKeycap: ['Cmd', 'Enter'],
    winKeycap: ['Ctrl', 'Enter'],
    descriptionKey: 'shortcuts.ctx.gitCommit',
    category: 'codeGit',
    subgroup: 'gitFlow',
    contexts: ['git'],
  },

  // Database Workbench (Grid & SQL Console)
  fromAction('workspace.databasePanel', 'database', 'dbWorkbench', ['database'], true),
  {
    id: 'ctx.dbRunSql',
    macKeycap: ['Cmd', 'Enter'],
    winKeycap: ['Ctrl', 'Enter'],
    descriptionKey: 'shortcuts.ctx.dbRunSql',
    category: 'database',
    subgroup: 'dbWorkbench',
    contexts: ['database'],
  },
  {
    id: 'ctx.dbApplyMutations',
    macKeycap: ['Cmd', 'S'],
    winKeycap: ['Ctrl', 'S'],
    descriptionKey: 'shortcuts.ctx.dbApplyMutations',
    category: 'database',
    subgroup: 'dbWorkbench',
    contexts: ['database'],
  },
  {
    id: 'ctx.dbGridMove',
    macKeycap: ['↑', '↓', '←', '→'],
    winKeycap: ['↑', '↓', '←', '→'],
    descriptionKey: 'shortcuts.ctx.dbGridMove',
    category: 'database',
    subgroup: 'dbWorkbench',
    contexts: ['database'],
  },
  {
    id: 'ctx.dbCellInspect',
    macKeycap: ['Space'],
    winKeycap: ['Space'],
    descriptionKey: 'shortcuts.ctx.dbCellInspect',
    category: 'database',
    subgroup: 'dbWorkbench',
    contexts: ['database'],
  },
  {
    id: 'ctx.dbCellEdit',
    macKeycap: ['Enter'],
    winKeycap: ['Enter'],
    descriptionKey: 'shortcuts.ctx.dbCellEdit',
    category: 'database',
    subgroup: 'dbWorkbench',
    contexts: ['database'],
  },
  {
    id: 'ctx.dbCopyCell',
    macKeycap: ['Cmd', 'C'],
    winKeycap: ['Ctrl', 'C'],
    descriptionKey: 'shortcuts.ctx.dbCopyCell',
    category: 'database',
    subgroup: 'dbWorkbench',
    contexts: ['database'],
  },

  // Remote SSH & Shell Appearance
  fromAction('workspace.sshManager', 'remoteShell', 'remoteShell', ['remote', 'welcome'], true),
  fromAction('workspace.peerLink', 'remoteShell', 'remoteShell', ['remote', 'welcome'], true),
  fromAction('workspace.peerBeam', 'remoteShell', 'remoteShell', ['remote', 'terminal']),
  fromAction('workspace.kvmLockCursor', 'remoteShell', 'remoteShell', ['remote', 'terminal']),
  {
    id: 'ctx.kvmEscapeChord',
    macKeycap: ['Ctrl', 'Opt', 'Cmd', 'Esc'],
    winKeycap: ['Ctrl', 'Alt', 'Shift', 'Esc'],
    descriptionKey: 'shortcuts.ctx.kvmEscapeChord',
    category: 'remoteShell',
    subgroup: 'remoteShell',
    contexts: ['remote', 'terminal'],
  },
  fromAction('shell.skinSwitcher', 'remoteShell', 'remoteShell', ['welcome']),
  fromAction('shell.toggleGlass', 'remoteShell', 'remoteShell', ['welcome']),
  fromAction('shell.toggleLocale', 'remoteShell', 'remoteShell', ['welcome']),

  // Workspace & Global Navigation
  fromAction('workspace.commandPalette', 'workspace', 'globalNav', ['welcome'], true),
  fromAction('workspace.quickOpen', 'workspace', 'globalNav', ['code', 'git'], true),
  fromAction('workspace.historyCenter', 'workspace', 'globalNav', ['welcome', 'git'], true),
  fromAction('workspace.toggleSidebar', 'workspace', 'globalNav', ['remote'], true),
  fromAction('workspace.openProject', 'workspace', 'globalNav', ['welcome']),
  fromAction('workspace.newScratch', 'workspace', 'globalNav', ['welcome']),
  fromAction('workspace.shortcutsModal', 'workspace', 'globalNav', ['welcome'], true),
  fromAction('workspace.settings', 'workspace', 'globalNav', ['welcome'], true),
];
