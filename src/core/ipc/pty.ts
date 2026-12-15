import { Channel } from '@tauri-apps/api/core';

import type {
  PtyExitEvent,
  PtySpawnRequest,
  PtySpawnResponse,
  PtyTailResponse,
} from '@/core/contracts/generated';
import { invokeCommand, invokeRawCommand } from './client';

type RawBinaryPayload = ArrayBuffer | Uint8Array | number[];

function toUint8Array(payload: RawBinaryPayload): Uint8Array | null {
  if (payload instanceof Uint8Array) return payload;
  if (payload instanceof ArrayBuffer) return new Uint8Array(payload);
  if (Array.isArray(payload)) return new Uint8Array(payload);
  return null;
}

export async function ptySpawn(
  req: PtySpawnRequest,
  onOutput: (chunk: Uint8Array) => void,
  onInstallExit?: (event: PtyExitEvent) => void,
  onDetachReady?: (detach: () => void) => void,
): Promise<PtySpawnResponse> {
  const channel = new Channel<RawBinaryPayload | PtyExitEvent>();
  let detached = false;
  const detach = () => {
    if (detached) return;
    detached = true;
    channel.onmessage = () => {};
    try {
      (channel as unknown as { cleanupCallback?: () => void }).cleanupCallback?.();
    } catch {
      // Ignore cleanup races when Rust side already ended the channel
    }
  };
  channel.onmessage = (payload) => {
    if (detached) return;
    // The exit and all preceding output share Tauri's ordering, including large binary chunks.
    if ('ptyId' in payload) {
      onInstallExit?.(payload);
      return;
    }
    const bytes = toUint8Array(payload);
    if (bytes && bytes.length > 0) {
      onOutput(bytes);
    }
  };
  onDetachReady?.(detach);
  return invokeCommand<PtySpawnResponse>('pty_spawn', { req, onOutput: channel });
}

// A stalled reader must not hold writes to any other PTY. Keep the input order
// per session, including keystrokes submitted while a large paste is draining.
const pendingWrites = new Map<string, Promise<void>>();

export async function ptyWrite(ptyId: string, data: Uint8Array): Promise<void> {
  if (data.byteLength === 0) return;
  const write = () => invokeRawCommand<void>('pty_write', data, { 'x-pty-id': ptyId });
  const previous = pendingWrites.get(ptyId);
  const current = previous ? previous.then(write, write) : write();
  pendingWrites.set(ptyId, current);
  try {
    await current;
  } finally {
    if (pendingWrites.get(ptyId) === current) pendingWrites.delete(ptyId);
  }
}

export async function ptyResize(
  ptyId: string,
  cols: number,
  rows: number,
  pixelWidth?: number,
  pixelHeight?: number,
): Promise<void> {
  await invokeCommand<void>('pty_resize', {
    ptyId,
    cols,
    rows,
    pixelWidth: pixelWidth ?? null,
    pixelHeight: pixelHeight ?? null,
  });
}

export async function ptyKill(ptyId: string): Promise<void> {
  await invokeCommand<void>('pty_kill', { ptyId });
}

export async function ptyAck(ptyId: string, bytes: number): Promise<void> {
  await invokeCommand<void>('pty_ack', { ptyId, bytes });
}

export async function ptyReadTail(ptyId: string, lines = 200): Promise<PtyTailResponse> {
  return invokeCommand<PtyTailResponse>('pty_read_tail', { ptyId, lines });
}

export async function ptyExportText(path: string, content: string): Promise<void> {
  await invokeCommand<void>('pty_export_text', { path, content });
}

export async function ptyExportBytes(path: string, bytes: number[]): Promise<void> {
  await invokeCommand<void>('pty_export_bytes', { path, bytes });
}
