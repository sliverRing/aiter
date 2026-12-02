import { isLocalOsc7Host, normalizePosixPath } from './oscShell';
import { stripWindowsVerbatimPrefix } from './paths';

export interface ParsedTerminalLink {
  kind: 'url' | 'file';
  raw: string;
  target: string;
  startCol: number;
  endCol: number;
  line?: number | undefined;
  col?: number | undefined;
}

export interface TerminalLinkContext {
  projectRoot?: string | null | undefined;
  liveCwd?: string | null | undefined;
  localHostname?: string | null | undefined;
}

export type ResolvedTerminalLinkTarget =
  | { kind: 'url'; target: string; host: string }
  | {
      kind: 'file';
      relPath: string;
      absPath: string;
      line?: number | undefined;
      col?: number | undefined;
    }
  | {
      kind: 'external-file';
      absPath: string;
      line?: number | undefined;
      col?: number | undefined;
    };

const URI_RE =
  /(?:https?:\/\/|file:\/\/|(?:vscode|vscode-insiders|cursor|windsurf):\/\/file\/|localhost:|127\.0\.0\.1:|0\.0\.0\.0:|\[::1\]:)[^\s<>"'`\]\u3000-\u303f\uff01-\uffef]+/gi;
const BRACKET_PATH_RE = /<([^<>\r\n]+)>/g;
const PYTHON_TRACEBACK_RE = /File\s+"([^"\r\n]+)",\s+line\s+(\d+)/g;
const QUOTED_WIN_PATH_RE =
  /"((?:\\\\\?\\)?[A-Za-z]:[\\/][^"\r\n]+?\.[A-Za-z][A-Za-z0-9]{0,9})"(?::(\d+)(?::(\d+))?)?/g;
const MSVC_WIN_ABS_RE =
  /(?:^|[\s'"`(\[])((?:\\\\\?\\)?[A-Za-z]:[\\/][^'"`<>{}|?*\r\n]+?\.[A-Za-z][A-Za-z0-9]{0,9})\((\d+)(?:,(\d+)(?:-\d+)?)?\)/g;
const MSVC_REL_RE =
  /(?:^|[\s'"`(\[])((?:\.{0,2}[\\/])?(?:[^\s/\\'"`()[\]<>{}:;,!?@\u3000-\u303f\uff01-\uffef]+[\\/])*[^\s/\\'"`()[\]<>{}:;,!?@\u3000-\u303f\uff01-\uffef]+\.[A-Za-z][A-Za-z0-9]{0,9})\((\d+)(?:,(\d+)(?:-\d+)?)?\)/g;
const PATH_PREFIX =
  '(?:(?:\\\\\\\\\\?\\\\(?:UNC\\\\)?)?(?:[A-Za-z]:[\\\\/]|\\\\\\\\[^\\\\/\\s]+\\\\[^\\\\/\\s]+[\\\\/]?)|\\.{0,2}[\\\\/]?)?';
const SEG_CHAR = '[^\\s/\\\\\'"`()\\[\\]<>{}:;,!?@\\u3000-\\u303f\\uff01-\\uffef]';
const ROUTE_OR_SEG = `(?:\\[${SEG_CHAR}+\\]|\\(${SEG_CHAR}+\\)|${SEG_CHAR})+`;
const LOC_SUFFIX = '(?::(\\d+)(?::(\\d+))?|#L(\\d+)(?:C(\\d+)|-L?\\d+)?)?';
const LEAD_DELIM = '(?:^|[\\s\'"`(\\[@\\u3000-\\u303f\\uff01-\\uffef])';
const TRAIL_DELIM = '(?=$|[\\s\'"`)\\],;!?\\u3000-\\u303f\\uff01-\\uffef]|\\.(?=\\s|$))';
const FILE_RE = new RegExp(
  `${LEAD_DELIM}(${PATH_PREFIX}(?:${ROUTE_OR_SEG}[\\\\/])*${ROUTE_OR_SEG}\\.[A-Za-z][A-Za-z0-9]{0,9})${LOC_SUFFIX}${TRAIL_DELIM}`,
  'g',
);
const WELL_KNOWN_NAMES =
  '(?:Makefile|Dockerfile|Containerfile|Justfile|Rakefile|Gemfile|Procfile|Brewfile|Vagrantfile|\\.env(?:\\.[A-Za-z0-9_-]+)?|\\.gitignore|\\.gitattributes|\\.npmrc|\\.nvmrc|\\.editorconfig)';
const WELL_KNOWN_FILE_RE = new RegExp(
  `${LEAD_DELIM}(${PATH_PREFIX}(?:${ROUTE_OR_SEG}[\\\\/])*${WELL_KNOWN_NAMES})${LOC_SUFFIX}${TRAIL_DELIM}`,
  'g',
);
const TRAILING_PUNCT_RE = /[.,;:!?]+$/;
const WIN_DRIVE_PREFIX_RE = /^\/?([A-Za-z]):(\/.*|$)/;
const UNC_PREFIX_RE = /^\/\/([^/]+)\/([^/]+)(\/.*|$)/;
const HOST_PORT_PREFIX_RE = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):/i;
const EXTERNAL_TLDS = new Set(['com', 'org', 'net', 'io', 'edu', 'gov', 'cn']);
const EDITOR_FILE_PREFIX_RE = /^(?:vscode|vscode-insiders|cursor|windsurf):\/\/file(\/.*)$/i;
const HIER_SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//;
const OPAQUE_SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]{1,}):(?!\d+(?::\d+)?$)/;
const BLOCKED_SCHEMES = new Set(['javascript', 'data', 'vbscript', 'about', 'mailto', 'tel']);

