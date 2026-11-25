export type RichPreviewKind = 'markdown' | 'image' | 'svg' | 'csv' | 'json';

const RASTER_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif']);

export function resolvePreviewKind(relPath: string): RichPreviewKind | null {
  const base = (relPath.split('/').pop() ?? relPath).toLowerCase();
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = base.slice(dot + 1);
  if (ext === 'md' || ext === 'mdx') return 'markdown';
  if (RASTER_IMAGE_EXTS.has(ext)) return 'image';
  if (ext === 'svg') return 'svg';
  if (ext === 'csv' || ext === 'tsv') return 'csv';
  if (ext === 'json') return 'json';
  return null;
}

export function isBinaryImagePath(relPath: string): boolean {
  return resolvePreviewKind(relPath) === 'image';
}

export function resolveDelimiterForPath(relPath: string): ',' | '\t' {
  return relPath.toLowerCase().endsWith('.tsv') ? '\t' : ',';
}

export interface DelimitedTableData {
  headers: string[];
  rows: string[][];
  truncated: boolean;
}

/**
 * RFC-4180 compliant CSV/TSV parser supporting quoted commas, newlines inside quotes,
 * and escaped double-quotes (`""`). Caps rendered body rows at `maxRows`.
 */
export function parseDelimitedTable(
  content: string,
  delimiter: ',' | '\t',
  maxRows = 500,
): DelimitedTableData {
  const parsedRows: string[][] = [];
  let curRow: string[] = [];
  let curField = '';
  let inQuotes = false;
  let truncated = false;

  const pushRow = () => {
    curRow.push(curField);
    curField = '';
    if (curRow.length === 1 && curRow[0] === '' && parsedRows.length === 0) {
      curRow = [];
      return;
    }
    if (parsedRows.length >= maxRows + 1) {
      truncated = true;
      curRow = [];
      return;
    }
    parsedRows.push(curRow);
    curRow = [];
  };

  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i] ?? '';
    if (inQuotes) {
      if (ch === '"') {
        if (content[i + 1] === '"') {
          curField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        curField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      curRow.push(curField);
      curField = '';
    } else if (ch === '\r') {
      if (content[i + 1] === '\n') i += 1;
      pushRow();
      if (truncated) break;
    } else if (ch === '\n') {
      pushRow();
      if (truncated) break;
    } else {
      curField += ch;
    }
  }

  if (!truncated && (curField.length > 0 || curRow.length > 0)) {
    pushRow();
  }

  const headers = parsedRows[0] ?? [];
  const rows = parsedRows.slice(1);
  return { headers, rows, truncated };
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
