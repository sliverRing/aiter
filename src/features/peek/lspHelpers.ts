import type { Completion } from '@codemirror/autocomplete';
import type { Diagnostic } from '@codemirror/lint';
import type { Text } from '@codemirror/state';

import type { LspServerId, OmniLspLocationItem } from '@/core/contracts/generated';
import { resolveFileMetadata } from '@/core/fileRegistry';

export type LspUiStatus =
  | { state: 'off' }
  | { state: 'unavailable' }
  | { state: 'starting'; serverId: LspServerId }
  | { state: 'ready'; serverId: LspServerId; languageLabel: string };

export interface LspCompletionItemRaw {
  label?: string;
  detail?: string;
  kind?: number;
  insertText?: string;
  sortText?: string;
}

export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface LspRawDiagnostic {
  range?: LspRange;
  severity?: number;
  message?: string;
  source?: string;
}

export function detectLspServerForPath(relPath: string): LspServerId | null {
  return resolveFileMetadata(relPath)?.lspServerId ?? null;
}

export function detectLspLanguageId(relPath: string): string {
  return resolveFileMetadata(relPath)?.lspLanguageId ?? 'plaintext';
}

function stripWindowsVerbatimPrefix(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/');
  if (/^\/\/\?\/unc\//i.test(normalized)) {
    return `//${normalized.slice(8)}`;
  }
  if (/^\/\/\?\//.test(normalized)) {
    return normalized.slice(4);
  }
  return normalized;
}

function trimTrailingSlashPreserveRoot(fsPath: string): string {
  const normalized = fsPath.replace(/\\/g, '/');
  if (/^[A-Za-z]:\/+$/.test(normalized)) {
    return `${normalized.slice(0, 2)}/`;
  }
  if (/^[A-Za-z]:$/.test(normalized)) {
    return `${normalized}/`;
  }
  if (normalized === '/' || normalized === '//') {
    return normalized;
  }
  return normalized.replace(/\/+$/, '') || '/';
}

function normalizeProjectPathForUri(projectRoot: string, relPath: string): string {
  const cleanRoot = stripWindowsVerbatimPrefix(projectRoot.trim());
  const normalizedRoot = cleanRoot ? trimTrailingSlashPreserveRoot(cleanRoot) : '';
  const normalizedRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalizedRel) return normalizedRoot;
  if (!normalizedRoot) return normalizedRel;
  return normalizedRoot.endsWith('/')
    ? `${normalizedRoot}${normalizedRel}`
    : `${normalizedRoot}/${normalizedRel}`;
}

