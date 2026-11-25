import { describe, expect, it } from 'vitest';

import { findTerminalLinksInLine, parseTerminalLinkTarget } from './terminalLinks';

describe('terminal link parser', () => {
  it('parses URLs, bare localhost ports, and project files with line/column numbers', () => {
    const line =
      'Local: localhost:5173, Docs: https://tauri.app/v2/, File: @src/pty.rs:42:10 and ./src/App.tsx:8.';
    const links = findTerminalLinksInLine(line);
    expect(links).toHaveLength(4);
    expect(links[0]).toMatchObject({ kind: 'url', target: 'http://localhost:5173' });
    expect(links[1]).toMatchObject({ kind: 'url', target: 'https://tauri.app/v2/' });
    expect(links[2]).toMatchObject({ kind: 'file', target: 'src/pty.rs', line: 42, col: 10 });
    expect(links[3]).toMatchObject({ kind: 'file', target: 'src/App.tsx', line: 8 });
  });

  it('ignores email addresses and semantic version literals', () => {
    const line = 'Contact dev@example.com about release v0.1.0 in Cargo.toml';
    const links = findTerminalLinksInLine(line);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ kind: 'file', target: 'Cargo.toml' });
  });

  it('finds CJK paths, angle-bracket paths with spaces, and file/editor URIs in terminal lines', () => {
    const line =
      '请看 src/App.tsx，以及 <src/my file.ts:12> 和 文档/说明.md#L18 和 vscode://file/repo/src/main.rs:9:2 完成';
    const links = findTerminalLinksInLine(line);
    expect(links).toHaveLength(4);
    expect(links[0]).toMatchObject({ kind: 'file', target: 'src/App.tsx' });
    expect(links[1]).toMatchObject({ kind: 'file', target: 'src/my file.ts', line: 12 });
    expect(links[2]).toMatchObject({ kind: 'file', target: '文档/说明.md', line: 18 });
    expect(links[3]).toMatchObject({
      kind: 'file',
      raw: 'vscode://file/repo/src/main.rs:9:2',
      line: 9,
      col: 2,
    });
  });

  it('normalizes root files, CJK paths, #L lines, liveCwd relative traversal, and editor URIs', () => {
    const ctx = {
      projectRoot: '/Volumes/梵想/项目/aiter',
      liveCwd: '/Volumes/梵想/项目/aiter/apps/web',
      localHostname: 'mac-studio.local',
    };

    expect(parseTerminalLinkTarget('Cargo.toml:12', ctx)).toEqual({
      kind: 'file',
      relPath: 'apps/web/Cargo.toml',
      absPath: '/Volumes/梵想/项目/aiter/apps/web/Cargo.toml',
      line: 12,
      col: undefined,
    });
    expect(parseTerminalLinkTarget('../shared/utils.ts:7:3', ctx)).toEqual({
      kind: 'file',
      relPath: 'apps/shared/utils.ts',
      absPath: '/Volumes/梵想/项目/aiter/apps/shared/utils.ts',
      line: 7,
      col: 3,
    });
    expect(parseTerminalLinkTarget('/Volumes/梵想/项目/aiter/文档/说明.md#L12C4', ctx)).toEqual({
      kind: 'file',
      relPath: '文档/说明.md',
      absPath: '/Volumes/梵想/项目/aiter/文档/说明.md',
      line: 12,
      col: 4,
    });
    expect(
      parseTerminalLinkTarget(
        'file://localhost/Volumes/梵想/项目/aiter/src/my%20file.ts#L10-L20',
        ctx,
      ),
    ).toEqual({
      kind: 'file',
      relPath: 'src/my file.ts',
      absPath: '/Volumes/梵想/项目/aiter/src/my file.ts',
      line: 10,
      col: undefined,
    });
    expect(
      parseTerminalLinkTarget('cursor://file/Volumes/梵想/项目/aiter/src/App.tsx:25', ctx),
    ).toEqual({
      kind: 'file',
      relPath: 'src/App.tsx',
      absPath: '/Volumes/梵想/项目/aiter/src/App.tsx',
      line: 25,
      col: undefined,
    });
    expect(parseTerminalLinkTarget('/etc/hosts:3', ctx)).toEqual({
      kind: 'external-file',
      absPath: '/etc/hosts',
      line: 3,
      col: undefined,
    });
    expect(
      parseTerminalLinkTarget('src/App.tsx:4', { projectRoot: null, liveCwd: '/Users/dev' }),
    ).toEqual({
      kind: 'external-file',
      absPath: '/Users/dev/src/App.tsx',
      line: 4,
      col: undefined,
    });
  });

  it('rejects unsafe schemes and remote file URIs', () => {
    const ctx = { projectRoot: '/repo/aiter', localHostname: 'my-mac.local' };
    expect(parseTerminalLinkTarget('javascript:alert(1)', ctx)).toBeNull();
    expect(parseTerminalLinkTarget('data:text/html,<script>alert(1)</script>', ctx)).toBeNull();
    expect(parseTerminalLinkTarget('vbscript:msgbox(1)', ctx)).toBeNull();
    expect(parseTerminalLinkTarget('ftp://example.com/file.txt', ctx)).toBeNull();
    expect(parseTerminalLinkTarget('file://prod-server.internal/etc/passwd', ctx)).toBeNull();
  });
});
