import { describe, expect, it } from 'vitest';

import { tokenizeCodeLines } from './codeHighlight';

describe('tokenizeCodeLines', () => {
  it('highlights shell command executables, flags, URLs, pipes, strings, and comments losslessly', () => {
    const lines = [
      'brew install --cask antigravity',
      'curl -fsSL https://example.com/install.sh | sh',
      'export PATH="$HOME/.local/bin:$PATH" # Aiter PATH',
    ];
    const tokenized = tokenizeCodeLines(lines.join('\n'), 'shell');
    expect(tokenized).toHaveLength(3);

    for (const [idx, line] of lines.entries()) {
      expect(tokenized[idx]?.map((t) => t.text).join('')).toBe(line);
    }

    expect(tokenized[0]).toEqual([
      { text: 'brew', kind: 'function' },
      { text: ' install ', kind: 'plain' },
      { text: '--cask', kind: 'flag' },
      { text: ' antigravity', kind: 'plain' },
    ]);

    expect(tokenized[1]?.some((t) => t.kind === 'flag' && t.text === '-fsSL')).toBe(true);
    expect(
      tokenized[1]?.some((t) => t.kind === 'type' && t.text === 'https://example.com/install.sh'),
    ).toBe(true);
    expect(tokenized[1]?.some((t) => t.kind === 'operator' && t.text === '|')).toBe(true);
    expect(tokenized[1]?.some((t) => t.kind === 'function' && t.text === 'sh')).toBe(true);

    expect(tokenized[2]?.[0]).toEqual({ text: 'export', kind: 'keyword' });
    expect(tokenized[2]?.some((t) => t.kind === 'type' && t.text === 'PATH')).toBe(true);
    expect(tokenized[2]?.some((t) => t.kind === 'string')).toBe(true);
    expect(tokenized[2]?.some((t) => t.kind === 'comment' && t.text === '# Aiter PATH')).toBe(true);
  });
});
