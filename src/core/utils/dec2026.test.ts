import { afterEach, describe, expect, it, vi } from 'vitest';

import { Dec2026FrameGate } from './dec2026';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

describe('Dec2026FrameGate', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('buffers frames until END_SYNC even when END and BEGIN share a chunk', () => {
    const writes: string[] = [];
    const gate = new Dec2026FrameGate((chunk) => writes.push(decoder.decode(chunk)));

    gate.push(encoder.encode('before\x1b[?2026hframe1-a'));
    expect(writes).toEqual(['before']);

    gate.push(encoder.encode('frame1-b\x1b[?2026lbetween\x1b[?2026hframe2-a'));
    expect(writes).toEqual(['before', '\x1b[?2026hframe1-aframe1-b\x1b[?2026l', 'between']);

    gate.push(encoder.encode('frame2-b\x1b[?2026l'));
    expect(writes).toEqual([
      'before',
      '\x1b[?2026hframe1-aframe1-b\x1b[?2026l',
      'between',
      '\x1b[?2026hframe2-aframe2-b\x1b[?2026l',
    ]);
  });

  it('reconstructs BEGIN and END delimiters split across arbitrary chunk boundaries', () => {
    vi.useFakeTimers();
    const writes: string[] = [];
    const gate = new Dec2026FrameGate((chunk) => writes.push(decoder.decode(chunk)));

    gate.push(encoder.encode('\x1b[?20'));
    expect(writes).toEqual([]);

    gate.push(encoder.encode('26hhello\x1b[?202'));
    expect(writes).toEqual([]);

    gate.push(encoder.encode('6l'));
    expect(writes).toEqual(['\x1b[?2026hhello\x1b[?2026l']);

    // Lonely partial escape prefix flushes after hold timeout
    gate.push(encoder.encode('ok\x1b'));
    expect(writes).toEqual(['\x1b[?2026hhello\x1b[?2026l', 'ok']);
    vi.advanceTimersByTime(40);
    expect(writes).toEqual(['\x1b[?2026hhello\x1b[?2026l', 'ok', '\x1b']);
  });
});
