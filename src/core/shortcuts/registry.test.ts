import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ACTION_SHORTCUTS,
  formatAcceleratorKeycaps,
  isBlockedBrowserShortcut,
  matchDetachedPeekAction,
} from './registry';

describe('ACTION_SHORTCUTS registry uniqueness', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('defines zero conflicting macOS or Windows/Linux shortcut chords', () => {
    const macSeen = new Map<string, string>();
    const winSeen = new Map<string, string>();

    for (const entry of Object.values(ACTION_SHORTCUTS)) {
      const macChord = entry.macKeycap.join('+');
      const winChord = entry.winKeycap.join('+');

      expect(macSeen.get(macChord), `Mac conflict on ${macChord} for ${entry.id}`).toBeUndefined();
      expect(winSeen.get(winChord), `Win conflict on ${winChord} for ${entry.id}`).toBeUndefined();

      macSeen.set(macChord, entry.id);
      winSeen.set(winChord, entry.id);
    }
  });

  it('matches detached peek shortcuts strictly from canonical registry bindings', () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' });
    expect(
      matchDetachedPeekAction({
        key: 'Ω',
        code: 'KeyZ',
        altKey: true,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
      }),
    ).toBe('peek.toggleWordWrap');
    expect(
      matchDetachedPeekAction({
        key: 's',
        code: 'KeyS',
        altKey: false,
        metaKey: true,
        ctrlKey: false,
        shiftKey: false,
      }),
    ).toBe('peek.save');
    expect(
      matchDetachedPeekAction({
        key: '[',
        code: 'BracketLeft',
        altKey: false,
        metaKey: true,
        ctrlKey: false,
        shiftKey: false,
      }),
    ).toBe('terminal.prevTab');

    vi.stubGlobal('navigator', { platform: 'Win32' });
    expect(
      matchDetachedPeekAction({
        key: 's',
        code: 'KeyS',
        altKey: false,
        metaKey: false,
        ctrlKey: true,
        shiftKey: false,
      }),
    ).toBe('peek.save');
    expect(
      matchDetachedPeekAction({
        key: 'PageUp',
        code: 'PageUp',
        altKey: false,
        metaKey: false,
        ctrlKey: true,
        shiftKey: false,
      }),
    ).toBe('terminal.prevTab');
  });

  it('keeps Windows terminal/global shortcuts free of plain Ctrl+letter collisions', () => {
    for (const entry of Object.values(ACTION_SHORTCUTS)) {
      if (
        entry.scopes.includes('terminal') &&
        !entry.id.startsWith('peek.') &&
        entry.winKeycap.length === 2 &&
        entry.winKeycap[0] === 'Ctrl'
      ) {
        const key = entry.winKeycap[1] ?? '';
        expect(
          /^[A-Z]$/.test(key) || key === '/',
          `Windows shortcut ${entry.id} (${entry.winKeycap.join('+')}) collides with terminal control key`,
        ).toBe(false);
      }
    }
  });

  it('blocks dangerous WebView2 shortcuts and formats CmdOrCtrl keycaps cleanly', () => {
    expect(
      isBlockedBrowserShortcut(
        { key: 'F5', code: 'F5', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false },
        false,
        true,
      ),
    ).toBe(true);
    expect(
      isBlockedBrowserShortcut(
        { key: 'F12', code: 'F12', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false },
        false,
        false,
      ),
    ).toBe(true);
    expect(
      isBlockedBrowserShortcut(
        { key: 'F5', code: 'F5', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false },
        true,
        false,
      ),
    ).toBe(false);
    expect(formatAcceleratorKeycaps('CmdOrCtrl+Shift+Space', false)).toEqual([
      'Ctrl',
      'Shift',
      'Space',
    ]);
    expect(formatAcceleratorKeycaps('CmdOrCtrl+Shift+Space', true)).toEqual([
      'Cmd',
      'Shift',
      'Space',
    ]);
  });
});
