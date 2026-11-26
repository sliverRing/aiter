import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import { useI18n } from '@/core/i18n';
import { SkinIcon } from '@/design-system/icons';
import { useSkinStore } from '@/skins';
import { type CodeLanguage, type SyntaxTokenKind, tokenizeCodeLines } from './codeHighlight';

export interface CodeSnippetBlockProps {
  code: string;
  language?: CodeLanguage | undefined;
  label?: string | undefined;
  headerBadge?: ReactNode | undefined;
  showPrompt?: boolean | undefined;
  onCopy?: ((code: string) => void) | undefined;
  className?: string | undefined;
}

const TOKEN_STYLES: Record<SyntaxTokenKind, CSSProperties | undefined> = {
  plain: undefined,
  keyword: { color: 'var(--syntax-keyword)', fontWeight: 500 },
  function: { color: 'var(--syntax-function)', fontWeight: 600 },
  string: { color: 'var(--syntax-string)' },
  number: { color: 'var(--syntax-number)' },
  type: { color: 'var(--syntax-type)' },
  comment: { color: 'var(--syntax-comment)', fontStyle: 'italic' },
  flag: { color: 'var(--syntax-number)' },
  operator: { color: 'var(--syntax-keyword)' },
};

export function CodeSnippetBlock({
  code,
  language = 'shell',
  label,
  headerBadge,
  showPrompt = false,
  onCopy,
  className,
}: CodeSnippetBlockProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  const lines = useMemo(() => {
    const rawLines = tokenizeCodeLines(code, language);
    let charOffset = 0;
    return rawLines.map((tokens) => {
      const lineKey = `l-${charOffset}`;
      const keyedTokens = tokens.map((tok) => {
        const tokKey = `t-${charOffset}-${tok.kind}`;
        charOffset += tok.text.length;
        return { ...tok, key: tokKey };
      });
      charOffset += 1;
      return { key: lineKey, tokens: keyedTokens };
    });
  }, [code, language]);

  const handleCopy = () => {
    if (!onCopy) return;
    onCopy(code);
    setCopied(true);
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setCopied(false);
    }, 1500);
  };

  return (
    <div
      className={[
        'overflow-hidden rounded-skin-sm border border-subtle bg-terminal/90 shadow-[var(--shadow-card)]',
        className ?? '',
      ].join(' ')}
    >
      {label || headerBadge || onCopy ? (
        <div className="flex items-center justify-between gap-2 border-b border-subtle/80 bg-sidebar/55 px-3 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <SkinIcon
              name={language === 'shell' ? 'cli-shell' : 'file-code'}
              size={14}
              packId={packId}
              className="shrink-0 text-accent-alt"
            />
            {label ? (
              <span className="truncate text-[11px] font-medium text-secondary">{label}</span>
            ) : null}
            {headerBadge}
          </div>
          {onCopy ? (
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex h-[22px] shrink-0 cursor-pointer items-center gap-1 rounded-[4px] px-2 text-[10.5px] text-secondary transition-colors hover:bg-hover hover:text-primary"
            >
              <SkinIcon
                name="copy-path"
                size={14}
                packId={packId}
                className={copied ? 'text-status-added' : 'text-muted'}
              />
              <span className={copied ? 'font-medium text-status-added' : undefined}>
                {copied ? t('common.copied') : t('common.copy')}
              </span>
            </button>
          ) : null}
        </div>
      ) : null}

      <pre className="overflow-x-auto px-3.5 py-2.5 font-mono text-[12px] leading-[1.6] text-primary">
        <code>
          {lines.map((line) => (
            <span key={line.key} className="block">
              {showPrompt ? (
                <span className="mr-2 select-none font-semibold text-accent-alt">$</span>
              ) : null}
              {line.tokens.map((tok) => (
                <span key={tok.key} style={TOKEN_STYLES[tok.kind]}>
                  {tok.text}
                </span>
              ))}
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}
