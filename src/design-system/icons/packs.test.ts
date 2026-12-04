import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { BUILTIN_SKINS } from '@/skins';
import { ICON_PACKS, REGISTERED_ICON_PACK_IDS, SEMANTIC_ICON_IDS, SkinIcon } from './index';

const EXPECTED_PACK_IDS = [
  'obsidian-pro',
  'titanium-field',
  'ceramic-studio',
  'nordic-frost',
  'botanical-moss',
  'rose-dusk',
  'carta-eink',
  'famicom-arcade',
  'retro-pixel',
  'cyber-neon',
  'crt-hacker',
  'warm-paper',
];

describe('bespoke skin icon packs', () => {
  it('registers all 12 independent SVG icon packs', () => {
    for (const packId of EXPECTED_PACK_IDS) {
      expect(REGISTERED_ICON_PACK_IDS).toContain(packId);
    }
  });

  it('implements every semantic icon ID across all registered packs', () => {
    expect(SEMANTIC_ICON_IDS).toHaveLength(72);
    for (const packId of EXPECTED_PACK_IDS) {
      const pack = ICON_PACKS[packId];
      expect(pack).toBeDefined();
      if (!pack) continue;
      for (const iconId of SEMANTIC_ICON_IDS) {
        expect(typeof pack[iconId]).toBe('function');
      }
    }
  });

  it('ensures every built-in skin maps to a registered icon pack', () => {
    for (const skin of BUILTIN_SKINS) {
      expect(REGISTERED_ICON_PACK_IDS).toContain(skin.icons.packId);
    }
  });

  it('gives advanced settings and device link their own small navigation glyphs', () => {
    for (const packId of EXPECTED_PACK_IDS) {
      const pack = ICON_PACKS[packId];
      expect(pack?.['settings-advanced']).toBeTypeOf('function');
      if (!pack) continue;
      const draw = (name: 'settings-advanced' | 'settings' | 'peer-link' | 'peer-kvm') =>
        renderToString(createElement(pack[name], { size: 14 }));
      expect(draw('settings-advanced')).not.toBe(draw('settings'));
      expect(draw('peer-link')).not.toBe(draw('peer-kvm'));
    }
  });

  it('renders icons with aria-hidden and without native SVG <title> tooltips', () => {
    for (const packId of EXPECTED_PACK_IDS) {
      for (const name of ['sidebar-toggle', 'cli-claude', 'peer-link', 'peer-kvm'] as const) {
        const html = renderToString(createElement(SkinIcon, { name, packId }));
        expect(html).toContain('aria-hidden="true"');
        expect(html).not.toContain('<title');
      }
    }
  });
});
