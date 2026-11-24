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
}

export interface TerminalKeymapOptions {
  isMac: boolean;
  newlineSequence: string;
}

export type TerminalKeyAction =
  | { type: 'xterm' }
  | { type: 'passthrough' }
  | { type: 'copy-selection' }
  | { type: 'write'; data: string; clearTextarea?: boolean };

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

  if (
    event.key === 'Enter' &&
    event.shiftKey &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey
  ) {
    return {
      type: 'write',
      data: decodeEscapeSequence(options.newlineSequence),
      clearTextarea: true,
    };
  }

  if (event.ctrlKey && !event.metaKey && !event.altKey) {
    if (
      !options.isMac &&
      event.shiftKey &&
      (event.key.toLowerCase() === 'c' || event.code === 'KeyC')
    ) {
      return { type: 'copy-selection' };
    }
    if ((event.shiftKey && event.code === 'Digit6') || event.key === '^') {
      return { type: 'write', data: '\x1e' };
    }
    if ((event.shiftKey && event.code === 'Minus') || event.key === '_') {
      return { type: 'write', data: '\x1f' };
    }
    if ((event.shiftKey && event.code === 'Digit2') || event.key === '@') {
      return { type: 'write', data: '\x00' };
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

  if (!event.metaKey || event.ctrlKey) {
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
  if ((key === 'c' || event.code === 'KeyC') && event.shiftKey) {
    return { type: 'passthrough' };
  }
  if ((key === 'c' || event.code === 'KeyC') && !event.shiftKey) {
    return { type: 'copy-selection' };
  }

  if (
    GLOBAL_META_KEYS.has(key) ||
    (event.code !== undefined && GLOBAL_META_CODES.has(event.code))
  ) {
    return { type: 'passthrough' };
  }

  return { type: 'xterm' };
}
