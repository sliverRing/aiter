import { describe, expect, it } from 'vitest';

import { detectIndentationLabel, detectLanguageLabel } from './cmLanguages';
import {
  formatByteSize,
  isBinaryImagePath,
  isBinaryMediaPath,
  parseDelimitedTable,
  resolvePreviewKind,
} from './previewHelpers';

describe('M6-C previewHelpers & language detection', () => {
  it('resolves rich preview kinds and binary image paths accurately', () => {
    expect(resolvePreviewKind('README.md')).toBe('markdown');
    expect(resolvePreviewKind('docs/guide.mdx')).toBe('markdown');
    expect(resolvePreviewKind('assets/logo.PNG')).toBe('image');
    expect(resolvePreviewKind('icons/mark.svg')).toBe('svg');
    expect(resolvePreviewKind('recordings/demo.mp4')).toBe('video');
    expect(resolvePreviewKind('recordings/demo.mov')).toBe('video');
    expect(resolvePreviewKind('audio/voice.mp3')).toBe('audio');
    expect(resolvePreviewKind('audio/clip.m4a')).toBe('audio');
    expect(resolvePreviewKind('data/users.csv')).toBe('csv');
    expect(resolvePreviewKind('data/users.tsv')).toBe('csv');
    expect(resolvePreviewKind('package.json')).toBe('json');
    expect(resolvePreviewKind('src/App.tsx')).toBeNull();

    expect(isBinaryImagePath('assets/logo.webp')).toBe(true);
    expect(isBinaryImagePath('icons/mark.svg')).toBe(false);
    expect(isBinaryMediaPath('assets/logo.webp')).toBe(true);
    expect(isBinaryMediaPath('recordings/demo.mp4')).toBe(true);
    expect(isBinaryMediaPath('audio/clip.flac')).toBe(true);
    expect(isBinaryMediaPath('icons/mark.svg')).toBe(false);
    expect(formatByteSize(512)).toBe('512 B');
    expect(formatByteSize(2048)).toBe('2.0 KB');
    expect(formatByteSize(2 * 1024 * 1024)).toBe('2.00 MB');
  });

  it('parses RFC-4180 CSV/TSV with quoted commas, escaped quotes, and row caps', () => {
    const csv = [
      'id,name,notes',
      '1,"Alice, Bob","says ""hi"""',
      '2,Charlie,plain',
      '3,Dave,extra',
    ].join('\n');

    const full = parseDelimitedTable(csv, ',', 10);
    expect(full.headers).toEqual(['id', 'name', 'notes']);
    expect(full.rows).toEqual([
      ['1', 'Alice, Bob', 'says "hi"'],
      ['2', 'Charlie', 'plain'],
      ['3', 'Dave', 'extra'],
    ]);
    expect(full.truncated).toBe(false);

    const capped = parseDelimitedTable(csv, ',', 2);
    expect(capped.rows).toHaveLength(2);
    expect(capped.truncated).toBe(true);

    const tsv = 'col1\tcol2\nalpha\tbeta';
    expect(parseDelimitedTable(tsv, '\t')).toEqual({
      headers: ['col1', 'col2'],
      rows: [['alpha', 'beta']],
      truncated: false,
    });
  });

  it('detects 30+ language display labels and indentation style', () => {
    expect(detectLanguageLabel('Dockerfile.prod')).toBe('Dockerfile');
    expect(detectLanguageLabel('Makefile')).toBe('Makefile');
    expect(detectLanguageLabel('.env.local')).toBe('Dotenv');
    expect(detectLanguageLabel('schema.sql')).toBe('SQL');
    expect(detectLanguageLabel('Cargo.toml')).toBe('TOML');
    expect(detectLanguageLabel('main.go')).toBe('Go');
    expect(detectLanguageLabel('script.zsh')).toBe('Shell');

    expect(detectIndentationLabel('fn main() {\n    println!("hi");\n}')).toEqual({
      kind: 'spaces',
      size: 4,
    });
    expect(detectIndentationLabel('function a() {\n\treturn 1;\n}')).toEqual({
      kind: 'tab',
      size: 2,
    });
    expect(detectIndentationLabel('const a = 1;\n  const b = 2;')).toEqual({
      kind: 'spaces',
      size: 2,
    });
  });
});
