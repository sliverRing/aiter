import { describe, expect, it } from 'vitest';

import { resolveTerminalKeyEvent, type TerminalKeyEventLike } from './terminalKeymap';

function makeEvent(overrides: Partial<TerminalKeyEventLike> = {}): TerminalKeyEventLike {
  return {
    type: 'keydown',
    key: '',
    code: '',
    keyCode: 0,
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    isComposing: false,
    ...overrides,
  };
}

const MAC_OPTS = { isMac: true, newlineSequence: '\\x1b\\r' };
const LINUX_OPTS = { isMac: false, newlineSequence: '\\n' };

describe('resolveTerminalKeyEvent', () => {
  it('routes non-keydown and IME keyCode 229 / isComposing events to xterm', () => {
    expect(
      resolveTerminalKeyEvent(makeEvent({ type: 'keyup', metaKey: true, key: 'r' }), MAC_OPTS),
    ).toEqual({
      type: 'xterm',
    });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'Process', code: 'Slash', shiftKey: true, keyCode: 229 }),
        MAC_OPTS,
      ),
    ).toEqual({ type: 'xterm' });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'Enter', shiftKey: true, isComposing: true }),
        MAC_OPTS,
      ),
    ).toEqual({ type: 'xterm' });
  });

  it('writes decoded newline sequence and requests textarea reset on Shift+Enter', () => {
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: 'Enter', code: 'Enter', shiftKey: true }), MAC_OPTS),
    ).toEqual({ type: 'write', data: '\x1b\r', clearTextarea: true });

    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'Enter', code: 'Enter', shiftKey: true }),
        LINUX_OPTS,
      ),
    ).toEqual({ type: 'write', data: '\n', clearTextarea: true });
  });

  it('normalizes Ctrl+Shift control sequences even when IME reports Process', () => {
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'Process', code: 'Digit6', ctrlKey: true, shiftKey: true }),
        MAC_OPTS,
      ),
    ).toEqual({ type: 'write', data: '\x1e' });

    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'Process', code: 'Minus', ctrlKey: true, shiftKey: true }),
        MAC_OPTS,
      ),
    ).toEqual({ type: 'write', data: '\x1f' });

    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'Process', code: 'Digit2', ctrlKey: true, shiftKey: true }),
        MAC_OPTS,
      ),
    ).toEqual({ type: 'write', data: '\x00' });

    expect(
      resolveTerminalKeyEvent(makeEvent({ key: '_', ctrlKey: true, shiftKey: true }), LINUX_OPTS),
    ).toEqual({ type: 'write', data: '\x1f' });
  });

  it('translates macOS Cmd line-editing shortcuts only on macOS without extra modifiers', () => {
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'ArrowLeft', code: 'ArrowLeft', metaKey: true }),
        MAC_OPTS,
      ),
    ).toEqual({ type: 'write', data: '\x01' });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'ArrowRight', code: 'ArrowRight', metaKey: true }),
        MAC_OPTS,
      ),
    ).toEqual({ type: 'write', data: '\x05' });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'Backspace', code: 'Backspace', metaKey: true }),
        MAC_OPTS,
      ),
    ).toEqual({ type: 'write', data: '\x15' });

    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'ArrowLeft', code: 'ArrowLeft', metaKey: true }),
        LINUX_OPTS,
      ),
    ).toEqual({ type: 'xterm' });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'ArrowLeft', code: 'ArrowLeft', metaKey: true, shiftKey: true }),
        MAC_OPTS,
      ),
    ).toEqual({ type: 'xterm' });
  });

  it('passes through global Meta shortcuts including Cmd+Shift+[, Cmd+R, Cmd+Opt+G, and IME codes', () => {
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: '【', code: 'BracketLeft', metaKey: true, shiftKey: true }),
        MAC_OPTS,
      ),
    ).toEqual({ type: 'passthrough' });

    expect(
      resolveTerminalKeyEvent(makeEvent({ key: 'r', code: 'KeyR', metaKey: true }), MAC_OPTS),
    ).toEqual({ type: 'passthrough' });

    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: '©', code: 'KeyG', metaKey: true, altKey: true }),
        MAC_OPTS,
      ),
    ).toEqual({ type: 'passthrough' });

    expect(
      resolveTerminalKeyEvent(makeEvent({ key: 'c', code: 'KeyC', metaKey: true }), MAC_OPTS),
    ).toEqual({ type: 'copy-selection' });
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: 'a', code: 'KeyA', metaKey: true }), MAC_OPTS),
    ).toEqual({ type: 'select-all' });
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: 'x', code: 'KeyX', metaKey: true }), MAC_OPTS),
    ).toEqual({ type: 'cut-selection' });
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: 'a', code: 'KeyA', ctrlKey: true }), MAC_OPTS),
    ).toEqual({ type: 'xterm' });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true }),
        LINUX_OPTS,
      ),
    ).toEqual({ type: 'copy-selection' });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true }),
        MAC_OPTS,
      ),
    ).toEqual({ type: 'xterm' });
  });

  it('passes through M5-A zoom, command jump, and copy-last-output shortcuts', () => {
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: '=', code: 'Equal', metaKey: true }), MAC_OPTS),
    ).toEqual({ type: 'passthrough' });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: '+', code: 'Equal', metaKey: true, shiftKey: true }),
        MAC_OPTS,
      ),
    ).toEqual({ type: 'passthrough' });
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: '-', code: 'Minus', metaKey: true }), MAC_OPTS),
    ).toEqual({ type: 'passthrough' });
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: '0', code: 'Digit0', metaKey: true }), MAC_OPTS),
    ).toEqual({ type: 'passthrough' });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'Enter', code: 'Enter', metaKey: true, shiftKey: true }),
        MAC_OPTS,
      ),
    ).toEqual({ type: 'passthrough' });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'ArrowUp', code: 'ArrowUp', metaKey: true }),
        MAC_OPTS,
      ),
    ).toEqual({ type: 'passthrough' });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'ArrowDown', code: 'ArrowDown', metaKey: true }),
        MAC_OPTS,
      ),
    ).toEqual({ type: 'passthrough' });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'c', code: 'KeyC', metaKey: true, shiftKey: true }),
        MAC_OPTS,
      ),
    ).toEqual({ type: 'passthrough' });
  });

  it('encodes CSI-u modified keys when Kitty flags stack is active while preserving IME & Shift+symbol', () => {
    const kittyOpts = { ...MAC_OPTS, kittyFlags: 1 };
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: 'Enter', code: 'Enter', ctrlKey: true }), kittyOpts),
    ).toEqual({ type: 'write', data: '\x1b[13;5u' });
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: 'Tab', code: 'Tab', shiftKey: true }), kittyOpts),
    ).toEqual({ type: 'write', data: '\x1b[9;2u' });
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: 'i', code: 'KeyI', ctrlKey: true }), kittyOpts),
    ).toEqual({ type: 'write', data: '\x1b[105;5u' });
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: 'Escape', code: 'Escape' }), kittyOpts),
    ).toEqual({ type: 'write', data: '\x1b[27u' });

    // Shift+? or Chinese IME composing must still fall through untouched
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: '?', code: 'Slash', shiftKey: true }), kittyOpts),
    ).toEqual({ type: 'xterm' });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'Process', code: 'Enter', ctrlKey: true, isComposing: true }),
        kittyOpts,
      ),
    ).toEqual({ type: 'xterm' });

    // Shift+Enter in a plain shell pane upgrades to Kitty CSI-u when foreground CLI negotiates Kitty
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: 'Enter', code: 'Enter', shiftKey: true }), {
        ...LINUX_OPTS,
        kittyFlags: 1,
      }),
    ).toEqual({ type: 'write', data: '\x1b[13;2u', clearTextarea: true });

    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true }),
        kittyOpts,
      ),
    ).toEqual({ type: 'write', data: '\x1b[112;6u' });
  });

  it('supports modifyOtherKeys sequences and macOS Option as Meta / word navigation', () => {
    const modOtherOpts = { ...LINUX_OPTS, modifyOtherKeysLevel: 2 };
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'Enter', code: 'Enter', shiftKey: true }),
        modOtherOpts,
      ),
    ).toEqual({ type: 'write', data: '\x1b[27;2;13~', clearTextarea: true });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'Enter', code: 'Enter', ctrlKey: true }),
        modOtherOpts,
      ),
    ).toEqual({ type: 'write', data: '\x1b[27;5;13~' });

    const macMetaOn = { ...MAC_OPTS, macOptionIsMeta: true };
    const macMetaOff = { ...MAC_OPTS, macOptionIsMeta: false };
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'ArrowLeft', code: 'ArrowLeft', altKey: true }),
        macMetaOff,
      ),
    ).toEqual({ type: 'write', data: '\x1bb', clearTextarea: true });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'Backspace', code: 'Backspace', altKey: true }),
        macMetaOff,
      ),
    ).toEqual({ type: 'write', data: '\x1b\x7f', clearTextarea: true });
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: '∫', code: 'KeyB', altKey: true }), macMetaOn),
    ).toEqual({ type: 'write', data: '\x1bb', clearTextarea: true });
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: '≥', code: 'Period', altKey: true }), macMetaOn),
    ).toEqual({ type: 'write', data: '\x1b.', clearTextarea: true });
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: '∫', code: 'KeyB', altKey: true }), macMetaOff),
    ).toEqual({ type: 'xterm' });
  });

  it('fixes real newlineShift+Enter in modifyOtherKeys, Kitty Ctrl+Shift+punct, and Insert paste', () => {
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: 'Enter', code: 'Enter', shiftKey: true }), {
        isMac: false,
        newlineSequence: '\n',
        modifyOtherKeysLevel: 1,
      }),
    ).toEqual({ type: 'write', data: '\x1b[27;2;13~', clearTextarea: true });

    const kittyOpts = { ...MAC_OPTS, kittyFlags: 1 };
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: '^', code: 'Digit6', ctrlKey: true, shiftKey: true }),
        kittyOpts,
      ),
    ).toEqual({ type: 'write', data: '\x1b[54;6u' });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: '_', code: 'Minus', ctrlKey: true, shiftKey: true }),
        kittyOpts,
      ),
    ).toEqual({ type: 'write', data: '\x1b[45;6u' });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: '@', code: 'Digit2', ctrlKey: true, shiftKey: true }),
        kittyOpts,
      ),
    ).toEqual({ type: 'write', data: '\x1b[50;6u' });

    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'Insert', code: 'Insert', shiftKey: true }),
        LINUX_OPTS,
      ),
    ).toEqual({ type: 'paste-clipboard' });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'Insert', code: 'Insert', ctrlKey: true }),
        LINUX_OPTS,
      ),
    ).toEqual({ type: 'copy-selection' });

    // Kitty modified arrows, navigation keys, and F1-F12
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'ArrowUp', code: 'ArrowUp', shiftKey: true }),
        kittyOpts,
      ),
    ).toEqual({ type: 'write', data: '\x1b[1;2A' });
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: 'Home', code: 'Home', ctrlKey: true }), kittyOpts),
    ).toEqual({ type: 'write', data: '\x1b[1;5H' });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'Delete', code: 'Delete', altKey: true }),
        kittyOpts,
      ),
    ).toEqual({ type: 'write', data: '\x1b[3;3~' });
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: 'F5', code: 'F5', shiftKey: true }), kittyOpts),
    ).toEqual({ type: 'write', data: '\x1b[15;2~' });
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: 'F1', code: 'F1', ctrlKey: true }), kittyOpts),
    ).toEqual({ type: 'write', data: '\x1b[1;5P' });
  });

  it('handles non-Mac smart Ctrl+C (copy on selection, xterm otherwise) and Ctrl+V paste', () => {
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: 'c', code: 'KeyC', ctrlKey: true }), {
        ...LINUX_OPTS,
        hasSelection: true,
      }),
    ).toEqual({ type: 'copy-selection' });
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: 'c', code: 'KeyC', ctrlKey: true }), {
        ...LINUX_OPTS,
        hasSelection: false,
      }),
    ).toEqual({ type: 'xterm' });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true }),
        {
          ...LINUX_OPTS,
          hasSelection: false,
        },
      ),
    ).toEqual({ type: 'copy-selection' });
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: 'v', code: 'KeyV', ctrlKey: true }), LINUX_OPTS),
    ).toEqual({ type: 'paste-clipboard' });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'V', code: 'KeyV', ctrlKey: true, shiftKey: true }),
        LINUX_OPTS,
      ),
    ).toEqual({ type: 'paste-clipboard' });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'A', code: 'KeyA', ctrlKey: true, shiftKey: true }),
        LINUX_OPTS,
      ),
    ).toEqual({ type: 'select-all' });
    expect(
      resolveTerminalKeyEvent(
        makeEvent({ key: 'X', code: 'KeyX', ctrlKey: true, shiftKey: true }),
        LINUX_OPTS,
      ),
    ).toEqual({ type: 'cut-selection' });
    expect(
      resolveTerminalKeyEvent(makeEvent({ key: 'a', code: 'KeyA', ctrlKey: true }), LINUX_OPTS),
    ).toEqual({ type: 'xterm' });
  });

  it('preserves Windows/Linux AltGr printable symbols under Kitty and modifyOtherKeys', () => {
    const kittyWin = { ...LINUX_OPTS, kittyFlags: 1 };
    const modOtherWin = { ...LINUX_OPTS, modifyOtherKeysLevel: 2 };
    for (const [key, code] of [
      ['@', 'Digit2'],
      ['{', 'Digit7'],
      ['[', 'Digit8'],
      [']', 'Digit9'],
      ['\\', 'Minus'],
    ] as const) {
      const ev = makeEvent({ key, code, ctrlKey: true, altKey: true });
      expect(resolveTerminalKeyEvent(ev, kittyWin)).toEqual({ type: 'xterm' });
      expect(resolveTerminalKeyEvent(ev, modOtherWin)).toEqual({ type: 'xterm' });
    }
  });
});
