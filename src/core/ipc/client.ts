import { invoke } from '@tauri-apps/api/core';

import type { AppErrorPayload, ErrorCode } from '@/core/contracts/generated';

const VALID_ERROR_CODES = new Set<ErrorCode>([
  'INVALID_INPUT',
  'ENV_PROBE_TIMEOUT',
  'ENV_PROBE_FAILED',
  'PTY_NOT_FOUND',
  'PTY_SPAWN_FAILED',
  'PTY_WRITE_FAILED',
  'PTY_RESIZE_FAILED',
  'PTY_KILL_FAILED',
  'WINDOW_NOT_FOUND',
  'VIBRANCY_UNSUPPORTED',
  'INTERNAL_ERROR',
]);

export class IpcClientError extends Error {
  readonly payload: AppErrorPayload;

  constructor(payload: AppErrorPayload) {
    super(payload.message);
    this.name = 'IpcClientError';
    this.payload = payload;
  }
}

export function normalizeIpcError(err: unknown): AppErrorPayload {
  if (err instanceof IpcClientError) {
    return err.payload;
  }
  if (typeof err === 'object' && err !== null) {
    const candidate = err as Partial<AppErrorPayload>;
    if (
      typeof candidate.code === 'string' &&
      VALID_ERROR_CODES.has(candidate.code as ErrorCode) &&
      typeof candidate.message === 'string'
    ) {
      return {
        code: candidate.code as ErrorCode,
        message: candidate.message,
        params: Array.isArray(candidate.params) ? candidate.params : null,
      };
    }
  }
  return {
    code: 'INTERNAL_ERROR',
    message: err instanceof Error ? err.message : String(err),
    params: null,
  };
}

export async function invokeCommand<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (err: unknown) {
    throw new IpcClientError(normalizeIpcError(err));
  }
}