function overlapsRange(start: number, end: number, taken: Array<[number, number]>): boolean {
  return taken.some(([s, e]) => start < e && end > s);
}

function decodeUriComponentSafe(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw.replace(/%(?:[0-9a-fA-F]{2})+/g, (seq) => {
      try {
        return decodeURIComponent(seq);
      } catch {
        return seq;
      }
    });
  }
}

function trimTrailingUriDelim(raw: string): string {
  let cur = raw.replace(TRAILING_PUNCT_RE, '');
  while (cur.endsWith(')')) {
    let open = 0;
    let close = 0;
    for (const ch of cur) {
      if (ch === '(') open += 1;
      else if (ch === ')') close += 1;
    }
    if (close <= open) break;
    cur = cur.slice(0, -1).replace(TRAILING_PUNCT_RE, '');
  }
  return cur;
}

function stripLocationSuffix(raw: string): { path: string; line?: number; col?: number } {
  const msvcParen = raw.match(/^(.*\.[A-Za-z][A-Za-z0-9]{0,9})\((\d+)(?:,(\d+)(?:-\d+)?)?\)$/);
  if (msvcParen?.[1] && msvcParen[2]) {
    return {
      path: msvcParen[1],
      line: Number.parseInt(msvcParen[2], 10),
      ...(msvcParen[3] ? { col: Number.parseInt(msvcParen[3], 10) } : {}),
    };
  }
  const hashLineCol = raw.match(/^(.*)#L(\d+)C(\d+)$/);
  if (hashLineCol?.[1] && hashLineCol[2] && hashLineCol[3]) {
    return {
      path: hashLineCol[1],
      line: Number.parseInt(hashLineCol[2], 10),
      col: Number.parseInt(hashLineCol[3], 10),
    };
  }
  const hashLine = raw.match(/^(.*)#L(\d+)(?:-L?\d+)?$/);
  if (hashLine?.[1] && hashLine[2]) {
    return { path: hashLine[1], line: Number.parseInt(hashLine[2], 10) };
  }
  const colonLineCol = raw.match(/^(.*):(\d+):(\d+)$/);
  if (colonLineCol?.[1] && colonLineCol[2] && colonLineCol[3]) {
    return {
      path: colonLineCol[1],
      line: Number.parseInt(colonLineCol[2], 10),
      col: Number.parseInt(colonLineCol[3], 10),
    };
  }
  const colonLine = raw.match(/^(.*):(\d+)$/);
  if (colonLine?.[1] && colonLine[2]) {
    return { path: colonLine[1], line: Number.parseInt(colonLine[2], 10) };
  }
  return { path: raw };
}

function normalizePosixSegments(raw: string, isAbsolute: boolean): string {
  const parts = raw.replace(/\\/g, '/').split('/');
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') stack.pop();
      else if (!isAbsolute) stack.push('..');
      continue;
    }
    stack.push(part);
  }
  if (isAbsolute) return `/${stack.join('/')}`;
  return stack.join('/');
}

