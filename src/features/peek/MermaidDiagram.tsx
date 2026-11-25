import { useEffect, useId, useRef, useState } from 'react';

import { useI18n } from '@/core/i18n';
import { clipboardWriteText } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { useSkinStore } from '@/skins';

export interface MermaidDiagramProps {
  code: string;
}

function readCssVar(name: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback;
  const val = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return val || fallback;
}

export function MermaidDiagram({ code }: MermaidDiagramProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const skinId = useSkinStore((s) => s.activeSkin.meta.id);
  const skinMode = useSkinStore((s) => s.activeSkin.meta.mode);
  const showToast = useToastStore((s) => s.showToast);

  const rawId = useId();
  const safeId = `aiter_mmd_${rawId.replace(/[^a-zA-Z0-9_]/g, '_')}`;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: skinId triggers re-render to pick up new CSS variable colors
  useEffect(() => {
    if (showSource) return;
    let cancelled = false;
    setErrorMsg(null);

    void import('mermaid')
      .then(async ({ default: mermaid }) => {
        if (cancelled) return;
        const bgSurface = readCssVar('--bg-surface', 'currentColor');
        const bgTerminal = readCssVar('--bg-terminal', bgSurface);
        const textPrimary = readCssVar('--text-primary', 'currentColor');
        const textSecondary = readCssVar('--text-secondary', textPrimary);
        const accentAlt = readCssVar('--accent-alt', textPrimary);
        const borderSubtle = readCssVar('--border-subtle', textSecondary);

        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: 'base',
          themeVariables: {
            darkMode: skinMode === 'dark',
            background: bgTerminal,
            primaryColor: bgSurface,
            primaryTextColor: textPrimary,
            primaryBorderColor: borderSubtle,
            secondaryColor: bgTerminal,
            secondaryTextColor: textSecondary,
            lineColor: accentAlt,
            textColor: textPrimary,
            nodeBorder: accentAlt,
            clusterBkg: bgTerminal,
            clusterBorder: borderSubtle,
          },
        });

        const rendered = await mermaid.render(`${safeId}_${Date.now()}`, code);
        if (cancelled || !containerRef.current) return;
        containerRef.current.innerHTML = rendered.svg;
        rendered.bindFunctions?.(containerRef.current);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : t('peek.mermaidRenderError');
        setErrorMsg(msg || t('peek.mermaidRenderError'));
      });

    return () => {
      cancelled = true;
    };
  }, [code, safeId, showSource, skinId, skinMode, t]);

  return (
    <div className="my-3 overflow-hidden rounded-skin-sm border border-subtle bg-terminal/75">
      <div className="flex items-center justify-between border-b border-subtle px-2.5 py-1 text-[10px] text-muted">
        <span className="font-mono uppercase">MERMAID</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowSource((prev) => !prev)}
            className="cursor-pointer rounded-[4px] px-1.5 py-0.5 text-secondary hover:bg-hover hover:text-primary"
          >
            {showSource ? t('peek.mermaidDiagram') : t('peek.mermaidSource')}
          </button>
          <button
            type="button"
            onClick={() => {
              void clipboardWriteText(code).then(
                () => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1200);
                },
                () => showToast(t('toast.clipboardFailed'), 'error'),
              );
            }}
            className="inline-flex cursor-pointer items-center gap-1 rounded-[4px] px-1.5 py-0.5 text-secondary hover:bg-hover hover:text-primary"
          >
            <SkinIcon name="copy-path" size={14} packId={packId} />
            <span>{copied ? t('peek.previewCopied') : t('history.copyBtn')}</span>
          </button>
        </div>
      </div>

      {showSource || errorMsg ? (
        <div>
          {errorMsg && !showSource ? (
            <div className="border-b border-subtle/60 bg-hover/35 px-3 py-1.5 text-[11px] text-status-waiting">
              {t('peek.mermaidRenderError')}
            </div>
          ) : null}
          <pre className="overflow-x-auto p-3 font-mono text-[11.5px] leading-[1.5] text-primary">
            <code>{code}</code>
          </pre>
        </div>
      ) : (
        <div
          ref={containerRef}
          className="flex min-h-[72px] items-center justify-center overflow-x-auto p-3"
        />
      )}
    </div>
  );
}
