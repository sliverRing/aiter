import { useCallback } from 'react';

import type { AppErrorPayload, ErrorCode } from '@/core/contracts/generated';
import { enUS } from './locales/en-US';
import { zhCN } from './locales/zh-CN';
import { resolveSystemLocale, useI18nStore } from './store';
import type { MessageKey, NoParamMessageKey, SupportedLocale, TranslateFn } from './types';

const DICTS: Record<SupportedLocale, Record<MessageKey, string>> = {
  'zh-CN': zhCN,
  'en-US': enUS,
};

export function createTranslator(locale: SupportedLocale): TranslateFn {
  const dict = DICTS[locale];
  return (key, ...args) => {
    const template = dict[key];
    const params = args[0] as Record<string, string | number> | undefined;
    if (!params) return template;
    return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, token: string) =>
      token in params ? String(params[token]) : `{${token}}`,
    );
  };
}

export function translate(locale?: SupportedLocale): TranslateFn {
  return createTranslator(locale ?? useI18nStore.getState().resolvedLocale);
}

export function useI18n() {
  const resolvedLocale = useI18nStore((s) => s.resolvedLocale);
  const preference = useI18nStore((s) => s.preference);
  const setPreference = useI18nStore((s) => s.setPreference);
  const toggleLocale = useI18nStore((s) => s.toggleLocale);
  const t = useCallback<TranslateFn>(
    (key, ...args) => createTranslator(resolvedLocale)(key, ...args),
    [resolvedLocale],
  );
  const tPlain = useCallback(
    (key: NoParamMessageKey) => DICTS[resolvedLocale][key],
    [resolvedLocale],
  );
  return { t, tPlain, resolvedLocale, preference, setPreference, toggleLocale };
}

export function formatAppError(err: AppErrorPayload, t: TranslateFn = translate()): string {
  const reason = findParam(err, 'reason');
  if (reason === 'peerIdentityAccess') return t('peerLink.identityAccessFailed');
  if (reason === 'peerIdentityOffline') return t('peerLink.identityNeedsActivation');
  const peerReasonKey = reason ? PEER_REASON_KEYS[reason] : undefined;
  if (peerReasonKey) return t(peerReasonKey);
  const map: Record<ErrorCode, () => string> = {
    INVALID_INPUT: () => t('error.INVALID_INPUT', { detail: err.message }),
    ENV_PROBE_TIMEOUT: () => t('error.ENV_PROBE_TIMEOUT'),
    ENV_PROBE_FAILED: () => t('error.ENV_PROBE_FAILED', { detail: err.message }),
    PTY_NOT_FOUND: () => t('error.PTY_NOT_FOUND'),
    PTY_SPAWN_FAILED: () => t('error.PTY_SPAWN_FAILED', { detail: err.message }),
    PTY_WRITE_FAILED: () => t('error.PTY_WRITE_FAILED', { detail: err.message }),
    PTY_RESIZE_FAILED: () => t('error.PTY_RESIZE_FAILED', { detail: err.message }),
    PTY_KILL_FAILED: () => t('error.PTY_KILL_FAILED', { detail: err.message }),
    WINDOW_NOT_FOUND: () => t('error.WINDOW_NOT_FOUND'),
    VIBRANCY_UNSUPPORTED: () => t('error.VIBRANCY_UNSUPPORTED', { detail: err.message }),
    PATH_OUT_OF_BOUNDS: () => t('error.PATH_OUT_OF_BOUNDS', { detail: err.message }),
    FS_ERROR: () => t('error.FS_ERROR', { detail: err.message }),
    CONFIG_IO_ERROR: () => t('error.CONFIG_IO_ERROR', { detail: err.message }),
    PRESET_INVALID: () => t('error.PRESET_INVALID', { detail: err.message }),
    PROJECT_NOT_FOUND: () =>
      t('error.PROJECT_NOT_FOUND', { projectRoot: findParam(err, 'projectRoot') || '?' }),
    TRASH_FAILED: () => t('error.TRASH_FAILED', { detail: err.message }),
    CLIPBOARD_ERROR: () => t('error.CLIPBOARD_ERROR', { detail: err.message }),
    GIT_ERROR: () => t('error.GIT_ERROR', { detail: err.message }),
    LSP_ERROR: () => t('error.LSP_ERROR', { detail: err.message }),
    SSH_ERROR: () => t('error.SSH_ERROR', { detail: err.message }),
    SFTP_ERROR: () => t('error.SFTP_ERROR', { detail: err.message }),
    SECRET_STORE_ERROR: () => t('error.SECRET_STORE_ERROR', { detail: err.message }),
    TUNNEL_ERROR: () => t('error.TUNNEL_ERROR', { detail: err.message }),
    DB_ERROR: () => t('error.DB_ERROR', { detail: err.message }),
    DB_REPLACE_UNSUPPORTED: () => t('error.DB_REPLACE_UNSUPPORTED'),
    DB_READ_ONLY_BLOCKED: () => t('error.DB_READ_ONLY_BLOCKED', { detail: err.message }),
    DB_UNSAFE_QUERY_BLOCKED: () => t('error.DB_UNSAFE_QUERY_BLOCKED', { detail: err.message }),
    DB_DRIVER_ERROR: () => t('error.DB_DRIVER_ERROR', { detail: err.message }),
    TIMEOUT: () => t('error.TIMEOUT', { detail: err.message }),
    AUTH_FAILED: () => t('error.AUTH_FAILED', { detail: err.message }),
    BACKGROUND_MEDIA_TOO_LARGE: () =>
      t('error.BACKGROUND_MEDIA_TOO_LARGE', { maxMb: findParam(err, 'maxMb') || '40' }),
    BACKGROUND_MEDIA_UNSUPPORTED: () => t('error.BACKGROUND_MEDIA_UNSUPPORTED'),
    PEER_LINK_ERROR: () => t('error.PEER_LINK_ERROR'),
    PEER_AUTH_FAILED: () => t('error.PEER_AUTH_FAILED'),
    PEER_RATE_LIMITED: () => t('error.PEER_RATE_LIMITED'),
    PEER_PAIRING_INCOMPLETE: () => t('error.PEER_PAIRING_INCOMPLETE'),
    KVM_ACCESS_CHECK_FAILED: () => t('error.KVM_ACCESS_CHECK_FAILED'),
    LOGIN_STARTUP_FAILED: () => t('error.LOGIN_STARTUP_FAILED'),
    INTERNAL_ERROR: () => t('error.INTERNAL_ERROR', { detail: err.message }),
  };
  const base = map[err.code]();
  const isMac =
    typeof navigator === 'undefined' ||
    /Mac/i.test(navigator.platform || navigator.userAgent || 'Mac');
  if (
    isMac &&
    LOCAL_NETWORK_ERROR_CODES.has(err.code) &&
    /no route to host|ehostunreach/i.test(err.message)
  ) {
    return `${base}${t('error.localNetworkHint')}`;
  }
  return base;
}

