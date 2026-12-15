import { expect, it, vi } from 'vitest';
import type { IdeContextSyncRequest } from '@/core/contracts/generated';
import { invokeCommand } from './client';
import { ideBridgeSyncContext } from './platform';

vi.mock('./client', () => ({ invokeCommand: vi.fn() }));

function context(activeFile: string): IdeContextSyncRequest {
  return {
    windowLabel: 'main',
    projectRoot: '/repo',
    activeFile,
    selection: null,
    selectedText: null,
    openTabs: [activeFile],
    diagnostics: [],
    muted: false,
  };
}

function pendingCall() {
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((_, fail) => {
    reject = fail;
  });
  return { promise, reject };
}

it('keeps only the newest pending snapshot and continues after an IPC failure', async () => {
  const invoke = vi.mocked(invokeCommand);
  const first = pendingCall();
  const next = pendingCall();
  invoke.mockReturnValueOnce(first.promise).mockReturnValueOnce(next.promise);
  const a = ideBridgeSyncContext(context('a'));
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
  const b = ideBridgeSyncContext(context('b'));
  const c = ideBridgeSyncContext(context('c'));
  await Promise.resolve();
  expect(invoke).toHaveBeenCalledTimes(1);
  first.reject(new Error('first failed'));
  await expect(a).rejects.toThrow('first failed');
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
  expect(invoke).toHaveBeenLastCalledWith('ide_bridge_sync_context', { req: context('c') });
  next.reject(new Error('next failed'));
  await Promise.all([
    expect(b).rejects.toThrow('next failed'),
    expect(c).rejects.toThrow('next failed'),
  ]);
  invoke.mockResolvedValueOnce(undefined);
  await ideBridgeSyncContext(context('d'));
  expect(invoke).toHaveBeenCalledTimes(3);
});
