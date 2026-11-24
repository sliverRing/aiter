import { describe, expect, it } from 'vitest';

import { formatOscColorReply, resolveColorFgBg } from './oscColor';

describe('formatOscColorReply', () => {
  it('formats 6-char hex colors into XParseColor OSC 10 and 11 replies', () => {
    expect(formatOscColorReply(10, '#E6EAF2')).toBe('\x1b]10;rgb:e6e6/eaea/f2f2\x1b\\');
    expect(formatOscColorReply(11, '0B0E14')).toBe('\x1b]11;rgb:0b0b/0e0e/1414\x1b\\');
  });

  it('expands 3-char shorthand hex colors cleanly', () => {
    expect(formatOscColorReply(11, '#fff')).toBe('\x1b]11;rgb:ffff/ffff/ffff\x1b\\');
  });

  it('returns null for malformed hex values', () => {
    expect(formatOscColorReply(10, 'rgba(0,0,0,0.5)')).toBeNull();
    expect(formatOscColorReply(11, '#12')).toBeNull();
  });
});

describe('resolveColorFgBg', () => {
  it('maps dark and light skin modes to standard COLORFGBG hints', () => {
    expect(resolveColorFgBg('dark')).toBe('15;0');
    expect(resolveColorFgBg('light')).toBe('0;15');
  });
});
