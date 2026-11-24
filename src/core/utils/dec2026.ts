import type { IDisposable, Terminal } from '@xterm/xterm';

const BEGIN_SYNC_BYTES = new TextEncoder().encode('\x1b[?2026h');
const END_SYNC_BYTES = new TextEncoder().encode('\x1b[?2026l');
const MAX_HOLD_MS = 32;

function indexOfSequence(haystack: Uint8Array, needle: Uint8Array): number {
  if (needle.length === 0 || haystack.length < needle.length) return -1;
  outer: for (let i = 0; i <= haystack.length - needle.length; i += 1) {
    for (let j = 0; j < needle.length; j += 1) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

export class Dec2026FrameGate {
  private readonly writeFn: (data: Uint8Array) => void;
  private buffering = false;
  private chunks: Uint8Array[] = [];
  private timerId: ReturnType<typeof setTimeout> | null = null;

  constructor(writeFn: (data: Uint8Array) => void) {
    this.writeFn = writeFn;
  }

  push(chunk: Uint8Array): void {
    if (chunk.length === 0) return;

    const beginIdx = indexOfSequence(chunk, BEGIN_SYNC_BYTES);
    const endIdx = indexOfSequence(chunk, END_SYNC_BYTES);

    if (this.buffering) {
      this.chunks.push(chunk);
      if (endIdx !== -1) {
        this.flush();
      }
      return;
    }

    if (beginIdx !== -1 && (endIdx === -1 || endIdx < beginIdx)) {
      this.buffering = true;
      this.chunks.push(chunk);
      this.timerId = setTimeout(() => this.flush(), MAX_HOLD_MS);
      return;
    }

    this.writeFn(chunk);
  }

  flush(): void {
    if (this.timerId !== null) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
    if (this.chunks.length === 0) {
      this.buffering = false;
      return;
    }
    const total = this.chunks.reduce((acc, item) => acc + item.length, 0);
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const part of this.chunks) {
      merged.set(part, offset);
      offset += part.length;
    }
    this.chunks = [];
    this.buffering = false;
    this.writeFn(merged);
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
