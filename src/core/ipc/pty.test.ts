import { beforeEach, describe, expect, it, vi } from 'vitest';

const coreMocks = vi.hoisted(() => ({
  invoke: vi.fn((..._args: unknown[]) => Promise.resolve()),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: coreMocks.invoke,
  Channel: class MockChannel {},
}));

import { ptyWrite, ptyWriteBatch } from './pty';

describe('pty raw binary IPC transport', () => {
  beforeEach(() => {
    coreMocks.invoke.mockClear();
  });

  it('sends raw Uint8Array payload without JSON number-array boxing and attaches x-pty-id header', async () => {
    const payload = new Uint8Array([0x1b, 0x5b, 0x41]);
    await ptyWrite('pty-raw-1', payload);

    expect(coreMocks.invoke).toHaveBeenCalledTimes(1);
    expect(coreMocks.invoke).toHaveBeenCalledWith('pty_write', payload, {
      headers: { 'x-pty-id': 'pty-raw-1' },
    });
    const sentArg = coreMocks.invoke.mock.calls[0]?.[1];
    expect(sentArg).toBe(payload);
    expect(Array.isArray(sentArg)).toBe(false);
  });

  it('skips empty writes and batches multi-pane writes via x-pty-ids header', async () => {
    await ptyWrite('pty-raw-1', new Uint8Array(0));
    await ptyWriteBatch([], new Uint8Array([0x61]));
    expect(coreMocks.invoke).not.toHaveBeenCalled();

    const batchBytes = new Uint8Array([0x6c, 0x73, 0x0d]);
    await ptyWriteBatch(['pty-1', 'pty-2'], batchBytes);
    expect(coreMocks.invoke).toHaveBeenCalledTimes(1);
    expect(coreMocks.invoke).toHaveBeenCalledWith('pty_write_batch', batchBytes, {
      headers: { 'x-pty-ids': 'pty-1,pty-2' },
    });
  });
});
