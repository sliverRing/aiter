import { isAltGraphEvent } from '@/core/shortcuts/registry';
import { decodeEscapeSequence } from '@/core/utils';

export const GLOBAL_META_KEYS = new Set([
  'o',
  'b',
  'p',
  'e',
  'f',
  'k',
  'l',
  's',
  't',
  'd',
  'w',
  'r',
  '=',
  '+',
  '-',
  '0',
  ',',
  '[',
  ']',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
]);

export const GLOBAL_META_CODES = new Set([
  'KeyO',
  'KeyB',
  'KeyP',
  'KeyE',
  'KeyF',
  'KeyK',
  'KeyL',
  'KeyS',
  'KeyT',
  'KeyD',
  'KeyW',
  'KeyR',
  'Equal',
  'Minus',
  'Digit0',
  'NumpadAdd',
  'NumpadSubtract',
  'Numpad0',
  'Comma',
  'BracketLeft',
  'BracketRight',
  'Digit1',
  'Digit2',
  'Digit3',
  'Digit4',
  'Digit5',
  'Digit6',
  'Digit7',
  'Digit8',
  'Digit9',
]);

export interface TerminalKeyEventLike {
  type: string;
  key: string;
  code?: string;
  keyCode?: number;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  isComposing: boolean;
  getModifierState?: ((keyArg: string) => boolean) | undefined;
}

export interface TerminalKeymapOptions {
  isMac: boolean;
  newlineSequence: string;
  kittyFlags?: number | undefined;
  modifyOtherKeysLevel?: number | undefined;
  macOptionIsMeta?: boolean | undefined;
  hasSelection?: boolean | undefined;
}

export type TerminalKeyAction =
  | { type: 'xterm' }
  | { type: 'passthrough' }
  | { type: 'copy-selection' }
  | { type: 'cut-selection' }
  | { type: 'select-all' }
  | { type: 'paste-clipboard' }
  | { type: 'write'; data: string; clearTextarea?: boolean };

function computeKittyModifier(event: TerminalKeyEventLike): number {
  let mask = 0;
  if (event.shiftKey) mask |= 1;
  if (event.altKey) mask |= 2;
  if (event.ctrlKey) mask |= 4;
  return mask === 0 ? 1 : mask + 1;
}

const CODE_TO_KITTY_PUNCT: Readonly<Record<string, number>> = {
  Semicolon: 59,
  Period: 46,
  Comma: 44,
  Slash: 47,
  Quote: 39,
  BracketLeft: 91,
  BracketRight: 93,
  Minus: 45,
};

const KITTY_CURSOR_KEY_MAP: Readonly<Record<string, string>> = {
  ArrowUp: 'A',
  ArrowDown: 'B',
  ArrowRight: 'C',
  ArrowLeft: 'D',
  Home: 'H',
  End: 'F',
};

const KITTY_FN1_4_KEY_MAP: Readonly<Record<string, string>> = {
  F1: 'P',
  F2: 'Q',
  F3: 'R',
  F4: 'S',
};

const KITTY_TILDE_KEY_MAP: Readonly<Record<string, number>> = {
  Insert: 2,
  Delete: 3,
  PageUp: 5,
  PageDown: 6,
  F5: 15,
  F6: 17,
  F7: 18,
  F8: 19,
  F9: 20,
  F10: 21,
  F11: 23,
  F12: 24,
};

function encodeKittyKey(event: TerminalKeyEventLike): string | null {
  const mod = computeKittyModifier(event);
  if (event.key === 'Enter' || event.code === 'Enter') {
    return mod > 1 ? `\x1b[13;${mod}u` : null;
  }
  if (event.key === 'Tab' || event.code === 'Tab') {
    return mod > 1 ? `\x1b[9;${mod}u` : null;
  }
  if (event.key === 'Escape' || event.code === 'Escape') {
    return mod > 1 ? `\x1b[27;${mod}u` : '\x1b[27u';
  }
  if ((event.key === 'Backspace' || event.code === 'Backspace') && mod > 1) {
    return `\x1b[127;${mod}u`;
  }
  if ((event.key === ' ' || event.code === 'Space') && mod > 1) {
    return `\x1b[32;${mod}u`;
  }
  if (mod > 1 && !event.metaKey) {
    const lookupKey = event.key || event.code || '';
    const cursorOrFn = KITTY_CURSOR_KEY_MAP[lookupKey] ?? KITTY_FN1_4_KEY_MAP[lookupKey];
    if (cursorOrFn) {
      return `\x1b[1;${mod}${cursorOrFn}`;
    }
    const tildeNum = KITTY_TILDE_KEY_MAP[lookupKey];
    if (tildeNum !== undefined) {
      return `\x1b[${tildeNum};${mod}~`;
    }
  }
  if (event.ctrlKey && !event.metaKey) {
    if (event.key === 'i' || event.key === 'I' || event.code === 'KeyI') {
      return `\x1b[105;${mod}u`;
    }
    if (event.key === 'm' || event.key === 'M' || event.code === 'KeyM') {
      return `\x1b[109;${mod}u`;
    }
    if (event.shiftKey && !event.altKey && event.code && /^Key[A-Z]$/.test(event.code)) {
      const cp = event.code.charCodeAt(3) + 32;
      return `\x1b[${cp};${mod}u`;
    }
    if (event.shiftKey && !event.altKey && (event.code === 'Digit2' || event.code === 'Digit6')) {
      return `\x1b[${event.code === 'Digit2' ? 50 : 54};${mod}u`;
    }
    const punctCp = event.code ? CODE_TO_KITTY_PUNCT[event.code] : undefined;
    if (punctCp !== undefined) {
      if (punctCp === 45 && !event.shiftKey && !event.altKey) return null;
      if (event.shiftKey || event.altKey || punctCp !== 91) {
        return `\x1b[${punctCp};${mod}u`;
      }
    }
  }
  return null;
}

