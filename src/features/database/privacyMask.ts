import type { DbCellValue, DbTableMeta, QueryColumnMeta } from '@/core/contracts/generated';

const SENSITIVE_COLUMN_RE =
  /(?:^|_)(?:phone|mobile|tel|email|mail|pass|password|pwd|token|secret|api_key|apikey|access_key|private_key|id_card|idcard|ssn|passport|bank_card|card_no|cvv|salt|auth)(?:$|_)/i;

export function isSensitiveColumnName(colName: string): boolean {
  return SENSITIVE_COLUMN_RE.test(colName.trim());
}

export function maskSensitiveValue(colName: string, raw: string | null): string | null {
  if (raw === null) return null;
  if (!isSensitiveColumnName(colName)) return raw;
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  const atIdx = trimmed.indexOf('@');
  if (atIdx > 0) {
    const domain = trimmed.slice(atIdx);
    return `${trimmed[0]}***${domain}`;
  }
  if (trimmed.length <= 4) return '****';
  return `${trimmed.slice(0, 2)}***${trimmed.slice(-2)}`;
}

export type CopyRowFormat = 'json' | 'csv' | 'markdown' | 'sql' | 'tsv' | 'ai-masked';

export function formatRowsAs(
  format: CopyRowFormat,
  columns: readonly QueryColumnMeta[],
  rows: readonly (readonly DbCellValue[])[],
  tableName = 'table_name',
): string {
  const colNames = columns.map((c) => c.name);
  const cellText = (cell: DbCellValue | undefined, colName: string, mask: boolean): string => {
    if (!cell || cell.isNull) return 'NULL';
    const raw = cell.text ?? '';
    if (!mask) return raw;
    return maskSensitiveValue(colName, raw) ?? 'NULL';
  };

  if (format === 'json') {
    const objs = rows.map((row) => {
      const rec: Record<string, string | null> = {};
      columns.forEach((col, i) => {
        const cell = row[i];
        rec[col.name] = !cell || cell.isNull ? null : (cell.text ?? '');
      });
      return rec;
    });
    return JSON.stringify(objs.length === 1 ? objs[0] : objs, null, 2);
  }

  if (format === 'csv' || format === 'tsv') {
    const sep = format === 'csv' ? ',' : '\t';
    const esc = (v: string) =>
      format === 'csv' && (v.includes(',') || v.includes('"') || v.includes('\n'))
        ? `"${v.replace(/"/g, '""')}"`
        : v;
    const header = colNames.map(esc).join(sep);
    const body = rows.map((row) =>
      columns
        .map((_c, i) => {
          const cell = row[i];
          return cell && !cell.isNull ? esc(cell.text ?? '') : '';
        })
        .join(sep),
    );
    return [header, ...body].join('\n');
  }

  if (format === 'markdown' || format === 'ai-masked') {
    const mask = format === 'ai-masked';
    const header = `| ${colNames.join(' | ')} |`;
    const divider = `| ${colNames.map(() => '---').join(' | ')} |`;
    const body = rows.map(
      (row) =>
        `| ${columns
          .map((c, i) => cellText(row[i], c.name, mask).replace(/\|/g, '\\|').replace(/\n/g, ' '))
          .join(' | ')} |`,
    );
    const md = [header, divider, ...body].join('\n');
    if (!mask) return md;
    return `Sample rows from \`${tableName}\` (sensitive columns masked):\n\n${md}`;
  }

  const qCols = colNames.map((c) => `"${c.replace(/"/g, '""')}"`).join(', ');
  const qTbl = `"${tableName.replace(/"/g, '""')}"`;
  return rows
    .map((row) => {
      const vals = row.map((cell) => {
        if (!cell || cell.isNull) return 'NULL';
        if (cell.cellType === 'int' || cell.cellType === 'float') return cell.text ?? '0';
        if (cell.cellType === 'bool') return cell.text === 'true' ? 'TRUE' : 'FALSE';
        return `'${(cell.text ?? '').replace(/'/g, "''")}'`;
      });
      return `INSERT INTO ${qTbl} (${qCols}) VALUES (${vals.join(', ')});`;
    })
    .join('\n');
}

export function buildTableDdlSnippet(table: DbTableMeta): string {
  if (table.ddl?.trim()) return table.ddl.trim();
  const cols = table.columns.map((c) => {
    const nn = c.nullable ? '' : ' NOT NULL';
    const pk = c.isPrimaryKey ? ' PRIMARY KEY' : '';
    const def = c.defaultValue ? ` DEFAULT ${c.defaultValue}` : '';
    return `  ${c.name} ${c.dataType}${nn}${pk}${def}`;
  });
  for (const fk of table.foreignKeys) {
    cols.push(
      `  CONSTRAINT ${fk.name} FOREIGN KEY (${fk.columnName}) REFERENCES ${fk.refTable}(${fk.refColumn})`,
    );
  }
  const idxLines = table.indexes
    .filter((i) => !i.primary && i.columns.length > 0)
    .map(
      (i) =>
        `CREATE ${i.unique ? 'UNIQUE ' : ''}INDEX ${i.name} ON ${table.name} (${i.columns.join(', ')});`,
    );
  return [`CREATE TABLE ${table.name} (\n${cols.join(',\n')}\n);`, ...idxLines].join('\n');
}

export function formatTimestampDual(raw: string): { local: string; utc: string } | null {
  const num = Number(raw.trim());
  if (!Number.isFinite(num) || num <= 0) return null;
  // Detect seconds (~1e9..1e10) vs milliseconds (~1e12..1e13)
  let ms = num;
  if (num >= 1_000_000_000 && num < 100_000_000_000) {
    ms = num * 1000;
  } else if (num < 1_000_000_000_000 || num > 9_999_999_999_999) {
    return null;
  }
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return {
    local: d.toLocaleString(),
    utc: d.toISOString(),
  };
}
