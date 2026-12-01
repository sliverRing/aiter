import { describe, expect, it } from 'vitest';

import { shouldYieldCtrlKeyToTerminal } from './useGlobalShortcuts';

const fakeXtermEl = {
  closest: (selector: string) => (selector.includes('.xterm') ? ({} as Element) : null),
} as unknown as Element;

const fakeOtherEl = {
  closest: () => null,
} as unknown as Element;

describe('shouldYieldCtrlKeyToTerminal', () => {
  it('yields single-key Ctrl terminal shortcuts when focused in xterm on Windows/Linux', () => {
    for (const ev of [
      { ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: 'w', code: 'KeyW' },
      { ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: 'r', code: 'KeyR' },
      { ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: '/', code: 'Slash' },
    ]) {
      expect(shouldYieldCtrlKeyToTerminal(ev, fakeXtermEl, false)).toBe(true);
    }
  });

  it('does not yield on macOS, outside xterm, with Shift/Alt, or for Ctrl+,/Tab/1', () => {
    expect(
      shouldYieldCtrlKeyToTerminal(
        { ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: 'w', code: 'KeyW' },
        fakeXtermEl,
        true,
      ),
    ).toBe(false);
    expect(
      shouldYieldCtrlKeyToTerminal(
        { ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: 'w', code: 'KeyW' },
        fakeOtherEl,
        false,
      ),
    ).toBe(false);
    expect(
      shouldYieldCtrlKeyToTerminal(
        { ctrlKey: true, metaKey: false, altKey: false, shiftKey: true, key: 'W', code: 'KeyW' },
        fakeXtermEl,
        false,
      ),
    ).toBe(false);
    expect(
      shouldYieldCtrlKeyToTerminal(
        { ctrlKey: true, metaKey: false, altKey: true, shiftKey: false, key: 'l', code: 'KeyL' },
        fakeXtermEl,
        false,
      ),
    ).toBe(false);
    for (const ev of [
      { ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: ',', code: 'Comma' },
      { ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: 'Tab', code: 'Tab' },
      { ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: '1', code: 'Digit1' },
    ]) {
      expect(shouldYieldCtrlKeyToTerminal(ev, fakeXtermEl, false)).toBe(false);
    }
  });
});
