import { describe, expect, it } from 'vitest';

import { type TerminalKeyEventLike, resolveTerminalKeyEvent } from './terminalKeymap';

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
  });
});
