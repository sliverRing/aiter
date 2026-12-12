import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  abbreviatePath,
  decodeEscapeSequence,
  expandSnippetBody,
  formatCodeSnippet,
  formatFileRef,
  formatImagePasteRef,
  formatLineRef,
  inferCodeFenceLang,
  quoteFilePathForCli,
  quoteShellArg,
  trimSelectionTrailingSpaces,
  wrapBracketedPaste,
} from './templates';

describe('templates helpers', () => {
  beforeEach(() => vi.stubGlobal('navigator', { platform: 'Linux x86_64' }));
  afterEach(() => vi.unstubAllGlobals());

  it('uses Windows shell quoting for file, image and line references on Windows', () => {
    vi.stubGlobal('navigator', { platform: 'Win32' });
    const rel = 'src/my file.ts';
    const abs = 'C:/repo/src/my file.ts';
    expect(formatFileRef('{{relPath}} ', rel, abs)).toBe('"src/my file.ts" ');
    expect(formatImagePasteRef('path', '@{{relPath}} ', '/tmp/my shot/a.png')).toBe(
      '"/tmp/my shot/a.png" ',
    );
    expect(formatLineRef('{{relPath}}:{{startLine}}-{{endLine}} ', rel, abs, 8, 5)).toBe(
      '"src/my file.ts":5-8 ',
    );
  });

  it('formats standard and spaced paths cleanly for @-prefixed templates', () => {
    expect(formatFileRef('@{{relPath}} ', 'src/app.ts', '/repo/src/app.ts')).toBe('@src/app.ts ');
    expect(formatFileRef('@{{relPath}} ', 'src/my file.ts', '/repo/src/my file.ts')).toBe(
      '@"src/my file.ts" ',
    );
  });

  it('shell-quotes spaced paths when template is not @-prefixed', () => {
    expect(formatFileRef('{{relPath}} ', 'src/my file.ts', '/repo/src/my file.ts')).toBe(
      "'src/my file.ts' ",
    );
    expect(quoteFilePathForCli('C:\\work\\src\\app.ts', false)).toBe('C:/work/src/app.ts');
    expect(quoteFilePathForCli('C:\\My Docs\\app file.ts', true)).toBe('"C:/My Docs/app file.ts"');
  });

  it('decodes CLI escape sequences and wraps bracketed paste safely', () => {
    expect(decodeEscapeSequence('\\x1b[13;2u')).toBe('\x1b[13;2u');
    expect(decodeEscapeSequence('\\x1b\\r')).toBe('\x1b\r');
    expect(decodeEscapeSequence('\\n')).toBe('\n');
    expect(wrapBracketedPaste('hello\x1b[201~world')).toBe('\x1b[200~helloworld\x1b[201~');
    expect(trimSelectionTrailingSpaces('foo   \nbar\t \nbaz')).toBe('foo\nbar\nbaz');
  });

  it('formats pasted screenshot paths and expands deterministic snippet variables', () => {
    expect(formatImagePasteRef('template', '@{{relPath}} ', '/tmp/my shot/a.png')).toBe(
      '@"/tmp/my shot/a.png" ',
    );
    expect(formatImagePasteRef('path', '@{{relPath}} ', '/tmp/my shot/a.png')).toBe(
      "'/tmp/my shot/a.png' ",
    );
    const expanded = expandSnippetBody('Branch {{branch}}:\n{{changedFiles}}\nRef {{relPath}}', {
      branch: 'main',
      changedFiles: ['src/App.tsx'],
      relPath: 'src/App.tsx',
    });
    expect(expanded).toBe('Branch main:\n- src/App.tsx\nRef src/App.tsx');
  });

  it('abbreviates home directories cleanly', () => {
    expect(abbreviatePath('/Users/alice/projects/aiter')).toBe('~/projects/aiter');
    expect(abbreviatePath('/home/alice/projects/aiter')).toBe('~/projects/aiter');
    expect(abbreviatePath('C:\\Users\\Alice')).toBe('~');
    expect(abbreviatePath('C:\\Users\\Alice\\work\\repo')).toBe('~/work/repo');
    expect(abbreviatePath('\\\\?\\C:\\Users\\Alice\\app')).toBe('~/app');
    expect(abbreviatePath('/Volumes/SSD/aiter')).toBe('/Volumes/SSD/aiter');
  });

  it('formats single-line, multi-line, and spaced line references cleanly', () => {
    expect(
      formatLineRef(
        '@{{relPath}}:{{startLine}}-{{endLine}} ',
        'src/auth.ts',
        '/repo/src/auth.ts',
        12,
        28,
      ),
    ).toBe('@src/auth.ts:12-28 ');
    expect(
      formatLineRef(
        '@{{relPath}}:{{startLine}}-{{endLine}} ',
        'src/auth.ts',
        '/repo/src/auth.ts',
        12,
        12,
      ),
    ).toBe('@src/auth.ts:12 ');
    expect(
      formatLineRef(
        '{{relPath}}:{{startLine}}-{{endLine}} ',
        'src/my file.ts',
        '/repo/src/my file.ts',
        8,
        5,
      ),
    ).toBe("'src/my file.ts':5-8 ");
  });

  it('infers fence language and formats fenced code snippets', () => {
    expect(inferCodeFenceLang('src/main.rs')).toBe('rust');
    expect(inferCodeFenceLang('src/App.tsx')).toBe('tsx');
    expect(inferCodeFenceLang('Dockerfile')).toBe('');
    expect(formatCodeSnippet('src/auth.ts', 12, 14, 'return true;\n')).toBe(
      'src/auth.ts:L12-14\n```ts\nreturn true;\n```\n',
    );
    expect(formatCodeSnippet('src/auth.ts', 12, 12, 'return true;')).toBe(
      'src/auth.ts:L12\n```ts\nreturn true;\n```\n',
    );
  });

  it('uses Windows-safe double quoting for paths with spaces and UNC shares', () => {
    expect(quoteShellArg('C:\\Program Files\\Aiter\\aiter-mcp.exe', true)).toBe(
      '"C:\\Program Files\\Aiter\\aiter-mcp.exe"',
    );
    expect(quoteShellArg('\\\\?\\C:\\My Repo\\app', true)).toBe('"C:\\My Repo\\app"');
    expect(quoteShellArg('/Users/alice/My Project', false)).toBe("'/Users/alice/My Project'");
    expect(quoteFilePathForCli('\\\\fileserver\\share\\My Doc.md', false, true)).toBe(
      '"//fileserver/share/My Doc.md"',
    );
    expect(quoteFilePathForCli('sub dir\\file.ts', false, true)).toBe('"sub dir/file.ts"');
  });
});