function normalizeRootAwarePath(raw: string): string {
  const slash = stripWindowsVerbatimPrefix(raw.trim()).replace(/\\/g, '/');
  const winDrive = slash.match(WIN_DRIVE_PREFIX_RE);
  if (winDrive?.[1]) {
    const drive = winDrive[1].toUpperCase();
    const tail = normalizePosixSegments(winDrive[2] || '/', true);
    return tail === '/' ? `${drive}:/` : `${drive}:${tail}`;
  }
  const unc = slash.match(UNC_PREFIX_RE);
  if (unc?.[1] && unc[2]) {
    const tail = normalizePosixSegments(unc[3] || '/', true);
    return tail === '/' ? `//${unc[1]}/${unc[2]}` : `//${unc[1]}/${unc[2]}${tail}`;
  }
  if (slash.startsWith('/')) {
    return normalizePosixSegments(slash, true);
  }
  return normalizePosixPath(slash);
}

function isAbsoluteAnyPath(slashPath: string): boolean {
  return slashPath.startsWith('/') || WIN_DRIVE_PREFIX_RE.test(slashPath);
}

function isWindowsStylePath(normPath: string): boolean {
  return /^[A-Za-z]:\//.test(normPath) || normPath.startsWith('//');
}

function isInsideRoot(absPath: string, normRoot: string): boolean {
  if (isWindowsStylePath(normRoot)) {
    if (!isWindowsStylePath(absPath)) return false;
    const absLower = absPath.toLowerCase();
    const rootLower = normRoot.toLowerCase();
    if (/^[A-Za-z]:\/$/.test(rootLower)) {
      return absLower.startsWith(rootLower) && absPath.length > rootLower.length;
    }
    return absLower.startsWith(`${rootLower}/`);
  }
  if (isWindowsStylePath(absPath)) return false;
  if (normRoot === '/') return absPath.startsWith('/');
  return absPath.startsWith(`${normRoot}/`);
}

function extractLocalPathFromUri(
  trimmed: string,
  localHostname?: string | null,
): { rawPath: string; hash: string } | null {
  const editorMatch = trimmed.match(EDITOR_FILE_PREFIX_RE);
  if (editorMatch?.[1]) {
    const hashIdx = editorMatch[1].indexOf('#');
    const pathPart = hashIdx >= 0 ? editorMatch[1].slice(0, hashIdx) : editorMatch[1];
    const hash = hashIdx >= 0 ? editorMatch[1].slice(hashIdx) : '';
    const cleaned = pathPart.startsWith('//') ? pathPart.slice(1) : pathPart;
    return { rawPath: decodeUriComponentSafe(cleaned), hash };
  }
  if (trimmed.toLowerCase().startsWith('file://')) {
    try {
      const parsed = new URL(trimmed);
      if (!isLocalOsc7Host(parsed.hostname, localHostname)) return null;
      return { rawPath: decodeUriComponentSafe(parsed.pathname), hash: parsed.hash };
    } catch {
      return null;
    }
  }
  return null;
}

