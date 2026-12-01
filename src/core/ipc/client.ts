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
  'PATH_OUT_OF_BOUNDS',
  'FS_ERROR',
  'CONFIG_IO_ERROR',
  'PRESET_INVALID',
  'PROJECT_NOT_FOUND',
  'TRASH_FAILED',
  'CLIPBOARD_ERROR',
  'GIT_ERROR',
  'LSP_ERROR',
  'SSH_ERROR',
  'SFTP_ERROR',
  'SECRET_STORE_ERROR',
  'TUNNEL_ERROR',
  'DB_ERROR',
  'DB_READ_ONLY_BLOCKED',
  'DB_UNSAFE_QUERY_BLOCKED',
  'DB_DRIVER_ERROR',
  'TIMEOUT',
  'AUTH_FAILED',
  'BACKGROUND_MEDIA_TOO_LARGE',
  'BACKGROUND_MEDIA_UNSUPPORTED',
  'PEER_LINK_ERROR',
  'PEER_AUTH_FAILED',
  'PEER_RATE_LIMITED',
  'PEER_PAIRING_INCOMPLETE',
  'KVM_ACCESS_CHECK_FAILED',
  'LOGIN_STARTUP_FAILED',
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
  const fallbackMessage =
    err instanceof Error
      ? err.message
      : typeof err === 'object' &&
          err !== null &&
          typeof (err as { message?: unknown }).message === 'string'
        ? (err as { message: string }).message
        : String(err);
  return {
    code: 'INTERNAL_ERROR',
    message: fallbackMessage,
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

export async function invokeRawCommand<T>(
  command: string,
  data: Uint8Array,
  headers: Record<string, string>,
): Promise<T> {
  try {
    return await invoke<T>(command, data, { headers });
  } catch (err: unknown) {
    throw new IpcClientError(normalizeIpcError(err));
  }
}