function decodeFileUriToPath(uri: string): string | null {
  if (!/^file:\/\//i.test(uri)) return null;
  let afterScheme = uri.slice('file://'.length);
  const cleanVerbatim = stripWindowsVerbatimPrefix(afterScheme);
  if (cleanVerbatim !== afterScheme) {
    afterScheme = cleanVerbatim;
  }
  let rawPath: string;
  if (/^localhost(?:[/?#]|$)/i.test(afterScheme)) {
    rawPath = afterScheme.slice('localhost'.length) || '/';
  } else if (afterScheme.startsWith('/') || /^[A-Za-z](?::|%3[Aa])/.test(afterScheme)) {
    rawPath = afterScheme;
  } else {
    rawPath = `//${afterScheme}`;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    decoded = rawPath;
  }
  decoded = stripWindowsVerbatimPrefix(decoded);
  if (/^\/[A-Za-z]:(?:\/|$)/.test(decoded)) {
    decoded = decoded.slice(1);
  }
  return decoded;
}

export function normalizeFileUriKey(uri: string): string {
  const fsPath = decodeFileUriToPath(uri);
  if (!fsPath) return uri;
  const normalized = trimTrailingSlashPreserveRoot(fsPath);
  const isWindows = /^[A-Za-z]:/.test(normalized) || normalized.startsWith('//');
  const folded = isWindows ? normalized.toLowerCase() : normalized;
  if (folded.startsWith('//')) {
    return `file:${folded}`;
  }
  return folded.startsWith('/') ? `file://${folded}` : `file:///${folded}`;
}

export function toFileUri(projectRoot: string, relPath: string): string {
  const joined = normalizeProjectPathForUri(projectRoot, relPath);
  if (joined.startsWith('//')) {
    const [host = '', ...rest] = joined.slice(2).split('/');
    const encodedRest = rest.map((seg) => encodeURIComponent(seg)).join('/');
    return `file://${host}${encodedRest ? `/${encodedRest}` : ''}`;
  }
  const encoded = joined
    .split('/')
    .map((seg, idx) => (idx === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
    .join('/');
  return encoded.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`;
}

export function fromFileUriToRelPath(projectRoot: string, uri: string): string | null {
  const fsPath = decodeFileUriToPath(uri);
  if (!fsPath) return null;
  const normalizedRoot = trimTrailingSlashPreserveRoot(
    stripWindowsVerbatimPrefix(projectRoot.trim()),
  );
  const normalizedPath = trimTrailingSlashPreserveRoot(fsPath);
  const isWindows =
    /^[A-Za-z]:/.test(normalizedRoot) ||
    /^[A-Za-z]:/.test(normalizedPath) ||
    normalizedRoot.startsWith('//') ||
    normalizedPath.startsWith('//');
  const cmpRoot = isWindows ? normalizedRoot.toLowerCase() : normalizedRoot;
  const cmpPath = isWindows ? normalizedPath.toLowerCase() : normalizedPath;
  if (cmpPath === cmpRoot) return '';
  if (cmpRoot.endsWith('/')) {
    if (!cmpPath.startsWith(cmpRoot)) return null;
    return normalizedPath.slice(normalizedRoot.length);
  }
  if (!cmpPath.startsWith(`${cmpRoot}/`)) return null;
  return normalizedPath.slice(normalizedRoot.length + 1);
}

function mapCompletionKind(kind?: number): string {
  switch (kind) {
    case 2:
    case 3:
    case 4:
      return 'function';
    case 5:
    case 10:
      return 'property';
    case 6:
      return 'variable';
    case 7:
    case 22:
      return 'class';
    case 8:
      return 'interface';
    case 9:
      return 'namespace';
    case 12:
    case 21:
      return 'constant';
    case 13:
      return 'enum';
    case 14:
      return 'keyword';
    case 15:
      return 'snippet';
    case 25:
      return 'type';
    default:
      return 'text';
  }
}

export function mapLspCompletionItem(item: LspCompletionItemRaw): Completion {
  return {
    label: item.label ?? '',
    ...(item.detail !== undefined ? { detail: item.detail } : {}),
    type: mapCompletionKind(item.kind),
    apply: item.insertText ?? item.label ?? '',
    boost: 10,
  };
}

export function formatLspHoverContent(hover: unknown): string | null {
  if (!hover || typeof hover !== 'object') return null;
  const contents = (hover as { contents?: unknown }).contents;
  if (!contents) return null;
  const extract = (entry: unknown): string => {
    if (typeof entry === 'string') return entry;
    if (entry && typeof entry === 'object') {
      const value = (entry as { value?: unknown }).value;
      if (typeof value === 'string') return value;
    }
    return '';
  };
  const text = Array.isArray(contents)
    ? contents.map(extract).filter(Boolean).join('\n\n')
    : extract(contents);
  const trimmed = text.trim();
  return trimmed ? trimmed : null;
}

export function positionToOffset(doc: Text, pos: LspPosition): number {
  const lineNumber = Math.max(1, Math.min(doc.lines, pos.line + 1));
  const line = doc.line(lineNumber);
  return Math.min(line.to, line.from + Math.max(0, pos.character));
}

export function offsetToPosition(doc: Text, offset: number): LspPosition {
  const clamped = Math.max(0, Math.min(doc.length, offset));
  const line = doc.lineAt(clamped);
  return {
    line: line.number - 1,
    character: clamped - line.from,
  };
}

export function mapLspDiagnosticsToCm(doc: Text, items: readonly LspRawDiagnostic[]): Diagnostic[] {
  const result: Diagnostic[] = [];
  for (const item of items) {
    if (!item.message) continue;
    const from = item.range ? positionToOffset(doc, item.range.start) : 0;
    const rawTo = item.range ? positionToOffset(doc, item.range.end) : from;
    const to = Math.max(
      from,
      Math.min(doc.length, rawTo > from ? rawTo : Math.min(doc.length, from + 1)),
    );
    const severity: Diagnostic['severity'] =
      item.severity === 1 ? 'error' : item.severity === 2 ? 'warning' : 'info';
    result.push({
      from,
      to,
      severity,
      ...(item.source !== undefined ? { source: item.source } : {}),
      message: item.message,
    });
  }
  return result;
}

export function extractLspLocations(
  projectRoot: string,
  raw: unknown,
  limit = 100,
): OmniLspLocationItem[] {
  const rawList = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const items: OmniLspLocationItem[] = [];
  const seen = new Set<string>();
  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue;
    const loc = entry as {
      uri?: string;
      targetUri?: string;
      range?: LspRange;
      targetSelectionRange?: LspRange;
      targetRange?: LspRange;
    };
    const uri = loc.targetUri ?? loc.uri;
    const range = loc.targetSelectionRange ?? loc.targetRange ?? loc.range;
    if (!uri || !range) continue;
    const relPath = fromFileUriToRelPath(projectRoot, uri);
    if (!relPath) continue;
    const line = Math.max(1, range.start.line + 1);
    const column = Math.max(1, range.start.character + 1);
    const endLine = range.end ? Math.max(1, range.end.line + 1) : null;
    const endColumn = range.end ? Math.max(1, range.end.character + 1) : null;
    const key = `${relPath}:${line}:${column}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ relPath, line, column, endLine, endColumn });
    if (items.length >= limit) break;
  }
  return items;
}

export function extractDefinitionTarget(
  projectRoot: string,
  raw: unknown,
): { relPath: string; line: number; col: number } | null {
  const first = extractLspLocations(projectRoot, raw, 1)[0];
  if (!first) return null;
  return {
    relPath: first.relPath,
    line: first.line,
    col: first.column,
  };
}
