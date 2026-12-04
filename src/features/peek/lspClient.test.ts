import { EditorState } from '@codemirror/state';
import { afterEach, describe, expect, it, vi } from 'vitest';

const ipcMocks = vi.hoisted(() => ({
  lspDetect: vi.fn(async () => [
    {
      serverId: 'typescript',
      languageLabel: 'TS/JS',
      available: true,
      running: false,
      sessionId: null,
    },
  ]),
  lspStart: vi.fn(async () => ({ sessionId: 'lsp-sess-1', reused: true })),
  lspStop: vi.fn(async () => {}),
  lspRpcSend: vi.fn(async () => {}),
  onLspRpcRecv: vi.fn(async () => () => {}),
}));

vi.mock('@/core/ipc', () => ({
  getCurrentWindowLabel: () => 'main',
  lspDetect: ipcMocks.lspDetect,
  lspStart: ipcMocks.lspStart,
  lspStop: ipcMocks.lspStop,
  lspRpcSend: ipcMocks.lspRpcSend,
  onLspRpcRecv: ipcMocks.onLspRpcRecv,
}));

import { collectLexicalCompletions } from './cmAutocomplete';
import {
  detectLspLanguageId,
  detectLspServerForPath,
  extractDefinitionTarget,
  extractLspLocations,
  formatLspHoverContent,
  fromFileUriToRelPath,
  LspClientManager,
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

  it('prunes empty diagnostics and releases cached entries when closing documents', () => {
    const client = new LspClientManager();
    const diagPayload = {
      uri: 'file:///repo/aiter/src/main.ts',
      diagnostics: [
        {
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
          severity: 1,
          message: 'Syntax error',
        },
      ],
    };
    client.ingestRpcMessageForTests({
      sessionId: 'sess-1',
      serverId: 'typescript',
      projectRoot: '/repo/aiter',
      message: JSON.stringify({ method: 'textDocument/publishDiagnostics', params: diagPayload }),
    });
    expect(client.getCachedDiagnostics('/repo/aiter', 'src/main.ts')).toHaveLength(1);

    // Empty diagnostics deletes cached entry immediately
    client.ingestRpcMessageForTests({
      sessionId: 'sess-1',
      serverId: 'typescript',
      projectRoot: '/repo/aiter',
      message: JSON.stringify({
        method: 'textDocument/publishDiagnostics',
        params: { uri: 'file:///repo/aiter/src/main.ts', diagnostics: [] },
      }),
    });
    expect(client.getCachedDiagnostics('/repo/aiter', 'src/main.ts')).toEqual([]);

    // Closing document clears any remaining cached diagnostics when no listeners remain
    client.ingestRpcMessageForTests({
      sessionId: 'sess-1',
      serverId: 'typescript',
      projectRoot: '/repo/aiter',
      message: JSON.stringify({ method: 'textDocument/publishDiagnostics', params: diagPayload }),
    });
    expect(client.getCachedDiagnostics('/repo/aiter', 'src/main.ts')).toHaveLength(1);
    client.closeDocument('/repo/aiter', 'src/main.ts');
    expect(client.getCachedDiagnostics('/repo/aiter', 'src/main.ts')).toEqual([]);
  });

  it('extracts multi-target LSP locations and auto-shuts down idle LSP sessions', async () => {
    vi.useFakeTimers();
    ipcMocks.lspStop.mockClear();

    const locs = extractLspLocations('/repo/aiter', [
      {
        uri: 'file:///repo/aiter/src/a.ts',
        range: { start: { line: 4, character: 2 }, end: { line: 4, character: 8 } },
      },
      {
        uri: 'file:///repo/aiter/src/a.ts',
        range: { start: { line: 4, character: 2 }, end: { line: 4, character: 8 } },
      },
      {
        targetUri: 'file:///repo/aiter/src/b.ts',
        targetSelectionRange: { start: { line: 9, character: 0 }, end: { line: 9, character: 5 } },
      },
    ]);
    expect(locs).toEqual([
      { relPath: 'src/a.ts', line: 5, column: 3, endLine: 5, endColumn: 9 },
      { relPath: 'src/b.ts', line: 10, column: 1, endLine: 10, endColumn: 6 },
    ]);

    const client = new LspClientManager(1_000);
    await client.openDocument('/repo/aiter', 'src/a.ts', 'export const a = 1;');
    expect(client.hasRunningSession('/repo/aiter', 'typescript')).toBe(true);
    expect(client.getActiveSessionCountForTests()).toBe(1);

    // Closing the temporary doc arms idle timer without shutting down prematurely
    client.closeDocument('/repo/aiter', 'src/a.ts');
    await vi.advanceTimersByTimeAsync(900);
    expect(ipcMocks.lspStop).not.toHaveBeenCalled();

    // Advancing past idleShutdownMs tears down unused background LSP process
    await vi.advanceTimersByTimeAsync(200);
    expect(ipcMocks.lspStop).toHaveBeenCalledWith('lsp-sess-1');
    expect(client.getActiveSessionCountForTests()).toBe(0);

    client.shutdownAll();
    vi.useRealTimers();
  });
});

afterEach(() => {
  vi.useRealTimers();
});

function TextDocFixture(text: string) {
  return EditorState.create({ doc: text }).doc;
}
