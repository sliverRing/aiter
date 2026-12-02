import { describe, expect, it } from 'vitest';

import {
  filterOutPath,
  isAbsoluteFsPath,
  isSameFsPath,
  isWindowsFsPath,
  joinFsPath,
  pathBasename,
  pathDirname,
  pathIncludes,
  pathKey,
  resolveHomeFallback,
  stripWindowsVerbatimPrefix,
  toRelativeFsPath,
} from './paths';

describe('cross-platform path helpers', () => {
  it('strips verbatim prefixes and detects Windows and absolute paths', () => {
    expect(stripWindowsVerbatimPrefix('\\\\?\\C:\\work\\repo')).toBe('C:\\work\\repo');
    expect(stripWindowsVerbatimPrefix('\\\\?\\UNC\\fileserver\\share\\a')).toBe(
      '\\\\fileserver\\share\\a',
    );
    expect(stripWindowsVerbatimPrefix('//?/UNC/nas/dev')).toBe('//nas/dev');
    expect(isWindowsFsPath('C:\\work')).toBe(true);
    expect(isWindowsFsPath('\\\\server\\share\\file.ts')).toBe(true);
    expect(isWindowsFsPath('/Users/alice/app')).toBe(false);
    expect(isAbsoluteFsPath('D:/code')).toBe(true);
    expect(isAbsoluteFsPath('\\\\?\\C:\\code')).toBe(true);
    expect(isAbsoluteFsPath('src/App.tsx')).toBe(false);
  });

  it('compares paths case-insensitively on Windows with slash/verbatim normalization', () => {
    expect(pathKey('\\\\?\\C:\\Users\\Alice\\Repo\\')).toBe('c:/users/alice/repo');
    expect(isSameFsPath('C:\\Users\\Alice\\Repo\\', 'c:/users/alice/repo')).toBe(true);
    expect(isSameFsPath('\\\\Server\\Share\\proj\\', '//server/share/proj')).toBe(true);
    expect(isSameFsPath('/Users/Alice/Repo/', '/Users/Alice/Repo')).toBe(true);
    expect(isSameFsPath('/Users/Alice/Repo', '/Users/alice/Repo')).toBe(false);
    expect(pathIncludes(['C:\\Repo\\One\\'], 'c:/repo/one')).toBe(true);
    expect(filterOutPath(['C:\\Repo\\One', 'D:\\Other'], 'c:/repo/one/')).toEqual(['D:\\Other']);
  });

  it('resolves relative paths inside project root preserving original case', () => {
    expect(toRelativeFsPath('\\\\?\\C:\\Work\\Demo\\src\\App.tsx', 'c:/work/demo')).toBe(
      'src/App.tsx',
    );
    expect(toRelativeFsPath('C:\\Other\\file.ts', 'C:\\Work\\Demo')).toBeNull();
    expect(toRelativeFsPath('.\\src\\main.ts', 'C:\\Work\\Demo')).toBe('src/main.ts');
  });

  it('extracts basename, dirname, and joins paths across Windows and POSIX', () => {
    expect(pathBasename('C:\\Users\\Alice\\db.sqlite\\')).toBe('db.sqlite');
    expect(pathBasename('src\\features\\App.tsx')).toBe('App.tsx');
    expect(pathDirname('C:\\Users\\Alice\\file.ts')).toBe('C:/Users/Alice');
    expect(pathDirname('C:\\file.ts')).toBe('C:/');
    expect(joinFsPath('C:\\Users\\Alice\\', '.\\.ssh\\id_ed25519')).toBe(
      'C:/Users/Alice/.ssh/id_ed25519',
    );
    expect(joinFsPath('C:\\', 'app.log')).toBe('C:/app.log');
  });

  it('resolves home fallback without emitting invalid Windows slash roots', () => {
    expect(resolveHomeFallback('C:\\Users\\Alice', true)).toBe('C:\\Users\\Alice');
    expect(resolveHomeFallback('', true)).toBe('');
    expect(resolveHomeFallback('  ', false)).toBe('/');
    expect(resolveHomeFallback(null, false)).toBe('/');
  });
});
