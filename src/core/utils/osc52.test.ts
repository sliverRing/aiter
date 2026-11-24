import { describe, expect, it } from 'vitest';

import { parseOsc52ClipboardPayload } from './osc52';

function encodeUtf8Base64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

describe('parseOsc52ClipboardPayload', () => {
  it('decodes ASCII and multi-byte Chinese UTF-8 cleanly', () => {
    const sample = 'Hello AICLI 中文剪贴板 🚀';
    const payload = `c;${encodeUtf8Base64(sample)}`;
    expect(parseOsc52ClipboardPayload(payload)).toBe(sample);
  });

  it('supports empty selection target (`;base64`)', () => {
    const payload = `;${encodeUtf8Base64('copied')}`;
    expect(parseOsc52ClipboardPayload(payload)).toBe('copied');
  });

  it('ignores clipboard read queries (`?`) and malformed payloads', () => {
    expect(parseOsc52ClipboardPayload('c;?')).toBeNull();
    expect(parseOsc52ClipboardPayload('c;')).toBeNull();
    expect(parseOsc52ClipboardPayload('invalid-no-semicolon')).toBeNull();
    expect(parseOsc52ClipboardPayload('c;%%%')).toBeNull();
  });
});
