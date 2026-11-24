export interface ParsedTerminalLink {
  kind: 'url' | 'file';
  raw: string;
  target: string;
  startCol: number;
  endCol: number;
  line?: number | undefined;
  col?: number | undefined;
}

const URL_RE = /(?:https?:\/\/|localhost:|127\.0\.0\.1:|0\.0\.0\.0:|\[::1\]:)[^\s<>"'`)\]]+/g;
const FILE_RE =
  /(?:^|[\s'"`(\[@])(\.?\/?(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.[A-Za-z][A-Za-z0-9]{0,9})(?::(\d+)(?::(\d+))?)?(?=$|[\s'"`)\],;!?]|\.(?=\s|$))/g;
const TRAILING_PUNCT_RE = /[.,;:!?]+$/;
const HOST_PORT_PREFIX_RE = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):/;
const EXTERNAL_TLDS = new Set(['com', 'org', 'net', 'io', 'edu', 'gov', 'cn']);

function overlapsRange(start: number, end: number, taken: Array<[number, number]>): boolean {
  return taken.some(([s, e]) => start < e && end > s);
}

export function findTerminalLinksInLine(lineText: string): ParsedTerminalLink[] {
  const links: ParsedTerminalLink[] = [];
  const taken: Array<[number, number]> = [];

  for (const match of lineText.matchAll(URL_RE)) {
    const startCol = match.index ?? -1;
    if (startCol < 0) continue;
    const raw = match[0].replace(TRAILING_PUNCT_RE, '');
    if (!raw) continue;
    const endCol = startCol + raw.length;
    const target = HOST_PORT_PREFIX_RE.test(raw) ? `http://${raw}` : raw;
    links.push({ kind: 'url', raw, target, startCol, endCol });
    taken.push([startCol, endCol]);
  }

  for (const match of lineText.matchAll(FILE_RE)) {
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

    const lineNum = match[2] ? Number.parseInt(match[2], 10) : undefined;
    const colNum = match[3] ? Number.parseInt(match[3], 10) : undefined;
    const suffixLen = (match[2] ? match[2].length + 1 : 0) + (match[3] ? match[3].length + 1 : 0);
    const endCol = startCol + pathPart.length + suffixLen;

    if (overlapsRange(startCol, endCol, taken)) continue;

    const cleanTarget = pathPart.replace(/^\.\//, '');
    const ext = cleanTarget.split('.').pop()?.toLowerCase() ?? '';
    if (!cleanTarget.includes('/') && EXTERNAL_TLDS.has(ext) && lineNum === undefined) {
      continue;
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

  return links.sort((a, b) => a.startCol - b.startCol);
}
