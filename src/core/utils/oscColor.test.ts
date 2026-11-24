import { describe, expect, it } from 'vitest';

import { formatOscColorReplies, formatOscColorReply, resolveColorFgBg } from './oscColor';

describe('formatOscColorReply', () => {
  it('formats 6-char hex colors into XParseColor OSC 10, 11 and 12 replies', () => {
    expect(formatOscColorReply(10, '#E6EAF2')).toBe('\x1b]10;rgb:e6e6/eaea/f2f2\x1b\\');
    expect(formatOscColorReply(11, '0B0E14')).toBe('\x1b]11;rgb:0b0b/0e0e/1414\x1b\\');
    expect(formatOscColorReply(12, '#60A5FA')).toBe('\x1b]12;rgb:6060/a5a5/fafa\x1b\\');
  });

  it('expands 3-char shorthand hex colors cleanly', () => {
    expect(formatOscColorReply(11, '#fff')).toBe('\x1b]11;rgb:ffff/ffff/ffff\x1b\\');
  });

  it('returns null for malformed hex values', () => {
    expect(formatOscColorReply(10, 'rgba(0,0,0,0.5)')).toBeNull();
    expect(formatOscColorReply(11, '#12')).toBeNull();
  });

  it('formats chained OSC 10;?;?;? queries and ignores color-set payloads', () => {
    const colors = { foreground: '#111111', background: '#eeeeee', cursor: '#ff0000' };
    expect(formatOscColorReplies(10, '?;?;?', colors)).toEqual([
      '\x1b]10;rgb:1111/1111/1111\x1b\\',
      '\x1b]11;rgb:eeee/eeee/eeee\x1b\\',
      '\x1b]12;rgb:ffff/0000/0000\x1b\\',
    ]);
    expect(formatOscColorReplies(11, '?', colors)).toEqual(['\x1b]11;rgb:eeee/eeee/eeee\x1b\\']);
    expect(formatOscColorReplies(11, '#222222', colors)).toEqual([]);
  });
});

describe('resolveColorFgBg', () => {
  it('maps dark and light skin modes to standard COLORFGBG hints', () => {
    expect(resolveColorFgBg('dark')).toBe('15;0');
    expect(resolveColorFgBg('light')).toBe('0;15');
  });
});