function encodeModifyOtherKey(event: TerminalKeyEventLike): string | null {
  const mod = computeKittyModifier(event);
  if (mod <= 1) return null;
  if (event.key === 'Enter' || event.code === 'Enter') {
    return `\x1b[27;${mod};13~`;
  }
  if (event.key === 'Tab' || event.code === 'Tab') {
    return `\x1b[27;${mod};9~`;
  }
  if (event.ctrlKey && !event.metaKey) {
    const punctCp = event.code ? CODE_TO_KITTY_PUNCT[event.code] : undefined;
    if (punctCp !== undefined && punctCp !== 91 && punctCp !== 93) {
      return `\x1b[27;${mod};${punctCp}~`;
    }
  }
  return null;
}

const MAC_OPTION_PUNCT_MAP: Readonly<Record<string, [string, string]>> = {
  Period: ['.', '>'],
  Comma: [',', '<'],
  Slash: ['/', '?'],
  Semicolon: [';', ':'],
  Minus: ['-', '_'],
  Equal: ['=', '+'],
  BracketLeft: ['[', '{'],
  BracketRight: [']', '}'],
  Backquote: ['`', '~'],
};

function encodeMacOptionKey(event: TerminalKeyEventLike, macOptionIsMeta: boolean): string | null {
  if (!event.shiftKey) {
    if (event.key === 'ArrowLeft' || event.code === 'ArrowLeft') return '\x1bb';
    if (event.key === 'ArrowRight' || event.code === 'ArrowRight') return '\x1bf';
    if (event.key === 'Backspace' || event.code === 'Backspace') return '\x1b\x7f';
    if (event.key === 'Delete' || event.code === 'Delete') return '\x1bd';
  }
  if (!macOptionIsMeta) return null;
  if (event.key === 'Enter' || event.code === 'Enter') return '\x1b\r';
  const code = event.code ?? '';
  if (/^Key[A-Z]$/.test(code)) {
    const ch = code.slice(3);
    return `\x1b${event.shiftKey ? ch : ch.toLowerCase()}`;
  }
  if (/^Digit[0-9]$/.test(code) && !event.shiftKey) {
    return `\x1b${code.slice(5)}`;
  }
  const punct = MAC_OPTION_PUNCT_MAP[code];
  if (punct) {
    return `\x1b${event.shiftKey ? punct[1] : punct[0]}`;
  }
  return null;
}

/**
 * Resolves terminal keyboard shortcuts before xterm.js handles the event:
 * - Passes through IME / non-keydown events to xterm.
 * - Handles Shift+Enter configurable newline emission.
 * - Normalizes Ctrl+Shift control codes even when IME masks `event.key`.
 * - Adds macOS Cmd line editing (Cmd+Left/Right/Backspace).
 * - Preserves global shell Meta shortcuts (`GLOBAL_META_KEYS` / `GLOBAL_META_CODES`).
 */
