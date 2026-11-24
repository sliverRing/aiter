import { describe, expect, it } from 'vitest';

import { ACTION_SHORTCUTS } from './registry';

describe('ACTION_SHORTCUTS registry uniqueness', () => {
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
});
