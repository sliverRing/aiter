import { describe, expect, it } from 'vitest';

import { isAltGraphEvent } from '@/core/shortcuts/registry';
import {
  shouldHandleGlobalDigitIndex,
  shouldHandleGlobalZoomOut,
  shouldYieldCtrlKeyToTerminal,
} from './useGlobalShortcuts';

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

describe('isAltGraphEvent', () => {
  it('treats AltGraph modifier and printable Ctrl+Alt symbols as AltGr on Windows/Linux', () => {
    expect(
      isAltGraphEvent(
        {
          key: 'ł',
          ctrlKey: true,
          altKey: true,
          metaKey: false,
          getModifierState: (mod) => mod === 'AltGraph',
        },
        false,
      ),
    ).toBe(true);
    for (const key of ['@', '{', '[', '\\', '€', 'Dead']) {
      expect(isAltGraphEvent({ key, ctrlKey: true, altKey: true, metaKey: false }, false)).toBe(
        true,
      );
    }
  });

  it('does not block legitimate Ctrl+Alt letter shortcuts or macOS Option+Ctrl combos', () => {
    expect(isAltGraphEvent({ key: 'l', ctrlKey: true, altKey: true, metaKey: false }, false)).toBe(
      false,
    );
    expect(isAltGraphEvent({ key: 'm', ctrlKey: true, altKey: true, metaKey: false }, false)).toBe(
      false,
    );
    expect(
      isAltGraphEvent(
        {
          key: '@',
          ctrlKey: true,
          altKey: true,
          metaKey: false,
          getModifierState: () => true,
        },
        true,
      ),
    ).toBe(false);
  });
});

describe('Windows/Linux Ctrl+Shift control chord passthrough (COMPAT-03)', () => {
  it('releases Ctrl+Shift+- (Ctrl+_) and Ctrl+Shift+2/6 (Ctrl+@/Ctrl+^) on Windows/Linux', () => {
    expect(
      shouldHandleGlobalZoomOut({ altKey: false, shiftKey: true, key: '_', code: 'Minus' }, false),
    ).toBe(false);
    expect(
      shouldHandleGlobalZoomOut({ altKey: false, shiftKey: false, key: '-', code: 'Minus' }, false),
    ).toBe(true);
    expect(shouldHandleGlobalDigitIndex({ shiftKey: true, code: 'Digit2' }, false)).toBe(false);
    expect(shouldHandleGlobalDigitIndex({ shiftKey: true, code: 'Digit6' }, false)).toBe(false);
    expect(shouldHandleGlobalDigitIndex({ shiftKey: false, code: 'Digit2' }, false)).toBe(true);
  });
});