export function resolveTerminalKeyEvent(
  event: TerminalKeyEventLike,
  options: TerminalKeymapOptions,
): TerminalKeyAction {
  if (event.type !== 'keydown' || event.isComposing || event.keyCode === 229) {
    return { type: 'xterm' };
  }
  if (isAltGraphEvent(event, options.isMac)) {
    return { type: 'xterm' };
  }

  const kittyActive = Boolean((options.kittyFlags ?? 0) & 1);
  const modifyOtherLevel = options.modifyOtherKeysLevel ?? 0;

  if (
    event.key === 'Enter' &&
    event.shiftKey &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey
  ) {
    if (kittyActive) {
      return { type: 'write', data: '\x1b[13;2u', clearTextarea: true };
    }
    const decodedNewline = decodeEscapeSequence(options.newlineSequence);
    if (modifyOtherLevel >= 1 && decodedNewline === '\n') {
      return { type: 'write', data: '\x1b[27;2;13~', clearTextarea: true };
    }
    return {
      type: 'write',
      data: decodedNewline,
      clearTextarea: true,
    };
  }

  if (
    !options.isMac &&
    !event.metaKey &&
    !event.altKey &&
    (event.key === 'Insert' || event.code === 'Insert')
  ) {
    if (event.ctrlKey && !event.shiftKey) {
      return { type: 'copy-selection' };
    }
    if (!event.ctrlKey && event.shiftKey) {
      return { type: 'paste-clipboard' };
    }
  }

  if (event.ctrlKey && !event.metaKey) {
    if (!options.isMac && !event.altKey) {
      const lower = event.key.toLowerCase();
      if ((lower === 'c' || event.code === 'KeyC') && (event.shiftKey || options.hasSelection)) {
        return { type: 'copy-selection' };
      }
      if (lower === 'v' || event.code === 'KeyV') {
        return { type: 'paste-clipboard' };
      }
      if (event.shiftKey && (lower === 'a' || event.code === 'KeyA')) {
        return { type: 'select-all' };
      }
      if (event.shiftKey && (lower === 'x' || event.code === 'KeyX')) {
        return { type: 'cut-selection' };
      }
    }
    if (kittyActive) {
      const kitty = encodeKittyKey(event);
      if (kitty) return { type: 'write', data: kitty };
    } else if (modifyOtherLevel >= 1) {
      const modOther = encodeModifyOtherKey(event);
      if (modOther) return { type: 'write', data: modOther };
    }
    if (!event.altKey) {
      if ((event.shiftKey && event.code === 'Digit6') || event.key === '^') {
        return { type: 'write', data: '\x1e' };
      }
      if ((event.shiftKey && event.code === 'Minus') || event.key === '_') {
        return { type: 'write', data: '\x1f' };
      }
      if ((event.shiftKey && event.code === 'Digit2') || event.key === '@') {
        return { type: 'write', data: '\x00' };
      }
    }
    return { type: 'xterm' };
  }

  if (options.isMac && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
    if (event.key === 'ArrowLeft' || event.code === 'ArrowLeft') {
      return { type: 'write', data: '\x01' };
    }
    if (event.key === 'ArrowRight' || event.code === 'ArrowRight') {
      return { type: 'write', data: '\x05' };
    }
    if (event.key === 'Backspace' || event.code === 'Backspace') {
      return { type: 'write', data: '\x15' };
    }
  }

  if (!event.metaKey) {
    if (kittyActive) {
      const kitty = encodeKittyKey(event);
      if (kitty) return { type: 'write', data: kitty };
    } else if (modifyOtherLevel >= 1) {
      const modOther = encodeModifyOtherKey(event);
      if (modOther) return { type: 'write', data: modOther };
    }
    if (options.isMac && event.altKey) {
      const optSeq = encodeMacOptionKey(event, options.macOptionIsMeta ?? false);
      if (optSeq) {
        return { type: 'write', data: optSeq, clearTextarea: true };
      }
    }
    return { type: 'xterm' };
  }

  if (event.altKey) {
    return { type: 'passthrough' };
  }

  if ((event.key === 'Enter' || event.code === 'Enter') && event.shiftKey) {
    return { type: 'passthrough' };
  }

  if (
    options.isMac &&
    !event.shiftKey &&
    (event.key === 'ArrowUp' ||
      event.key === 'ArrowDown' ||
      event.code === 'ArrowUp' ||
      event.code === 'ArrowDown')
  ) {
    return { type: 'passthrough' };
  }

  const key = event.key.toLowerCase();
  if ((key === 'u' || event.code === 'KeyU') && event.shiftKey) {
    return { type: 'passthrough' };
  }
  if ((key === 'c' || event.code === 'KeyC') && event.shiftKey) {
    return { type: 'passthrough' };
  }
  if ((key === 'c' || event.code === 'KeyC') && !event.shiftKey) {
    return { type: 'copy-selection' };
  }
  if (
    options.isMac &&
    !event.ctrlKey &&
    !event.shiftKey &&
    (key === 'a' || event.code === 'KeyA')
  ) {
    return { type: 'select-all' };
  }
  if (
    options.isMac &&
    !event.ctrlKey &&
    !event.shiftKey &&
    (key === 'x' || event.code === 'KeyX')
  ) {
    return { type: 'cut-selection' };
  }

  if (
    GLOBAL_META_KEYS.has(key) ||
    (event.code !== undefined && GLOBAL_META_CODES.has(event.code))
  ) {
    return { type: 'passthrough' };
  }

  return { type: 'xterm' };
}
