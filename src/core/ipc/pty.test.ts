import { beforeEach, describe, expect, it, vi } from 'vitest';

const coreMocks = vi.hoisted(() => ({
  invoke: vi.fn((..._args: unknown[]) => Promise.resolve()),
  cleanup: vi.fn(),
  lastChannel: null as {
    onmessage: (payload: unknown) => void;
    cleanupCallback: () => void;
  } | null,
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: coreMocks.invoke,
  Channel: class MockChannel {
    onmessage: (payload: unknown) => void = () => {};
    constructor() {
      coreMocks.lastChannel = this;
    }
    cleanupCallback() {
      coreMocks.cleanup();
    }
  },
}));

import { ptySpawn, ptyWrite } from './pty';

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

  it('orders a slow PTY independently and recovers after a rejected write', async () => {
    await ptyWrite('empty', new Uint8Array(0));
    expect(coreMocks.invoke).not.toHaveBeenCalled();
    let release = () => {};
    coreMocks.invoke.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const slow = ptyWrite('slow', new Uint8Array([1]));
    const queued = ptyWrite('slow', new Uint8Array([2]));
    await ptyWrite('healthy', new Uint8Array([3]));
    expect(coreMocks.invoke).toHaveBeenCalledTimes(2);
    release();
    await Promise.all([slow, queued]);
    expect(coreMocks.invoke.mock.calls.map((call) => call[1])).toEqual(
      [1, 3, 2].map((n) => new Uint8Array([n])),
    );
    coreMocks.invoke.mockRejectedValueOnce(new Error('closed'));
    const failed = ptyWrite('error', new Uint8Array([4]));
    const next = ptyWrite('error', new Uint8Array([5]));
    await expect(failed).rejects.toBeDefined();
    await next;
  });

  it('detaches ptySpawn Channel callbacks idempotently to release closures on unmount', async () => {
    coreMocks.cleanup.mockClear();
    coreMocks.lastChannel = null;
    const onOutput = vi.fn();
    const onDetachReady = vi.fn<(detach: () => void) => void>();

    await ptySpawn(
      {
        windowLabel: 'main',
        paneId: 'pane-1',
        cwd: '/repo',
        presetId: 'shell',
        command: null,
        args: null,
        env: null,
        triggers: null,
        sshHostId: null,
        sshRemoteDir: null,
        cols: 80,
        rows: 24,
        pixelWidth: 800,
        pixelHeight: 600,
      },
      onOutput,
      undefined,
      onDetachReady,
    );

    const detachFn = onDetachReady.mock.calls[0]?.[0];
    expect(detachFn).toBeDefined();
    const channel = coreMocks.lastChannel as { onmessage: (payload: unknown) => void } | null;
    channel?.onmessage(new Uint8Array([0x61]));
    expect(onOutput).toHaveBeenCalledTimes(1);

    detachFn?.();
    detachFn?.();
    expect(coreMocks.cleanup).toHaveBeenCalledTimes(1);

    channel?.onmessage(new Uint8Array([0x62]));
    expect(onOutput).toHaveBeenCalledTimes(1);
  });
});
