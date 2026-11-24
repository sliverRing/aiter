import { describe, expect, it } from 'vitest';

import { createTranslator, formatAppError, resolveSystemLocale, useI18nStore } from './index';

describe('i18n engine', () => {
  it('resolves system locale cleanly for zh and non-zh', () => {
    expect(resolveSystemLocale('zh-CN')).toBe('zh-CN');
    expect(resolveSystemLocale('zh-TW')).toBe('zh-CN');
    expect(resolveSystemLocale('en-US')).toBe('en-US');
    expect(resolveSystemLocale('ja-JP')).toBe('en-US');
  });

  it('interpolates parameters in both zh-CN and en-US', () => {
    const tZh = createTranslator('zh-CN');
    const tEn = createTranslator('en-US');

    expect(tZh('toast.osc52Copied', { chars: 42 })).toContain('42');
    expect(tEn('toast.osc52Copied', { chars: 42 })).toContain('42');
  });

  it('formats structured backend AppErrorPayload without raw strings leaking', () => {
    const tEn = createTranslator('en-US');
    const msg = formatAppError(
      {
        code: 'PTY_NOT_FOUND',
        message: 'raw rust msg',
        params: [['ptyId', 'pane-9']],
      },
      tEn,
    );
    expect(msg).toBe('Terminal session is closed or unavailable');
    expect(msg).not.toContain('pane-9');
  });

  it('switches locale at runtime without side effects', () => {
    useI18nStore.getState().setPreference('en-US');
    expect(useI18nStore.getState().resolvedLocale).toBe('en-US');
    useI18nStore.getState().toggleLocale();
    expect(useI18nStore.getState().resolvedLocale).toBe('zh-CN');
  });
});
