import { describe, expect, it } from 'vitest';

import type { CliIconId } from '@/core/contracts/generated';
import { CLI_BRAND_LABELS, renderCliBrandPaths } from './cliBrands';
import { obsidianProIcons } from './packs/obsidian-pro';

const CLI_ICON_IDS: readonly CliIconId[] = [
  'cli-claude',
  'cli-codex',
  'cli-antigravity',
  'cli-aider',
  'cli-opencode',
  'cli-shell',
  'cli-custom',
];

describe('CLI brand vector SSOT', () => {
  it('defines labels, paths, and pack entries for every CLI icon ID', () => {
    for (const id of CLI_ICON_IDS) {
      expect(CLI_BRAND_LABELS[id].trim().length).toBeGreaterThan(0);
      expect(renderCliBrandPaths(id)).toBeTruthy();
      expect(typeof obsidianProIcons[id]).toBe('function');
    }
  });
});
