import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  captureEventKeycaps,
  detectActiveShortcutContext,
  matchesKeycaps,
  SHORTCUT_SHEET_CATALOG,
  type ShortcutContextSnapshot,
} from './contextualShortcuts';

const BASE_SNAPSHOT: ShortcutContextSnapshot = {
  workspaceKind: 'local-project',
  hasProject: true,
  sidebarCollapsed: false,
  sidebarView: 'tree',
  peekOpen: false,
  peekPresentation: 'overlay',
  activeWorkbenchKind: null,
  focusedTerminalIsSsh: false,
  activeDomZone: null,
};

describe('contextualShortcuts scene detection and key-chord matching', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('resolves all 6 active workspace scenes accurately', () => {
    expect(
      detectActiveShortcutContext({
        ...BASE_SNAPSHOT,
        workspaceKind: 'welcome',
        hasProject: false,
      }),
    ).toBe('welcome');

    expect(
      detectActiveShortcutContext({
        ...BASE_SNAPSHOT,
        activeDomZone: 'database',
      }),
    ).toBe('database');

    expect(
      detectActiveShortcutContext({
        ...BASE_SNAPSHOT,
        sidebarView: 'database',
      }),
    ).toBe('database');

    expect(
      detectActiveShortcutContext({
        ...BASE_SNAPSHOT,
        peekOpen: true,
        peekPresentation: 'expanded',
        activeWorkbenchKind: 'code',
      }),
    ).toBe('code');

    expect(
      detectActiveShortcutContext({
        ...BASE_SNAPSHOT,
        sidebarView: 'changes',
      }),
    ).toBe('git');

    expect(
      detectActiveShortcutContext({
        ...BASE_SNAPSHOT,
        focusedTerminalIsSsh: true,
      }),
    ).toBe('remote');

    expect(detectActiveShortcutContext(BASE_SNAPSHOT)).toBe('terminal');
  });

  it('captures key chords and matches range and arrow shortcut entries', () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' });
    expect(
      captureEventKeycaps({
        key: 'Meta',
        code: 'MetaLeft',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBeNull();

    const chord = captureEventKeycaps({
      key: 'd',
      code: 'KeyD',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: true,
    });
    expect(chord).toEqual(['Cmd', 'Shift', 'D']);

    vi.stubGlobal('navigator', { platform: 'Linux x86_64' });
    expect(
      captureEventKeycaps({
        key: 'd',
        code: 'KeyD',
        metaKey: false,
        ctrlKey: true,
        altKey: false,
        shiftKey: true,
      }),
    ).toEqual(['Ctrl', 'Shift', 'D']);

    expect(matchesKeycaps(['Cmd', '1-9'], ['Cmd', '3'])).toBe(true);
    expect(matchesKeycaps(['Cmd', '1-9'], ['Cmd', '0'])).toBe(false);
    expect(matchesKeycaps(['↑', '↓', '←', '→'], ['↑'])).toBe(true);
    expect(SHORTCUT_SHEET_CATALOG.length).toBeGreaterThan(30);
  });
});
