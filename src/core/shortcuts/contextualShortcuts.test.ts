import { describe, expect, it } from 'vitest';

import {
  SHORTCUT_SHEET_CATALOG,
  type ShortcutContextSnapshot,
  captureEventKeycaps,
  detectActiveShortcutContext,
  matchesKeycaps,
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

    expect(matchesKeycaps(['Cmd', '1-9'], ['Cmd', '3'])).toBe(true);
    expect(matchesKeycaps(['Cmd', '1-9'], ['Cmd', '0'])).toBe(false);
    expect(matchesKeycaps(['↑', '↓', '←', '→'], ['↑'])).toBe(true);
    expect(SHORTCUT_SHEET_CATALOG.length).toBeGreaterThan(30);
  });
});