const LOCAL_NETWORK_ERROR_CODES = new Set<ErrorCode>([
  'GIT_ERROR',
  'SSH_ERROR',
  'SFTP_ERROR',
  'TUNNEL_ERROR',
  'DB_ERROR',
  'DB_DRIVER_ERROR',
  'PEER_LINK_ERROR',
]);

function findParam(err: AppErrorPayload, key: string): string | undefined {
  return err.params?.find(([k]) => k === key)?.[1];
}

const PEER_REASON_KEYS: Partial<Record<string, NoParamMessageKey>> = {
  peerOffline: 'peerLink.reason.peerOffline',
  beamTooLarge: 'peerLink.reason.beamTooLarge',
  beamAckTimeout: 'peerLink.reason.beamAckTimeout',
  beamCancelled: 'peerLink.reason.beamCancelled',
  beamReadFailed: 'peerLink.reason.beamReadFailed',
  clipboardEmpty: 'peerLink.reason.clipboardEmpty',
  peerQueueBusy: 'peerLink.reason.peerQueueBusy',
  peerProtocol: 'peerLink.reason.peerProtocol',
};

/** Localized text for a stable peer-link reason key, or `null` when unknown. */
export function peerReasonMessage(reason: string | null | undefined, t: TranslateFn = translate()) {
  const key = reason ? PEER_REASON_KEYS[reason] : undefined;
  return key ? t(key) : null;
}

/** Peer-link flavoured error text: never echoes the raw backend message. */
export function formatPeerError(err: AppErrorPayload, t: TranslateFn = translate()): string {
  const reason = findParam(err, 'reason');
  if (reason && (PEER_REASON_KEYS[reason] || reason.startsWith('peerIdentity'))) {
    return formatAppError(err, t);
  }
  if (PEER_DETAIL_CODES.has(err.code)) return t('peerLink.errorGeneric');
  return formatAppError(err, t);
}

const PEER_DETAIL_CODES = new Set<ErrorCode>([
  'CLIPBOARD_ERROR',
  'TIMEOUT',
  'FS_ERROR',
  'INTERNAL_ERROR',
]);

export type { MessageKey, NoParamMessageKey, SupportedLocale, TranslateFn };
export { resolveSystemLocale, useI18nStore };
