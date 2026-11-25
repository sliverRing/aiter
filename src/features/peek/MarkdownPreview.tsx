import { type ReactNode, useState } from 'react';

import { useI18n } from '@/core/i18n';
import { clipboardWriteText, openExternalUrl } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { useSkinStore } from '@/skins';
import { MermaidDiagram } from './MermaidDiagram';

export interface MarkdownPreviewProps {
  relPath: string;
  content: string;
  onOpenRelPath?: ((relPath: string) => void) | undefined;
}

function resolveRelativeTarget(currentRelPath: string, href: string): string {
  if (href.startsWith('/')) return href.slice(1);
  const baseParts = currentRelPath.split('/').slice(0, -1);
  for (const part of href.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') baseParts.pop();
    else baseParts.push(part);
  }
  return baseParts.join('/');
}

function renderInlineMarkdown(
  text: string,
  currentRelPath: string,
  onOpenRelPath: ((relPath: string) => void) | undefined,
  keyPrefix: string,
): ReactNode[] {
  const tokens: ReactNode[] = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null = regex.exec(text);

  while (match !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const raw = match[0];
    const tokenKey = `${keyPrefix}-${match.index}`;
    if (raw.startsWith('`') && raw.endsWith('`')) {
      tokens.push(
        <code
          key={tokenKey}
          className="rounded-[4px] bg-hover px-1 py-0.5 font-mono text-[11.5px] text-accent-alt"
        >
          {raw.slice(1, -1)}
        </code>,
      );
    } else if (raw.startsWith('**') && raw.endsWith('**')) {
      tokens.push(
        <strong key={tokenKey} className="font-semibold text-primary">
          {raw.slice(2, -2)}
        </strong>,
      );
    } else if (raw.startsWith('*') && raw.endsWith('*')) {
      tokens.push(
        <em key={tokenKey} className="italic text-primary">
          {raw.slice(1, -1)}
        </em>,
      );
    } else if (raw.startsWith('[')) {
      const splitIdx = raw.indexOf('](');
      const label = splitIdx > 1 ? raw.slice(1, splitIdx) : raw;
      const href = splitIdx > 1 ? raw.slice(splitIdx + 2, -1).trim() : '';
      const isExternal = /^https?:\/\//i.test(href) || /^mailto:/i.test(href);
      tokens.push(
        <button
          key={tokenKey}
          type="button"
          onClick={() => {
            if (isExternal) {
              void openExternalUrl(href);
            } else if (href && !href.startsWith('#') && onOpenRelPath) {
              onOpenRelPath(resolveRelativeTarget(currentRelPath, href.split('#')[0] ?? href));
            }
          }}
          className="cursor-pointer text-accent-alt underline underline-offset-2 hover:text-primary"
        >
          {label}
        </button>,
      );
    }
    lastIndex = match.index + raw.length;
    match = regex.exec(text);
  }

  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }
  return tokens;
}

