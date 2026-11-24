import { create } from 'zustand';

import type { LocalePreference, SupportedLocale } from './types';

export function resolveSystemLocale(rawLang?: string): SupportedLocale {
  const source = rawLang ?? (typeof navigator !== 'undefined' ? navigator.language : 'zh-CN');
  return source.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
}

interface I18nState {
  preference: LocalePreference;
  resolvedLocale: SupportedLocale;
  setPreference: (preference: LocalePreference) => void;
  toggleLocale: () => void;
}

export const useI18nStore = create<I18nState>((set, get) => ({
  preference: 'system',
  resolvedLocale: resolveSystemLocale(),
  setPreference: (preference) => {
    const resolvedLocale = preference === 'system' ? resolveSystemLocale() : preference;
    if (typeof document !== 'undefined') {
      document.documentElement.lang = resolvedLocale;
    }
    set({ preference, resolvedLocale });
  },
  toggleLocale: () => {
    const next: SupportedLocale = get().resolvedLocale === 'zh-CN' ? 'en-US' : 'zh-CN';
    get().setPreference(next);
  },
}));
