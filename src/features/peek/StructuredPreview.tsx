import { useMemo, useState } from 'react';

import { useI18n } from '@/core/i18n';
import { SkinIcon } from '@/design-system/icons';
import { useSkinStore } from '@/skins';
import { parseDelimitedTable, resolveDelimiterForPath } from './previewHelpers';

export interface StructuredPreviewProps {
  kind: 'csv' | 'json';
  relPath: string;
  content: string;
}

function JsonTreeNode({
  label,
  value,
  depth,
}: {
  label?: string | undefined;
  value: unknown;
  depth: number;
}) {
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const [expanded, setExpanded] = useState(depth < 2);

  const isObj = typeof value === 'object' && value !== null;
  const isArr = Array.isArray(value);

  if (!isObj) {
    const valColor =
      typeof value === 'string'
        ? 'text-status-added'
        : typeof value === 'number' || typeof value === 'boolean'
          ? 'text-accent-alt'
          : 'text-muted';
    return (
      <div className="flex items-baseline gap-1.5 py-0.5 font-mono text-[11.5px]">
        {label !== undefined ? <span className="text-secondary">{label}:</span> : null}
        <span className={valColor}>{JSON.stringify(value)}</span>
      </div>
    );
  }

  const entries = isArr
    ? value.map((v, idx) => [String(idx), v] as const)
    : Object.entries(value as Record<string, unknown>);

  return (
    <div className="font-mono text-[11.5px]">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full cursor-pointer items-center gap-1 rounded-[4px] py-0.5 text-left hover:bg-hover"
      >
        <SkinIcon
          name={expanded ? 'chevron-down' : 'chevron-right'}
          size={14}
          packId={packId}
          className="shrink-0 text-muted"
        />
        {label !== undefined ? <span className="text-secondary">{label}:</span> : null}
        <span className="text-muted">
          {isArr ? `Array(${entries.length})` : `Object(${entries.length})`}
        </span>
      </button>
      {expanded && entries.length > 0 ? (
        <div className="ml-3 border-l border-subtle pl-2.5">
          {entries.map(([k, v]) => (
            <JsonTreeNode key={`${depth}-${k}`} label={k} value={v} depth={depth + 1} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function StructuredPreview({ kind, relPath, content }: StructuredPreviewProps) {
  const { t } = useI18n();
  const tableData = useMemo(() => {
    if (kind !== 'csv') return null;
    return parseDelimitedTable(content, resolveDelimiterForPath(relPath));
  }, [kind, relPath, content]);

  const jsonResult = useMemo(() => {
    if (kind !== 'json') return null;
    try {
      return { ok: true as const, value: JSON.parse(content) as unknown };
    } catch (err: unknown) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
    }
  }, [kind, content]);

  if (kind === 'json') {
    if (!jsonResult?.ok) {
      return (
        <div className="flex h-full items-center justify-center px-6 text-center text-[12px] text-status-deleted">
          {jsonResult?.error ?? t('peek.jsonInvalid')}
        </div>
      );
    }
    return (
      <div className="h-full overflow-auto px-4 py-3 select-text">
        <JsonTreeNode value={jsonResult.value} depth={0} />
      </div>
    );
  }

  const structuredTable = useMemo(() => {
    if (!tableData || tableData.headers.length === 0) return null;
    const cols = tableData.headers.map((label, pos) => ({
      id: `col-${pos}-${label}`,
      label,
      pos,
    }));
    const rows = tableData.rows.map((cells, rPos) => ({
      id: `row-${rPos}`,
      rowNumber: rPos + 1,
      cells: cols.map((col) => ({
        id: `row-${rPos}-${col.id}`,
        value: cells[col.pos] ?? '',
      })),
    }));
    return { cols, rows, truncated: tableData.truncated };
  }, [tableData]);

  if (!structuredTable) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-[12px] text-muted">
        {t('peek.previewEmpty')}
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between border-b border-subtle bg-sidebar/40 px-3 py-1 text-[10.5px] text-muted">
        <span>
          {t('peek.tableSummary', {
            rows: structuredTable.rows.length,
            cols: structuredTable.cols.length,
          })}
          {structuredTable.truncated ? ` · ${t('search.truncatedBadge')}` : ''}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto select-text">
        <table className="w-full border-collapse text-left font-mono text-[11px]">
          <thead className="sticky top-0 z-10 bg-sidebar">
            <tr className="border-b border-subtle">
              <th className="w-10 border-r border-subtle/60 px-2 py-1.5 text-right text-muted">
                #
              </th>
              {structuredTable.cols.map((col) => (
                <th
                  key={col.id}
                  className="border-r border-subtle/60 px-2.5 py-1.5 font-semibold text-primary last:border-r-0"
                >
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {structuredTable.rows.map((row) => (
              <tr key={row.id} className="border-b border-subtle/60 hover:bg-hover/50">
                <td className="border-r border-subtle/60 px-2 py-1 text-right text-muted tabular-nums-strict">
                  {row.rowNumber}
                </td>
                {row.cells.map((cell) => (
                  <td
                    key={cell.id}
                    className="max-w-[320px] truncate border-r border-subtle/60 px-2.5 py-1 text-secondary last:border-r-0"
                  >
                    {cell.value}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
