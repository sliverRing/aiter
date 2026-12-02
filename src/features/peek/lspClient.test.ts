import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { collectLexicalCompletions } from './cmAutocomplete';
import {
  detectLspLanguageId,
  detectLspServerForPath,
  extractDefinitionTarget,
  formatLspHoverContent,
  fromFileUriToRelPath,
  mapLspCompletionItem,
  mapLspDiagnosticsToCm,
  normalizeFileUriKey,
  toFileUri,
} from './lspClient';

describe('cmAutocomplete and lspClient helpers', () => {
  it('collects language keywords and document tokens without duplicating typed prefix', () => {
    const doc = 'export function computeScore(alphaBeta: number) { return alphaBeta + 1; }\n';
    const items = collectLexicalCompletions(doc, 'src/score.ts', 'comp');
    const labels = items.map((item) => item.label);
    expect(labels).toContain('export');
    expect(labels).toContain('computeScore');
    expect(labels).toContain('alphaBeta');

    const exactFiltered = collectLexicalCompletions(doc, 'src/score.ts', 'computeScore');
    expect(exactFiltered.some((item) => item.label === 'computeScore')).toBe(false);
  });

  it('detects LSP server ids and converts project paths to and from file URIs', () => {
    expect(detectLspServerForPath('src/App.tsx')).toBe('typescript');
    expect(detectLspLanguageId('src/App.tsx')).toBe('typescriptreact');
    expect(detectLspServerForPath('src-tauri/src/lib.rs')).toBe('rust');
    expect(detectLspServerForPath('scripts/tool.py')).toBe('python');
    expect(detectLspServerForPath('cmd/main.go')).toBe('go');
    expect(detectLspServerForPath('native/core.cpp')).toBe('clangd');
    expect(detectLspServerForPath('.github/ci.yml')).toBe('yaml');
    expect(detectLspServerForPath('package.json')).toBe('json');
    expect(detectLspServerForPath('README.md')).toBeNull();

    const uri = toFileUri('/repo/my app', 'src/hello world.ts');
    expect(uri).toBe('file:///repo/my%20app/src/hello%20world.ts');
    expect(fromFileUriToRelPath('/repo/my app', uri)).toBe('src/hello world.ts');
    expect(fromFileUriToRelPath('/repo/my app', 'file:///other/file.ts')).toBeNull();
  });

  it('normalizes Windows verbatim, drive-root, c%3A, and localhost file URIs consistently', () => {
    expect(toFileUri('\\\\?\\C:\\Users\\Alice\\My Repo\\', 'src\\App.tsx')).toBe(
      'file:///C:/Users/Alice/My%20Repo/src/App.tsx',
    );
    expect(toFileUri('C:\\', 'main.ts')).toBe('file:///C:/main.ts');
    expect(toFileUri('C:\\', '')).toBe('file:///C:/');

    expect(
      fromFileUriToRelPath(
        'C:\\Users\\Alice\\My Repo',
        'file:///c%3A/Users/Alice/My%20Repo/src/App.tsx',
      ),
    ).toBe('src/App.tsx');
    expect(
      fromFileUriToRelPath(
        '\\\\?\\C:\\Users\\Alice\\My Repo',
        'file://localhost/C:/users/alice/my%20repo/src/Types.ts',
      ),
    ).toBe('src/Types.ts');
    expect(fromFileUriToRelPath('C:\\', 'file:///c%3A/src/App.tsx')).toBe('src/App.tsx');
    expect(fromFileUriToRelPath('C:\\', 'file:///C:/')).toBe('');

    expect(normalizeFileUriKey('file:///C:/Users/Alice/Repo/src/App.tsx')).toBe(
      'file:///c:/users/alice/repo/src/app.tsx',
    );
    expect(normalizeFileUriKey('file://localhost/c%3A/Users/Alice/Repo/src/App.tsx')).toBe(
      'file:///c:/users/alice/repo/src/app.tsx',
    );
    expect(normalizeFileUriKey('file:////?/C:/Users/Alice/Repo/src/App.tsx')).toBe(
      'file:///c:/users/alice/repo/src/app.tsx',
    );
  });

  it('maps LSP completion, hover markdown, diagnostics, and definition targets cleanly', () => {
    const comp = mapLspCompletionItem({
      label: 'useState',
      detail: 'function useState<S>()',
      kind: 3,
      insertText: 'useState',
    });
    expect(comp.label).toBe('useState');
    expect(comp.type).toBe('function');

    expect(
      formatLspHoverContent({
        contents: { kind: 'markdown', value: '```ts\nconst x: number\n```' },
      }),
    ).toContain('const x: number');
    expect(formatLspHoverContent({ contents: ['a', { value: 'b' }] })).toBe('a\n\nb');

    const doc = TextDocFixture('const x: number = "bad";\nconst y = 2;\n');
    const diags = mapLspDiagnosticsToCm(doc, [
      {
        range: { start: { line: 0, character: 6 }, end: { line: 0, character: 7 } },
        severity: 1,
        source: 'ts',
        message: 'Type string is not assignable to type number',
      },
      {
        range: { start: { line: 1, character: 6 }, end: { line: 1, character: 7 } },
        severity: 2,
        message: 'Unused variable y',
      },
    ]);
    expect(diags).toHaveLength(2);
    expect(diags[0]?.severity).toBe('error');
    expect(diags[1]?.severity).toBe('warning');

    const def1 = extractDefinitionTarget('/repo/aiter', {
      uri: 'file:///repo/aiter/src/types.ts',
      range: { start: { line: 11, character: 4 }, end: { line: 11, character: 12 } },
    });
    expect(def1).toEqual({ relPath: 'src/types.ts', line: 12, col: 5 });

    const defLink = extractDefinitionTarget('/repo/aiter', [
      {
        targetUri: 'file:///repo/aiter/src/other.ts',
        targetSelectionRange: {
          start: { line: 3, character: 0 },
          end: { line: 3, character: 6 },
        },
      },
    ]);
    expect(defLink).toEqual({ relPath: 'src/other.ts', line: 4, col: 1 });
  });
});

function TextDocFixture(text: string) {
  return EditorState.create({ doc: text }).doc;
}
