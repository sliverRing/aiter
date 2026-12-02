import { describe, expect, it } from 'vitest';

import { parseOsc7Payload } from './oscShell';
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

  it('resolves Windows drive roots, backslashes, file URIs, and UNC paths inside/outside project (UX-04)', () => {
    const winCtx = {
      projectRoot: 'D:\\work\\demo',
      liveCwd: 'D:\\work\\demo\\packages\\ui',
      localHostname: 'win-dev',
    };

    expect(parseTerminalLinkTarget('src\\Button.tsx:42', winCtx)).toEqual({
      kind: 'file',
      relPath: 'packages/ui/src/Button.tsx',
      absPath: 'D:/work/demo/packages/ui/src/Button.tsx',
      line: 42,
      col: undefined,
    });
    expect(parseTerminalLinkTarget('D:\\work\\demo\\src\\App.tsx:42:8', winCtx)).toEqual({
      kind: 'file',
      relPath: 'src/App.tsx',
      absPath: 'D:/work/demo/src/App.tsx',
      line: 42,
      col: 8,
    });
    expect(parseTerminalLinkTarget('d:/work/demo/README.md#L12', winCtx)).toEqual({
      kind: 'file',
      relPath: 'README.md',
      absPath: 'D:/work/demo/README.md',
      line: 12,
      col: undefined,
    });
    expect(parseTerminalLinkTarget('file:///D:/work/demo/src/App.tsx:7', winCtx)).toEqual({
      kind: 'file',
      relPath: 'src/App.tsx',
      absPath: 'D:/work/demo/src/App.tsx',
      line: 7,
      col: undefined,
    });
    expect(parseTerminalLinkTarget('C:\\Windows\\win.ini:1', winCtx)).toEqual({
      kind: 'external-file',
      absPath: 'C:/Windows/win.ini',
      line: 1,
      col: undefined,
    });

    const uncCtx = { projectRoot: '\\\\fileserver\\repo', liveCwd: null };
    expect(parseTerminalLinkTarget('\\\\fileserver\\repo\\src\\main.ts:5', uncCtx)).toEqual({
      kind: 'file',
      relPath: 'src/main.ts',
      absPath: '//fileserver/repo/src/main.ts',
      line: 5,
      col: undefined,
    });

    const found = findTerminalLinksInLine(
      'Error in D:\\work\\demo\\src\\App.tsx:42:8 and src\\local.ts:3 done',
    );
    expect(found).toHaveLength(2);
    expect(found[0]).toMatchObject({
      kind: 'file',
      target: 'D:\\work\\demo\\src\\App.tsx',
      line: 42,
      col: 8,
    });
    expect(found[1]).toMatchObject({
      kind: 'file',
      target: 'src\\local.ts',
      line: 3,
    });
  });

  it('matches dynamic route brackets/groups and extensionless config files without capturing outer parens', () => {
    const line =
      'See app/posts/[slug]/page.tsx:12 app/blog/[...slug]/page.tsx src/routes/(auth)/login.tsx:8:2 (src/App.tsx:10) Makefile:12 infra/Dockerfile:4 .env.local';
    const links = findTerminalLinksInLine(line);
    expect(links.map((l) => l.target)).toEqual([
      'app/posts/[slug]/page.tsx',
      'app/blog/[...slug]/page.tsx',
      'src/routes/(auth)/login.tsx',
      'src/App.tsx',
      'Makefile',
      'infra/Dockerfile',
      '.env.local',
    ]);
    expect(links[0]?.line).toBe(12);
    expect(links[2]).toMatchObject({ line: 8, col: 2 });
    expect(links[3]).toMatchObject({ raw: 'src/App.tsx:10', line: 10 });
    expect(links[4]?.line).toBe(12);
    expect(links[5]?.line).toBe(4);
  });

  it('normalizes Windows drive OSC 7 URIs and blocks external UNC links', () => {
    expect(parseOsc7Payload('file://WINHOST/c:/work/demo/', 'WINHOST')).toBe('C:/work/demo');
    expect(parseOsc7Payload('file:///D:/', null)).toBe('D:/');

    expect(
      parseTerminalLinkTarget('\\\\evil.example\\share\\secret.txt', {
        projectRoot: 'D:\\work\\demo',
      }),
    ).toBeNull();
    expect(parseTerminalLinkTarget('\\\\evil.example\\share\\secret.txt', {})).toBeNull();

    expect(
      parseTerminalLinkTarget('/d/work/src/app.ts:12', {
        projectRoot: 'D:\\work',
      }),
    ).toEqual({
      kind: 'file',
      absPath: 'D:/work/src/app.ts',
      relPath: 'src/app.ts',
      line: 12,
    });
  });

  it('parses Windows verbatim prefixes, spaced Program Files (x86), MSVC, and Python tracebacks', () => {
    const winCtx = { projectRoot: 'C:\\Program Files (x86)\\My App', liveCwd: null };
    expect(
      parseTerminalLinkTarget('\\\\?\\C:\\Program Files (x86)\\My App\\src\\Foo.cs(12,5)', winCtx),
    ).toEqual({
      kind: 'file',
      relPath: 'src/Foo.cs',
      absPath: 'C:/Program Files (x86)/My App/src/Foo.cs',
      line: 12,
      col: 5,
    });

    const msvcLine =
      'Build failed: C:\\Program Files (x86)\\My App\\src\\Foo.cs(12,5): error CS1002';
    const msvcLinks = findTerminalLinksInLine(msvcLine);
    expect(msvcLinks[0]).toMatchObject({
      kind: 'file',
      target: 'C:\\Program Files (x86)\\My App\\src\\Foo.cs',
      line: 12,
      col: 5,
    });

    const pyLine = '  File "C:\\Users\\Alice Smith\\app.py", line 42, in <module>';
    const pyLinks = findTerminalLinksInLine(pyLine);
    expect(pyLinks[0]).toMatchObject({
      kind: 'file',
      target: 'C:\\Users\\Alice Smith\\app.py',
      line: 42,
    });

    const uriLine = 'Open file:///C:/Program%20Files%20(x86)/My%20App/src/app.ts:10 now.';
    const uriLinks = findTerminalLinksInLine(uriLine);
    expect(uriLinks[0]).toMatchObject({
      kind: 'file',
      raw: 'file:///C:/Program%20Files%20(x86)/My%20App/src/app.ts:10',
      line: 10,
    });
    expect(parseTerminalLinkTarget(uriLinks[0]?.raw ?? '', winCtx)).toEqual({
      kind: 'file',
      relPath: 'src/app.ts',
      absPath: 'C:/Program Files (x86)/My App/src/app.ts',
      line: 10,
      col: undefined,
    });
  });
});