export function parseTerminalLinkTarget(
  rawUriOrPath: string,
  ctx: TerminalLinkContext = {},
): ResolvedTerminalLinkTarget | null {
  let trimmed = stripWindowsVerbatimPrefix(rawUriOrPath.trim());
  if (trimmed.startsWith('<') && trimmed.endsWith('>') && trimmed.length > 2) {
    trimmed = stripWindowsVerbatimPrefix(trimmed.slice(1, -1).trim());
  }
  if (!trimmed) return null;

  if (HOST_PORT_PREFIX_RE.test(trimmed)) {
    const candidate = `http://${trimmed}`;
    try {
      const url = new URL(candidate);
      return { kind: 'url', target: candidate, host: url.host };
    } catch {
      return null;
    }
  }

  const hierMatch = trimmed.match(HIER_SCHEME_RE);
  if (hierMatch?.[1]) {
    const scheme = hierMatch[1].toLowerCase();
    if (scheme === 'http' || scheme === 'https') {
      try {
        const url = new URL(trimmed);
        return { kind: 'url', target: trimmed, host: url.host };
      } catch {
        return null;
      }
    }
    const localUri = extractLocalPathFromUri(trimmed, ctx.localHostname);
    if (!localUri) return null;
    trimmed = `${localUri.rawPath}${localUri.hash}`;
  } else {
    const opaqueMatch =
      trimmed.match(OPAQUE_SCHEME_RE) ?? trimmed.match(/^([a-zA-Z][a-zA-Z0-9+.-]{1,}):/);
    if (opaqueMatch?.[1]) {
      const scheme = opaqueMatch[1].toLowerCase();
      if (trimmed.match(OPAQUE_SCHEME_RE) || BLOCKED_SCHEMES.has(scheme)) {
        return null;
      }
    }
  }

  const { path: rawPath, line, col } = stripLocationSuffix(trimmed);
  const slashPath = rawPath.replace(/\\/g, '/').trim();
  if (!slashPath || slashPath.includes('\0')) return null;

  const normRoot = ctx.projectRoot ? normalizeRootAwarePath(ctx.projectRoot) : '';
  const normCwd = ctx.liveCwd ? normalizeRootAwarePath(ctx.liveCwd) : '';
  const baseDir =
    normRoot && normCwd && isInsideRoot(normCwd, normRoot) ? normCwd : normRoot || normCwd;

  let effectiveSlash = slashPath;
  if (isWindowsStylePath(normRoot || normCwd)) {
    const msysDrive = effectiveSlash.match(/^\/([A-Za-z])(\/.*|$)/);
    if (msysDrive?.[1]) {
      effectiveSlash = `${msysDrive[1].toUpperCase()}:${msysDrive[2] || '/'}`;
    }
  }

  let absPath: string;
  if (isAbsoluteAnyPath(effectiveSlash)) {
    absPath = normalizeRootAwarePath(effectiveSlash);
  } else if (baseDir) {
    absPath = normalizeRootAwarePath(`${baseDir}/${slashPath}`);
  } else {
    const cleanRel = normalizePosixSegments(slashPath, false);
    if (!cleanRel || cleanRel === '..' || cleanRel.startsWith('../')) return null;
    absPath = cleanRel;
  }

  if (ctx.projectRoot === null) {
    return absPath.startsWith('//') ? null : { kind: 'external-file', absPath, line, col };
  }
  if (!normRoot) {
    if (absPath.startsWith('//')) return null;
    return {
      kind: 'file',
      relPath: absPath.replace(/^\/+/, ''),
      absPath,
      line,
      col,
    };
  }
  if (isInsideRoot(absPath, normRoot)) {
    const prefixLen =
      normRoot === '/' || /^[A-Za-z]:\/$/.test(normRoot) ? normRoot.length : normRoot.length + 1;
    const relPath = absPath.slice(prefixLen);
    return relPath ? { kind: 'file', relPath, absPath, line, col } : null;
  }
  return absPath.startsWith('//') ? null : { kind: 'external-file', absPath, line, col };
}

