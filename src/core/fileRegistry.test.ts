import { describe, expect, it } from 'vitest';

import { isLocalDbFilePath, resolveFileMetadata, resolveLocalDbEngine } from './fileRegistry';
import { isImeComposing } from './shortcuts/ime';

describe('fileRegistry', () => {
  it('detects local SQLite and DuckDB file paths consistently', () => {
    expect(isLocalDbFilePath('data/app.sqlite')).toBe(true);
    expect(isLocalDbFilePath('data/app.sqlite3')).toBe(true);
    expect(isLocalDbFilePath('data/local.db')).toBe(true);
    expect(isLocalDbFilePath('analytics/warehouse.duckdb')).toBe(true);
    expect(isLocalDbFilePath('src/index.ts')).toBe(false);

    expect(resolveLocalDbEngine('analytics/warehouse.duckdb')).toBe('duckdb');
    expect(resolveLocalDbEngine('data/local.db')).toBe('sqlite');
    expect(resolveLocalDbEngine('README.md')).toBeNull();
  });

  it('resolves language label, preview kind, and LSP metadata from a single table', () => {
    expect(resolveFileMetadata('src/App.tsx')).toMatchObject({
      languageLabel: 'TSX',
      lspServerId: 'typescript',
      lspLanguageId: 'typescriptreact',
    });
    expect(resolveFileMetadata('docs/guide.md')).toMatchObject({
      languageLabel: 'Markdown',
      previewKind: 'markdown',
    });
    expect(resolveFileMetadata('Dockerfile.prod')?.languageLabel).toBe('Dockerfile');
    expect(resolveFileMetadata('.env.local')?.languageLabel).toBe('Dotenv');
    expect(resolveFileMetadata('components/App.vue')?.languageLabel).toBe('Vue');
  });

  it('detects IME composition across nativeEvent and keyCode 229', () => {
    expect(isImeComposing({ keyCode: 229, nativeEvent: { isComposing: false } })).toBe(true);
    expect(isImeComposing({ keyCode: 13, nativeEvent: { isComposing: true } })).toBe(true);
    expect(isImeComposing({ keyCode: 13, isComposing: true })).toBe(true);
    expect(
      isImeComposing({ keyCode: 13, isComposing: false, nativeEvent: { isComposing: false } }),
    ).toBe(false);
  });
});
