import { describe, expect, it } from 'vitest';

import { FILE_ICON_KINDS, FILE_ICON_META, resolveFileIconKind } from './fileTypeResolver';

describe('resolveFileIconKind', () => {
  it('defines tone and label metadata for every icon kind', () => {
    for (const kind of FILE_ICON_KINDS) {
      expect(FILE_ICON_META[kind]).toBeDefined();
      expect(FILE_ICON_META[kind].label.length).toBeGreaterThan(0);
    }
  });

  it('distinguishes all project root and config files cleanly', () => {
    expect(resolveFileIconKind('.gitignore')).toBe('git');
    expect(resolveFileIconKind('biome.json')).toBe('lint');
    expect(resolveFileIconKind('index.html')).toBe('html');
    expect(resolveFileIconKind('package.json')).toBe('package');
    expect(resolveFileIconKind('pnpm-lock.yaml')).toBe('lock');
    expect(resolveFileIconKind('tsconfig.json')).toBe('tsconfig');
    expect(resolveFileIconKind('tsconfig.node.json')).toBe('tsconfig');
    expect(resolveFileIconKind('vite.config.ts')).toBe('vite');
    expect(resolveFileIconKind('vitest.config.ts')).toBe('test');
    expect(resolveFileIconKind('Cargo.toml')).toBe('cargo');
    expect(resolveFileIconKind('Cargo.lock')).toBe('lock');
  });

  it('resolves language, stylesheet, asset, and data extensions', () => {
    expect(resolveFileIconKind('src/main.rs')).toBe('rust');
    expect(resolveFileIconKind('src/App.tsx')).toBe('react');
    expect(resolveFileIconKind('src/skins/engine.ts')).toBe('typescript');
    expect(resolveFileIconKind('src/design-system/tokens/base.css')).toBe('css');
    expect(resolveFileIconKind('scripts/check-i18n.mjs')).toBe('javascript');
    expect(resolveFileIconKind('Dockerfile.prod')).toBe('docker');
    expect(resolveFileIconKind('.env.local')).toBe('env');
    expect(resolveFileIconKind('README.md')).toBe('markdown');
    expect(resolveFileIconKind('logo.svg')).toBe('svg');
    expect(resolveFileIconKind('banner.webp')).toBe('image');
    expect(resolveFileIconKind('font.woff2')).toBe('font');
    expect(resolveFileIconKind('schema.sql')).toBe('sql');
    expect(resolveFileIconKind('metrics.csv')).toBe('csv');
    expect(resolveFileIconKind('manual.pdf')).toBe('pdf');
    expect(resolveFileIconKind('bundle.tar.gz')).toBe('archive');
    expect(resolveFileIconKind('notes.txt')).toBe('text');
  });

  it('applies lock/test precedence, case insensitivity, and fallbacks', () => {
    expect(resolveFileIconKind('src/skins/engine.test.ts')).toBe('test');
    expect(resolveFileIconKind('server/handler_test.go')).toBe('test');
    expect(resolveFileIconKind('custom.lock')).toBe('lock');
    expect(resolveFileIconKind('LICENSE')).toBe('license');
    expect(resolveFileIconKind('.unknownrc')).toBe('toml');
    expect(resolveFileIconKind('Makefile')).toBe('shell');
    expect(resolveFileIconKind('BINARYFILE')).toBe('generic');
  });
});