function collectMatchedFileLinks(
  lineText: string,
  regex: RegExp,
  links: ParsedTerminalLink[],
  taken: Array<[number, number]>,
  filterExternalTld: boolean,
): void {
  for (const match of lineText.matchAll(regex)) {
    const fullIndex = match.index ?? -1;
    const pathPart = match[1];
    if (fullIndex < 0 || !pathPart) continue;
    const pathOffset = match[0].indexOf(pathPart);
    const startCol = fullIndex + pathOffset;
    if (
      startCol > 0 &&
      /[\w]/.test(lineText[startCol - 1] ?? '') &&
      lineText[startCol - 1] !== '@'
    ) {
      continue;
    }
    if (
      startCol >= 2 &&
      lineText[startCol - 1] === '@' &&
      /\w/.test(lineText[startCol - 2] ?? '')
    ) {
      continue;
    }

    const lineStr = match[2] ?? match[4];
    const colStr = match[3] ?? match[5];
    const lineNum = lineStr ? Number.parseInt(lineStr, 10) : undefined;
    const colNum = colStr ? Number.parseInt(colStr, 10) : undefined;
    const rawFromStart = lineText.slice(startCol);
    const suffixMatch = rawFromStart
      .slice(pathPart.length)
      .match(/^(?::\d+(?::\d+)?|#L\d+(?:C\d+|-L?\d+)?)/);
    const endCol = startCol + pathPart.length + (suffixMatch?.[0].length ?? 0);
    if (overlapsRange(startCol, endCol, taken)) continue;

    const cleanTarget = pathPart.replace(/^\.[\\/]/, '');
    if (filterExternalTld) {
      const ext = cleanTarget.split('.').pop()?.toLowerCase() ?? '';
      if (
        !cleanTarget.includes('/') &&
        !cleanTarget.includes('\\') &&
        EXTERNAL_TLDS.has(ext) &&
        lineNum === undefined
      ) {
        continue;
      }
    }

    links.push({
      kind: 'file',
      raw: lineText.slice(startCol, endCol),
      target: cleanTarget,
      startCol,
      endCol,
      line: lineNum,
      col: colNum,
    });
    taken.push([startCol, endCol]);
  }
}

export function findTerminalLinksInLine(lineText: string): ParsedTerminalLink[] {
  const links: ParsedTerminalLink[] = [];
  const taken: Array<[number, number]> = [];

  for (const match of lineText.matchAll(URI_RE)) {
    const startCol = match.index ?? -1;
    if (startCol < 0) continue;
    const raw = trimTrailingUriDelim(match[0]);
    if (!raw) continue;
    const endCol = startCol + raw.length;
    const resolved = parseTerminalLinkTarget(raw);
    if (!resolved) continue;
    links.push({
      kind: resolved.kind === 'url' ? 'url' : 'file',
      raw,
      target: resolved.kind === 'url' ? resolved.target : raw,
      startCol,
      endCol,
      ...(resolved.kind !== 'url' ? { line: resolved.line, col: resolved.col } : {}),
    });
    taken.push([startCol, endCol]);
  }

  for (const match of lineText.matchAll(BRACKET_PATH_RE)) {
    const fullIndex = match.index ?? -1;
    const inner = match[1]?.trim();
    if (fullIndex < 0 || !inner || !/[./\\]/.test(inner)) continue;
    const pathStart = fullIndex + 1 + (match[1]?.indexOf(inner) ?? 0);
    const pathEnd = pathStart + inner.length;
    if (overlapsRange(pathStart, pathEnd, taken)) continue;
    const parsed = stripLocationSuffix(inner);
    if (
      !/\.[A-Za-z][A-Za-z0-9]{0,9}$/.test(parsed.path) &&
      !inner.startsWith('/') &&
      !WIN_DRIVE_PREFIX_RE.test(inner.replace(/\\/g, '/'))
    ) {
      continue;
    }
    links.push({
      kind: 'file',
      raw: inner,
      target: parsed.path.replace(/^\.[\\/]/, ''),
      startCol: pathStart,
      endCol: pathEnd,
      line: parsed.line,
      col: parsed.col,
    });
    taken.push([pathStart, pathEnd]);
  }

  for (const match of lineText.matchAll(PYTHON_TRACEBACK_RE)) {
    const fullIndex = match.index ?? -1;
    const pathPart = match[1];
    const lineStr = match[2];
    if (fullIndex < 0 || !pathPart || !lineStr) continue;
    const startCol = fullIndex + match[0].indexOf(pathPart);
    const endCol = startCol + pathPart.length;
    if (overlapsRange(startCol, endCol, taken)) continue;
    links.push({
      kind: 'file',
      raw: pathPart,
      target: pathPart.replace(/^\.[\\/]/, ''),
      startCol,
      endCol,
      line: Number.parseInt(lineStr, 10),
    });
    taken.push([startCol, endCol]);
  }

  for (const match of lineText.matchAll(QUOTED_WIN_PATH_RE)) {
    const fullIndex = match.index ?? -1;
    const pathPart = match[1];
    if (fullIndex < 0 || !pathPart) continue;
    const startCol = fullIndex + 1;
    const endCol = startCol + pathPart.length;
    if (overlapsRange(startCol, endCol, taken)) continue;
    const lineNum = match[2] ? Number.parseInt(match[2], 10) : undefined;
    const colNum = match[3] ? Number.parseInt(match[3], 10) : undefined;
    links.push({
      kind: 'file',
      raw: pathPart,
      target: pathPart,
      startCol,
      endCol,
      line: lineNum,
      col: colNum,
    });
    taken.push([startCol, endCol]);
  }

  for (const msvcRe of [MSVC_WIN_ABS_RE, MSVC_REL_RE]) {
    for (const match of lineText.matchAll(msvcRe)) {
      const fullIndex = match.index ?? -1;
      const pathPart = match[1];
      const lineStr = match[2];
      if (fullIndex < 0 || !pathPart || !lineStr) continue;
      const pathOffset = match[0].indexOf(pathPart);
      const startCol = fullIndex + pathOffset;
      const closeParenIdx = match[0].indexOf(')', pathOffset + pathPart.length);
      const endCol =
        closeParenIdx >= 0 ? fullIndex + closeParenIdx + 1 : startCol + pathPart.length;
      if (overlapsRange(startCol, endCol, taken)) continue;
      const lineNum = Number.parseInt(lineStr, 10);
      const colNum = match[3] ? Number.parseInt(match[3], 10) : undefined;
      links.push({
        kind: 'file',
        raw: lineText.slice(startCol, endCol),
        target: pathPart.replace(/^\.[\\/]/, ''),
        startCol,
        endCol,
        line: lineNum,
        col: colNum,
      });
      taken.push([startCol, endCol]);
    }
  }

  collectMatchedFileLinks(lineText, FILE_RE, links, taken, true);
  collectMatchedFileLinks(lineText, WELL_KNOWN_FILE_RE, links, taken, false);

  return links.sort((a, b) => a.startCol - b.startCol);
}
