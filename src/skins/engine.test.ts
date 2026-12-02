import { beforeEach, describe, expect, it } from 'vitest';

import { hexToRgbChannels, projectScopedSkinVars, projectSkinToCssVars } from './engine';
import { cyberNeonSkin } from './presets/cyber-neon';
import { famicomArcadeSkin } from './presets/famicom-arcade';
import { obsidianProSkin } from './presets/obsidian-pro';
import { BUILTIN_SKINS, SKIN_FAMILIES } from './presets/registry';
import { titaniumFieldSkin } from './presets/titanium-field';
import { useSkinStore } from './store';

function relativeLuminance(hex: string): number {
  const channels = hexToRgbChannels(hex)
    .split(' ')
    .map((part) => Number.parseInt(part, 10) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const [r = 0, g = 0, b = 0] = channels;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('skin engine & store', () => {
  beforeEach(async () => {
    await useSkinStore.getState().setSkin(obsidianProSkin);
  });

  it('converts 6-char and 3-char hex colors into RGB triplets', () => {
    expect(hexToRgbChannels('#0E1014')).toBe('14 16 20');
    expect(hexToRgbChannels('#FFF')).toBe('255 255 255');
  });

  it('projects frosted opacities in glass mode and solid fallback when glass is off', () => {
    const glassVars = projectSkinToCssVars(obsidianProSkin, {
      glassEnabled: true,
      fxEnabled: true,
    });
    expect(glassVars['--opacity-sidebar']).toBe(String(obsidianProSkin.glass.sidebarOpacity));
    expect(glassVars['--opacity-chrome']).toBe('0.42');
    expect(glassVars['--rgb-accent']).toBe('94 129 172');
    expect(glassVars['--rgb-scrollbar-thumb']).toBe('230 234 242');
    expect(glassVars['--glass-blur']).toBe(`${obsidianProSkin.glass.blurPx}px`);

    const solidVars = projectSkinToCssVars(obsidianProSkin, {
      glassEnabled: false,
      fxEnabled: false,
    });
    expect(solidVars['--opacity-sidebar']).toBe('1');
    expect(solidVars['--opacity-chrome']).toBe('1');
    expect(solidVars['--opacity-surface']).toBe('1');
    expect(solidVars['--glass-blur']).toBe('0px');
    expect(solidVars['--glass-saturate']).toBe('100%');
  });

  it('projects Famicom Arcade typography, badge font, and hardware colors', () => {
    const vars = projectSkinToCssVars(famicomArcadeSkin, {
      glassEnabled: true,
      fxEnabled: true,
    });
    expect(vars['--font-display']).toContain('Chakra Petch');
    expect(vars['--font-badge']).toContain('Silkscreen');
    expect(vars['--rgb-accent']).toBe('142 27 42');
  });

  it('projects isolated Tailwind @theme variables for scoped skin previews', () => {
    const darkScoped = projectScopedSkinVars(cyberNeonSkin, {
      glassEnabled: true,
      fxEnabled: true,
    });
    expect(darkScoped['--color-sidebar']).toBe(cyberNeonSkin.tokens.bgSidebar);
    expect(darkScoped['--color-terminal']).toBe(cyberNeonSkin.tokens.bgTerminal);
    expect(darkScoped['--color-primary']).toBe(cyberNeonSkin.tokens.textPrimary);
    expect(darkScoped['--color-accent']).toBe(cyberNeonSkin.tokens.accent);
    expect(darkScoped['--color-accent-alt']).toBe(cyberNeonSkin.tokens.accentAlt);
  });

  it('projects Titanium Field warm tungsten palette, CNC chamfer radii, and mono badge font', () => {
    const glassVars = projectSkinToCssVars(titaniumFieldSkin, {
      glassEnabled: true,
      fxEnabled: true,
    });
    expect(glassVars['--rgb-bg-app']).toBe('22 21 20');
    expect(glassVars['--rgb-bg-terminal']).toBe('14 13 12');
    expect(glassVars['--rgb-bg-surface']).toBe('34 32 30');
    expect(glassVars['--rgb-accent']).toBe('235 94 40');
    expect(glassVars['--rgb-accent-alt']).toBe('223 160 78');
    expect(glassVars['--radius-sm']).toBe('4px');
    expect(glassVars['--radius-md']).toBe('6px');
    expect(glassVars['--font-badge']).toContain('JetBrains Mono');

    const anodizedSolidVars = projectSkinToCssVars(titaniumFieldSkin, {
      glassEnabled: false,
      fxEnabled: false,
    });
    expect(anodizedSolidVars['--opacity-surface']).toBe('1');
    expect(anodizedSolidVars['--glass-blur']).toBe('0px');
  });

  it('groups skins into independent families with optional dual variants only for Obsidian', () => {
    expect(BUILTIN_SKINS).toHaveLength(13);
    expect(SKIN_FAMILIES).toHaveLength(12);
    const obsidian = SKIN_FAMILIES.find((f) => f.id === 'obsidian');
    expect(obsidian?.variants).toHaveLength(2);
    for (const family of SKIN_FAMILIES.filter((f) => f.id !== 'obsidian')) {
      expect(family.variants).toHaveLength(1);
    }
  });

  it('supports live skin preview with cancel rollback and commit', async () => {
    await useSkinStore.getState().previewSkinById('cyber-neon');
    expect(useSkinStore.getState().activeSkin.meta.id).toBe('cyber-neon');
    expect(useSkinStore.getState().committedSkin.meta.id).toBe('obsidian-pro');
    expect(useSkinStore.getState().isPreviewing).toBe(true);

    await useSkinStore.getState().cancelPreview();
    expect(useSkinStore.getState().activeSkin.meta.id).toBe('obsidian-pro');
    expect(useSkinStore.getState().isPreviewing).toBe(false);

    await useSkinStore.getState().previewSkinById('famicom-arcade');
    useSkinStore.getState().commitPreview();
    expect(useSkinStore.getState().committedSkin.meta.id).toBe('famicom-arcade');
    expect(useSkinStore.getState().isPreviewing).toBe(false);
  });

  it('meets WCAG AA (>= 4.5:1) contrast on primary text across all built-in skins', () => {
    for (const skin of BUILTIN_SKINS) {
      expect(contrastRatio(skin.tokens.textPrimary, skin.tokens.bgTerminal)).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(contrastRatio(skin.tokens.textPrimary, skin.tokens.bgSidebar)).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });

  it('meets WCAG AA (>= 4.5:1) contrast across terminal foreground and polarity-aware ANSI 16 slots for all skins', () => {
    const sharedFgAnsiKeys = [
      'red',
      'green',
      'yellow',
      'blue',
      'magenta',
      'cyan',
      'brightBlack',
      'brightRed',
      'brightGreen',
      'brightYellow',
      'brightBlue',
      'brightMagenta',
      'brightCyan',
    ] as const;

    for (const skin of BUILTIN_SKINS) {
      expect(
        contrastRatio(skin.terminal.foreground, skin.terminal.background),
      ).toBeGreaterThanOrEqual(7);
      if (skin.meta.mode === 'light') {
        expect(contrastRatio(skin.terminal.black, skin.terminal.background)).toBeGreaterThanOrEqual(
          10,
        );
        expect(contrastRatio(skin.terminal.black, skin.terminal.white)).toBeGreaterThanOrEqual(10);
        expect(
          contrastRatio(skin.terminal.black, skin.terminal.brightWhite),
        ).toBeGreaterThanOrEqual(12);
      } else {
        expect(contrastRatio(skin.terminal.white, skin.terminal.background)).toBeGreaterThanOrEqual(
          7,
        );
        expect(
          contrastRatio(skin.terminal.brightWhite, skin.terminal.background),
        ).toBeGreaterThanOrEqual(10);
      }
      for (const key of sharedFgAnsiKeys) {
        expect(
          contrastRatio(skin.terminal[key], skin.terminal.background),
          `${skin.meta.id}.terminal.${key}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('maintains readable contrast across all 14 CodeMirror syntax tokens on drawer surfaces', () => {
    const syntaxKeys = [
      'keyword',
      'controlKeyword',
      'string',
      'regexp',
      'number',
      'constant',
      'function',
      'macroName',
      'type',
      'tag',
      'property',
      'variable',
      'operator',
    ] as const;

    for (const skin of BUILTIN_SKINS) {
      for (const key of syntaxKeys) {
        expect(
          contrastRatio(skin.editor[key], skin.tokens.bgDrawer),
          `${skin.meta.id}.editor.${key}`,
        ).toBeGreaterThanOrEqual(4.2);
      }
      expect(
        contrastRatio(skin.editor.comment, skin.tokens.bgDrawer),
        `${skin.meta.id}.editor.comment`,
      ).toBeGreaterThanOrEqual(3);
    }
  });

  it('includes Windows UI/CJK and monospaced font fallbacks in every preset (WIN-SKIN-05)', () => {
    for (const skin of BUILTIN_SKINS) {
      expect(skin.typography.uiFont, `${skin.meta.id}.uiFont`).toContain('Microsoft YaHei');
      expect(skin.typography.displayFont, `${skin.meta.id}.displayFont`).toContain(
        'Microsoft YaHei',
      );
      expect(skin.typography.monoFontFallback, `${skin.meta.id}.monoFontFallback`).toContain(
        'Cascadia Mono',
      );
      expect(skin.typography.monoFontFallback, `${skin.meta.id}.monoFontFallback`).toContain(
        'Consolas',
      );
    }
  });
});
