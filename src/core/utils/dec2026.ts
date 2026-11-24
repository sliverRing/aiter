import type { IDisposable, Terminal } from '@xterm/xterm';

const BEGIN_SYNC_BYTES = new TextEncoder().encode('\x1b[?2026h');
const END_SYNC_BYTES = new TextEncoder().encode('\x1b[?2026l');
const MAX_HOLD_MS = 32;
const MAX_BUFFER_BYTES = 512 * 1024;

function matchesPrefixAt(
  haystack: Uint8Array,
  offset: number,
  needle: Uint8Array,
  len: number,
): boolean {
  if (offset + len > haystack.length) return false;
  for (let j = 0; j < len; j += 1) {
    if (haystack[offset + j] !== needle[j]) return false;
  }
  return true;
}

function indexOfSequence(haystack: Uint8Array, needle: Uint8Array, fromIdx = 0): number {
  if (needle.length === 0 || haystack.length - fromIdx < needle.length) return -1;
  for (let i = fromIdx; i <= haystack.length - needle.length; i += 1) {
    if (matchesPrefixAt(haystack, i, needle, needle.length)) return i;
  }
  return -1;
}

function trailingPartialSyncPrefixLen(data: Uint8Array): number {
  const maxCheck = Math.min(BEGIN_SYNC_BYTES.length - 1, data.length);
  for (let k = maxCheck; k >= 1; k -= 1) {
    const start = data.length - k;
    if (
      matchesPrefixAt(data, start, BEGIN_SYNC_BYTES, k) ||
      matchesPrefixAt(data, start, END_SYNC_BYTES, k)
    ) {
      return k;
    }
  }
  return 0;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, item) => acc + item.length, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.length;
  }
  return merged;
}

export class Dec2026FrameGate {
  private readonly writeFn: (data: Uint8Array) => void;
  private buffering = false;
  private chunks: Uint8Array[] = [];
  private bufferedBytes = 0;
  private pendingTail: Uint8Array = new Uint8Array(0);
  private timerId: ReturnType<typeof setTimeout> | null = null;

  constructor(writeFn: (data: Uint8Array) => void) {
    this.writeFn = writeFn;
  }

  private clearTimer(): void {
    if (this.timerId !== null) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
  }

  private scheduleTimer(): void {
    this.clearTimer();
    if (this.buffering || this.pendingTail.length > 0) {
      this.timerId = setTimeout(() => this.flush(), MAX_HOLD_MS);
    }
  }

  private appendChunk(slice: Uint8Array): void {
    if (slice.length === 0) return;
    this.chunks.push(slice.slice());
    this.bufferedBytes += slice.length;
  }

  private emitBufferedChunks(): void {
    if (this.chunks.length === 0) {
      this.buffering = false;
      this.bufferedBytes = 0;
      return;
    }
    const merged = concatBytes(this.chunks);
    this.chunks = [];
    this.bufferedBytes = 0;
    this.buffering = false;
    this.writeFn(merged);
  }

  push(chunk: Uint8Array): void {
    if (chunk.length === 0) return;
    this.clearTimer();

    const combined = this.pendingTail.length > 0 ? concatBytes([this.pendingTail, chunk]) : chunk;
    this.pendingTail = new Uint8Array(0);

    const tailLen = trailingPartialSyncPrefixLen(combined);
    const body = tailLen > 0 ? combined.subarray(0, combined.length - tailLen) : combined;
    if (tailLen > 0) {
      this.pendingTail = combined.subarray(combined.length - tailLen).slice();
    }

    let cursor = 0;
    while (cursor < body.length) {
      if (!this.buffering) {
        const beginIdx = indexOfSequence(body, BEGIN_SYNC_BYTES, cursor);
        if (beginIdx === -1) {
          this.writeFn(body.subarray(cursor));
          break;
        }
        if (beginIdx > cursor) {
          this.writeFn(body.subarray(cursor, beginIdx));
        }
        this.buffering = true;
        const endOfBegin = beginIdx + BEGIN_SYNC_BYTES.length;
        this.appendChunk(body.subarray(beginIdx, endOfBegin));
        cursor = endOfBegin;
      } else {
        const endIdx = indexOfSequence(body, END_SYNC_BYTES, cursor);
        if (endIdx === -1) {
          this.appendChunk(body.subarray(cursor));
          if (this.bufferedBytes >= MAX_BUFFER_BYTES) {
            this.emitBufferedChunks();
          }
          break;
        }
        const endAfter = endIdx + END_SYNC_BYTES.length;
        this.appendChunk(body.subarray(cursor, endAfter));
        this.emitBufferedChunks();
        cursor = endAfter;
      }
    }

    this.scheduleTimer();
  }

  flush(): void {
    this.clearTimer();
    const tail = this.pendingTail;
    this.pendingTail = new Uint8Array(0);
    const wasBuffering = this.buffering;
    if (wasBuffering && tail.length > 0) {
      this.appendChunk(tail);
    }
    this.emitBufferedChunks();
    if (!wasBuffering && tail.length > 0) {
      this.writeFn(tail);
    }
  }

  dispose(): void {
    this.flush();
  }
}

export function registerDec2026Handler(terminal: Terminal): IDisposable {
  const beginDisp = terminal.parser.registerCsiHandler(
    { prefix: '?', final: 'h' },
    (params) => params.length === 1 && params[0] === 2026,
  );
  const endDisp = terminal.parser.registerCsiHandler(
    { prefix: '?', final: 'l' },
    (params) => params.length === 1 && params[0] === 2026,
  );
  return {
    dispose: () => {
      beginDisp.dispose();
      endDisp.dispose();
    },
  };
}