function CodeFenceBlock({ lang, code }: { lang: string; code: string }) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);
  const [copied, setCopied] = useState(false);

  return (
    <div className="my-3 overflow-hidden rounded-skin-sm border border-subtle bg-terminal/75">
      <div className="flex items-center justify-between border-b border-subtle px-2.5 py-1 text-[10px] text-muted">
        <span className="font-mono uppercase">{lang || 'text'}</span>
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
      <pre className="overflow-x-auto p-3 font-mono text-[11.5px] leading-[1.5] text-primary">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MarkdownPreview({ relPath, content, onOpenRelPath }: MarkdownPreviewProps) {
  const { t } = useI18n();
  if (!content.trim()) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-[12px] text-muted">
        {t('peek.previewEmpty')}
      </div>
    );
  }

  const lines = content.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();
    const blockKey = `md-${i}`;

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith('```')) {
        codeLines.push(lines[i] ?? '');
        i += 1;
      }
      i += 1;
      const codeBody = codeLines.join('\n');
      if (lang.toLowerCase() === 'mermaid') {
        blocks.push(<MermaidDiagram key={blockKey} code={codeBody} />);
      } else {
        blocks.push(<CodeFenceBlock key={blockKey} lang={lang} code={codeBody} />);
      }
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch?.[1] && headingMatch[2]) {
      const level = headingMatch[1].length;
      const body = renderInlineMarkdown(headingMatch[2], relPath, onOpenRelPath, blockKey);
      const cls =
        level === 1
          ? 'mt-4 mb-2 border-b border-subtle pb-1.5 font-display text-[18px] font-semibold text-primary'
          : level === 2
            ? 'mt-4 mb-1.5 font-display text-[15px] font-semibold text-primary'
            : 'mt-3 mb-1 font-display text-[13px] font-semibold text-primary';
      const HeadingTag =
        level === 1
          ? 'h1'
          : level === 2
            ? 'h2'
            : level === 3
              ? 'h3'
              : level === 4
                ? 'h4'
                : level === 5
                  ? 'h5'
                  : 'h6';
      blocks.push(
        <HeadingTag key={blockKey} className={cls}>
          {body}
        </HeadingTag>,
      );
      i += 1;
      continue;
    }

    if (/^([-*_]){3,}$/.test(trimmed)) {
      blocks.push(<hr key={blockKey} className="my-4 border-subtle" />);
      i += 1;
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('>')) {
        quoteLines.push((lines[i] ?? '').trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push(
        <blockquote
          key={blockKey}
          className="my-2.5 border-l-2 border-accent-alt/60 bg-hover/40 px-3 py-1.5 text-[12.5px] leading-[1.6] text-secondary"
        >
          {renderInlineMarkdown(quoteLines.join(' '), relPath, onOpenRelPath, blockKey)}
        </blockquote>,
      );
      continue;
    }

    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1] ?? '')
    ) {
      const splitPipeRow = (raw: string) =>
        raw
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = splitPipeRow(trimmed);
      i += 2;
      const rows: Array<{ rowKey: string; cells: string[] }> = [];
      while (i < lines.length && (lines[i] ?? '').includes('|') && (lines[i] ?? '').trim()) {
        rows.push({ rowKey: `${blockKey}-r-${i}`, cells: splitPipeRow(lines[i] ?? '') });
        i += 1;
      }
      blocks.push(
        <div key={blockKey} className="my-3 overflow-x-auto rounded-skin-sm border border-subtle">
          <table className="w-full border-collapse text-left text-[11.5px]">
            <thead>
              <tr className="border-b border-subtle bg-sidebar/60">
                {headers.map((h, hPos) => (
                  <th
                    key={`${blockKey}-th-${hPos}-${h}`}
                    className="px-2.5 py-1.5 font-semibold text-primary"
                  >
                    {renderInlineMarkdown(h, relPath, onOpenRelPath, `${blockKey}-h-${hPos}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.rowKey} className="border-b border-subtle/60 last:border-b-0">
                  {headers.map((_, cPos) => (
                    <td key={`${row.rowKey}-c-${cPos}`} className="px-2.5 py-1.5 text-secondary">
                      {renderInlineMarkdown(
                        row.cells[cPos] ?? '',
                        relPath,
                        onOpenRelPath,
                        `${row.rowKey}-${cPos}`,
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    if (/^[-*+]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
      const ordered = /^\d+\.\s+/.test(trimmed);
      const items: Array<{ itemKey: string; text: string }> = [];
      while (i < lines.length) {
        const cur = (lines[i] ?? '').trim();
        const matchItem = ordered ? cur.match(/^\d+\.\s+(.+)$/) : cur.match(/^[-*+]\s+(.+)$/);
        if (!matchItem?.[1]) break;
        items.push({ itemKey: `${blockKey}-li-${i}`, text: matchItem[1] });
        i += 1;
      }
      const ListTag = ordered ? 'ol' : 'ul';
      blocks.push(
        <ListTag
          key={blockKey}
          className={[
            'my-2 space-y-1 pl-5 text-[12.5px] leading-[1.6] text-secondary',
            ordered ? 'list-decimal' : 'list-disc',
          ].join(' ')}
        >
          {items.map((item) => {
            const task = item.text.match(/^\[(x|X| )\]\s+(.+)$/);
            if (task?.[2]) {
              const checked = task[1] !== ' ';
              return (
                <li key={item.itemKey} className="list-none -ml-3 flex items-start gap-1.5">
                  <span className="mt-0.5 font-mono text-[11px] text-accent-alt">
                    {checked ? '[✓]' : '[ ]'}
                  </span>
                  <span>{renderInlineMarkdown(task[2], relPath, onOpenRelPath, item.itemKey)}</span>
                </li>
              );
            }
            return (
              <li key={item.itemKey}>
                {renderInlineMarkdown(item.text, relPath, onOpenRelPath, item.itemKey)}
              </li>
            );
          })}
        </ListTag>,
      );
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      (lines[i] ?? '').trim() &&
      !(lines[i] ?? '').trim().startsWith('```') &&
      !/^(#{1,6})\s+/.test((lines[i] ?? '').trim()) &&
      !(lines[i] ?? '').trim().startsWith('>') &&
      !/^([-*_]){3,}$/.test((lines[i] ?? '').trim()) &&
      !/^[-*+]\s+/.test((lines[i] ?? '').trim()) &&
      !/^\d+\.\s+/.test((lines[i] ?? '').trim())
    ) {
      paraLines.push((lines[i] ?? '').trim());
      i += 1;
    }
    blocks.push(
      <p key={blockKey} className="my-2 text-[12.5px] leading-[1.65] text-secondary">
        {renderInlineMarkdown(paraLines.join(' '), relPath, onOpenRelPath, blockKey)}
      </p>,
    );
  }

  return <div className="h-full overflow-y-auto px-5 py-4 select-text">{blocks}</div>;
}
