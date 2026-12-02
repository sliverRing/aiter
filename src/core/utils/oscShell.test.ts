import { describe, expect, it } from 'vitest';

import {
  formatFailedCommandDiagnostic,
  formatRelativeCwd,
  isAbsoluteOscCwd,
  isLocalOsc7Host,
  isSameOrSubPath,
  normalizeLocalFsPath,
  parseOsc7Payload,
  parseOsc133Payload,
} from './oscShell';

describe('oscShell helpers', () => {
  it('parses OSC 7 file URIs with UTF-8 percent encoding and filters remote hosts', () => {
    expect(parseOsc7Payload('file://localhost/Volumes/%E6%A2%B5%E6%83%B3/aiter/')).toBe(
      '/Volumes/梵想/aiter',
    );
    expect(parseOsc7Payload('file:///')).toBe('/');
    expect(parseOsc7Payload('file://MacBook.local/Users/alice/repo', 'MacBook.local')).toBe(
      '/Users/alice/repo',
    );
    expect(parseOsc7Payload('file://macbook/Users/alice/repo', 'MacBook.local')).toBe(
      '/Users/alice/repo',
    );
    expect(parseOsc7Payload('file://prod-server.internal/var/www', 'MacBook.local')).toBeNull();
    expect(isLocalOsc7Host('prod-server', 'MacBook.local')).toBe(false);
    expect(parseOsc7Payload('http://localhost/foo')).toBeNull();
  });

  it('parses OSC 133 A/B/C/D signals safely', () => {
    expect(parseOsc133Payload('A')).toEqual({ kind: 'A' });
    expect(parseOsc133Payload('b')).toEqual({ kind: 'B' });
    expect(parseOsc133Payload('C;cmdline_url=git%20status%20-s')).toEqual({
      kind: 'C',
      cmdline: 'git status -s',
    });
    expect(parseOsc133Payload('D;127')).toEqual({ kind: 'D', exitCode: 127 });
    expect(parseOsc133Payload('D')).toEqual({ kind: 'D', exitCode: null });
    expect(parseOsc133Payload('Z')).toBeNull();
  });

  it('formats relative CWD compactly inside and outside projectRoot', () => {
    expect(formatRelativeCwd('/repo/aiter', '/repo/aiter')).toBe('');
    expect(formatRelativeCwd('/repo/aiter/src-tauri/src', '/repo/aiter')).toBe('src-tauri/src');
    expect(formatRelativeCwd('/Users/alice/dev/other', '/repo/aiter')).toBe('…/dev/other');
    expect(parseOsc7Payload('file://WINHOST/d/work/repo', 'WINHOST', true)).toBe('D:/work/repo');
    expect(parseOsc7Payload('file://localhost/c', null, true)).toBe('C:/');
    expect(formatRelativeCwd('d:\\Work\\repo\\src', 'D:/work/repo')).toBe('src');
    expect(formatRelativeCwd('D:\\work\\repo', 'd:/Work/repo')).toBe('');

    expect(normalizeLocalFsPath('\\\\?\\d:\\Work\\repo\\')).toBe('D:/Work/repo');
    expect(normalizeLocalFsPath('/d/work/repo/', true)).toBe('D:/work/repo');
    expect(isSameOrSubPath('d:\\Work\\repo\\packages\\web', '\\\\?\\D:\\work\\repo')).toBe(true);
    expect(isSameOrSubPath('/d/work/repo/sub', 'D:\\work\\repo')).toBe(true);
    expect(isSameOrSubPath('D:\\work\\repo-other', 'D:\\work\\repo')).toBe(false);
    expect(isSameOrSubPath('D:\\work', 'D:\\')).toBe(true);
    expect(isAbsoluteOscCwd('C:/Users/alice/proj')).toBe(true);
    expect(isAbsoluteOscCwd('C:\\Users\\alice\\proj')).toBe(true);
    expect(isAbsoluteOscCwd('/tmp/demo')).toBe(true);
    expect(isAbsoluteOscCwd('relative/path')).toBe(false);
    expect(isAbsoluteOscCwd('')).toBe(false);
  });

  it('builds localized failed command diagnostics bounded to 6000 chars', () => {
    const zh = formatFailedCommandDiagnostic({
      command: 'cargo test',
      exitCode: 101,
      cwd: '/repo/aiter',
      output: 'a\nerror: failed',
      locale: 'zh-CN',
    });
    expect(zh).toContain('退出码：101');
    expect(zh).toContain('cargo test');
    expect(zh).toContain('error: failed');

    const longOut = 'x'.repeat(7000);
    const en = formatFailedCommandDiagnostic({
      command: 'pnpm test',
      exitCode: 1,
      cwd: '/repo/aiter',
      output: longOut,
      locale: 'en-US',
    });
    expect(en).toContain('Exit code: 1');
    expect(en.length).toBeLessThan(6300);

    const zhEmpty = formatFailedCommandDiagnostic({
      command: '   ',
      exitCode: 2,
      cwd: '/repo/aiter',
      output: '\n  ',
      locale: 'zh-CN',
    });
    expect(zhEmpty).toContain('(默认 Shell)');
    expect(zhEmpty).toContain('(无输出)');

    const enEmpty = formatFailedCommandDiagnostic({
      command: '',
      exitCode: 2,
      cwd: '/repo/aiter',
      output: '',
      locale: 'en-US',
    });
    expect(enEmpty).toContain('(shell)');
    expect(enEmpty).toContain('(no output)');
  });
});
