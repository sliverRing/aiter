import { describe, expect, it } from 'vitest';

import { isActionAllowedInScope, resolveActiveFocusScope } from './focusScope';
import { ACTION_SHORTCUTS, type ActionId } from './registry';

function fakeEl(matches: string[]) {
  return {
    closest: (selector: string) => (matches.includes(selector) ? {} : null),
  };
}

describe('Focus-Scoped shortcuts', () => {
  it('resolves priority modal > editor > grid > sidebar > terminal', () => {
    expect(
      resolveActiveFocusScope({
        activeElement: fakeEl(['.cm-editor', '[data-focus-scope="grid"]']),
        hasBlockingModal: true,
        peekOpen: true,
        peekPresentation: 'overlay',
      }),
    ).toBe('modal');

    expect(
      resolveActiveFocusScope({
        activeElement: fakeEl(['.cm-editor']),
        hasBlockingModal: false,
        peekOpen: true,
        peekPresentation: 'pinned',
      }),
    ).toBe('editor');

    expect(
      resolveActiveFocusScope({
        activeElement: fakeEl(['[data-focus-scope="grid"]']),
        hasBlockingModal: false,
        peekOpen: true,
        peekPresentation: 'pinned',
      }),
    ).toBe('grid');

    expect(
      resolveActiveFocusScope({
        activeElement: fakeEl(['[data-focus-scope="sidebar"]']),
        hasBlockingModal: false,
        peekOpen: false,
        peekPresentation: 'overlay',
      }),
    ).toBe('sidebar');

    expect(
      resolveActiveFocusScope({
        activeElement: null,
        hasBlockingModal: false,
        peekOpen: false,
        peekPresentation: 'overlay',
      }),
    ).toBe('terminal');
  });

  it('prevents terminal-only splits/find from overriding editor focus while routing Cmd+W/Cmd+T in tab windows', () => {
    expect(isActionAllowedInScope('terminal.splitRight', 'editor')).toBe(false);
    expect(isActionAllowedInScope('terminal.splitDown', 'editor')).toBe(false);
    expect(isActionAllowedInScope('terminal.find', 'editor')).toBe(false);
    expect(isActionAllowedInScope('terminal.closePane', 'modal')).toBe(false);
    expect(isActionAllowedInScope('terminal.closePane', 'editor')).toBe(true);
    expect(isActionAllowedInScope('terminal.closePane', 'grid')).toBe(true);
    expect(isActionAllowedInScope('peek.toggleWordWrap', 'editor')).toBe(true);

    expect(isActionAllowedInScope('terminal.splitRight', 'terminal')).toBe(true);
    expect(isActionAllowedInScope('terminal.find', 'terminal')).toBe(true);
    expect(isActionAllowedInScope('terminal.closePane', 'terminal')).toBe(true);
    expect(isActionAllowedInScope('peek.save', 'editor')).toBe(true);
    expect(isActionAllowedInScope('workspace.quickOpen', 'editor')).toBe(true);
  });

  it('declares non-empty scopes for every registered ActionId', () => {
    const ids = Object.keys(ACTION_SHORTCUTS) as ActionId[];
    expect(ids.length).toBeGreaterThan(20);
    for (const id of ids) {
      expect(ACTION_SHORTCUTS[id].scopes.length).toBeGreaterThan(0);
    }
  });
});
