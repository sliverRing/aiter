import type {
  DbCellValue,
  DbColumnMeta,
  DbTableMeta,
  QueryColumnMeta,
} from '@/core/contracts/generated';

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

export function formatCellCopyText(cell: DbCellValue | undefined): string {
  if (!cell || cell.isNull) return 'NULL';
  return cell.text ?? '';
}

export function formatColumnValues(
  colIdx: number,
  rows: readonly (readonly DbCellValue[])[],
): string {
  return rows.map((row) => formatCellCopyText(row[colIdx])).join('\n');
}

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

export interface ColumnTooltipLabels {
  formatType: (typeDesc: string) => string;
  formatComment: (comment: string) => string;
  formatFk: (target: string) => string;
  nullable: string;
  notNull: string;
  primaryKey: string;
}

export function resolveColumnTypeBadge(dataType = ''): string {
  const lower = dataType.toLowerCase();
  if (!lower) return 'Aa';
  if (lower.includes('bool')) return 'T/F';
  if (lower.includes('json')) return '{}';
  if (lower.includes('uuid')) return 'ID';
  if (lower.includes('byte') || lower.includes('blob') || lower.includes('binary')) return 'BIN';
  if (lower.includes('timestamp') || lower.includes('date') || lower.includes('time')) return 'TS';
  if (
    lower.includes('int') ||
    lower.includes('serial') ||
    lower.includes('numeric') ||
    lower.includes('decimal') ||
    lower.includes('float') ||
    lower.includes('double') ||
    lower.includes('real')
  ) {
    return '#';
  }
  return 'Aa';
}

export function isNumericColumnType(dataType = ''): boolean {
  return resolveColumnTypeBadge(dataType) === '#';
}

export function computeDefaultColumnWidth(
  colName: string,
  dataType = '',
  isPrimaryKey = false,
): number {
  const lowerName = colName.toLowerCase();
  const lowerType = dataType.toLowerCase();
  const namePx = Math.ceil(colName.length * 7.8) + (isPrimaryKey ? 52 : 42);
  if (lowerName === 'id' && (lowerType.includes('int') || lowerType.includes('serial'))) {
    return Math.max(88, namePx);
  }
  const valueFloor =
    lowerType.includes('timestamp') ||
    lowerType.includes('datetime') ||
    lowerName.endsWith('_at') ||
    lowerName.endsWith('_time')
      ? 176
      : lowerType.includes('uuid')
        ? 224
        : 128;
  return Math.min(300, Math.max(valueFloor, namePx));
}

export function computeAutoFitColumnWidth(
  colName: string,
  dataType: string,
  isPrimaryKey: boolean,
  sampleValues: readonly (string | null | undefined)[],
): number {
  const badgeExtra = isPrimaryKey ? 24 : resolveColumnTypeBadge(dataType).length * 6 + 10;
  const base = Math.ceil(colName.length * 7.8) + badgeExtra + 28;
  let maxChars = 0;
  for (const val of sampleValues) {
    if (!val) continue;
    const oneLine = val.replace(/\s+/g, ' ');
    if (oneLine.length > maxChars) maxChars = oneLine.length;
  }
  const contentPx = Math.ceil(Math.min(maxChars, 56) * 7.2) + 26;
  return Math.min(440, Math.max(84, base, contentPx));
}

export function buildColumnHeaderTooltip(
  col: QueryColumnMeta,
  tableCol: DbColumnMeta | undefined,
  labels: ColumnTooltipLabels,
): string {
  const lines: string[] = [col.isPrimaryKey ? `${col.name}  [${labels.primaryKey}]` : col.name];
  const effectiveType = (tableCol?.dataType || col.dataType || '').trim();
  const effectiveNullable = tableCol ? tableCol.nullable : col.nullable;
  const typeMeta = [
    effectiveType,
    effectiveNullable === true
      ? labels.nullable
      : effectiveNullable === false
        ? labels.notNull
        : '',
  ].filter(Boolean);
  if (typeMeta.length > 0) {
    lines.push(labels.formatType(typeMeta.join(' · ')));
  }
  const effectiveComment = (tableCol?.comment ?? col.comment ?? '').trim();
  if (effectiveComment) {
    lines.push(labels.formatComment(effectiveComment));
  }
  if (col.fkTargetTable) {
    lines.push(labels.formatFk(`${col.fkTargetTable}.${col.fkTargetColumn ?? 'id'}`));
  }
  return lines.join('\n');
}

export function buildTableDdlSnippet(table: DbTableMeta): string {
  if (table.ddl?.trim()) return table.ddl.trim();
  const cols = table.columns.map((c) => {
    const nn = c.nullable ? '' : ' NOT NULL';
    const pk = c.isPrimaryKey ? ' PRIMARY KEY' : '';
    const def = c.defaultValue ? ` DEFAULT ${c.defaultValue}` : '';
    const cmt = c.comment?.trim() ? ` /* ${c.comment.trim().replace(/\*\//g, '* /')} */` : '';
    return `  ${c.name} ${c.dataType}${nn}${pk}${def}${cmt}`;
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
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (Number.isFinite(num) && num > 0) {
    let ms = num;
    if (num >= 1_000_000_000 && num < 100_000_000_000) {
      ms = num * 1000;
    } else if (num < 1_000_000_000_000 || num > 9_999_999_999_999) {
      return null;
    }
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return null;
    return { local: d.toLocaleString(), utc: d.toISOString() };
  }
  if (/^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}/.test(trimmed)) {
    const parsed = Date.parse(trimmed.includes('T') ? trimmed : trimmed.replace(' ', 'T'));
    if (!Number.isNaN(parsed)) {
      const d = new Date(parsed);
      return { local: d.toLocaleString(), utc: d.toISOString() };
    }
  }
  return null;
}
