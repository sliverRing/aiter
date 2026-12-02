import type { enUS } from './locales/en-US';
import type { zhCN } from './locales/zh-CN';

export type SupportedLocale = 'zh-CN' | 'en-US';
export type LocalePreference = 'system' | SupportedLocale;
export type MessageKey = keyof typeof zhCN;
export type NoParamMessageKey = {
  [K in MessageKey]: (typeof zhCN)[K] extends `${string}{${string}}${string}` ? never : K;
}[MessageKey];

// Compile-time guarantee that en-US implements the exact key set of zh-CN.
type AssertExactKeys<A, B> =
  Exclude<keyof A, keyof B> extends never
    ? Exclude<keyof B, keyof A> extends never
      ? true
      : never
    : never;

export const _i18nKeyParityCheck: AssertExactKeys<typeof zhCN, typeof enUS> = true;

type ExtractPlaceholder<S extends string> = S extends `${string}{${infer Param}}${infer Rest}`
  ? Param | ExtractPlaceholder<Rest>
  : never;

export type ParamsForKey<K extends MessageKey> = [ExtractPlaceholder<(typeof zhCN)[K]>] extends [
  never,
]
  ? Record<string, never>
  : Record<ExtractPlaceholder<(typeof zhCN)[K]>, string | number>;

export type TranslateFn = <K extends MessageKey>(
  key: K,
  ...args: [ExtractPlaceholder<(typeof zhCN)[K]>] extends [never] ? [] : [ParamsForKey<K>]
) => string;
