export type CodeLanguage = 'shell' | 'json' | 'sql';

export type SyntaxTokenKind =
  | 'plain'
  | 'keyword'
  | 'function'
  | 'string'
  | 'number'
  | 'type'
  | 'comment'
  | 'flag'
  | 'operator';

export interface CodeToken {
  text: string;
  kind: SyntaxTokenKind;
}

const SHELL_KEYWORDS = new Set([
  'export',
  'set',
  'if',
  'then',
  'elif',
  'else',
  'fi',
  'for',
  'in',
  'do',
  'done',
  'while',
  'case',
  'esac',
  'sudo',
  'eval',
  'exec',
  'source',
  'cd',
  'echo',
  'printf',
  'test',
  'return',
]);

const SQL_KEYWORDS = new Set([
  'SELECT',
  'FROM',
  'WHERE',
  'INSERT',
  'INTO',
  'VALUES',
  'UPDATE',
  'SET',
  'DELETE',
  'CREATE',
  'ALTER',
  'DROP',
  'TABLE',
  'ADD',
  'COLUMN',
  'PRIMARY',
  'KEY',
  'NOT',
  'NULL',
  'AND',
  'OR',
  'JOIN',
  'ON',
  'ORDER',
  'BY',
  'LIMIT',
  'OFFSET',
  'AS',
]);

function readQuotedSegment(line: string, start: number, quote: '"' | "'"): number {
  let i = start + 1;
  while (i < line.length) {
    const ch = line[i];
    if (ch === '\\' && quote === '"' && i + 1 < line.length) {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i += 1;
  }
  return line.length;
}

function pushToken(out: CodeToken[], text: string, kind: SyntaxTokenKind): void {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.kind === kind) {
    last.text += text;
  } else {
    out.push({ text, kind });
  }
}

function tokenizeShellLine(line: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  let i = 0;
  let expectCommand = true;

  while (i < line.length) {
    const ch = line[i];
    if (!ch) break;

    if (/\s/.test(ch)) {
      let end = i + 1;
      while (end < line.length && /\s/.test(line[end] ?? '')) end += 1;
      pushToken(tokens, line.slice(i, end), 'plain');
      i = end;
      continue;
    }

    if (ch === '#') {
      pushToken(tokens, line.slice(i), 'comment');
      break;
    }

    if (ch === '"' || ch === "'") {
      const end = readQuotedSegment(line, i, ch);
      pushToken(tokens, line.slice(i, end), 'string');
      expectCommand = false;
      i = end;
      continue;
    }

    const two = line.slice(i, i + 2);
    if (two === '&&' || two === '||' || two === '>>') {
      pushToken(tokens, two, 'operator');
      expectCommand = two !== '>>';
      i += 2;
      continue;
    }

    if (ch === '|' || ch === ';' || ch === '>' || ch === '<') {
      pushToken(tokens, ch, 'operator');
      expectCommand = ch === '|' || ch === ';';
      i += 1;
      continue;
    }

    let end = i + 1;
    while (end < line.length) {
      const next = line[end] ?? '';
      if (/\s/.test(next) || next === '"' || next === "'" || '|;><&'.includes(next)) break;
      end += 1;
    }

    const word = line.slice(i, end);
    const eqIdx = word.indexOf('=');
    if (
      eqIdx > 0 &&
      /^[A-Za-z_][A-Za-z0-9_]*$/.test(word.slice(0, eqIdx)) &&
      !word.startsWith('-')
    ) {
      pushToken(tokens, word.slice(0, eqIdx), 'type');
      pushToken(tokens, '=', 'operator');
      const rhs = word.slice(eqIdx + 1);
      if (rhs.startsWith('$') || rhs.startsWith('~') || rhs.startsWith('/')) {
        pushToken(tokens, rhs, 'type');
      } else if (/^\d+$/.test(rhs)) {
        pushToken(tokens, rhs, 'number');
      } else {
        pushToken(tokens, rhs, 'plain');
      }
      expectCommand = false;
      i = end;
      continue;
    }

    if (word.startsWith('-')) {
      pushToken(tokens, word, 'flag');
      expectCommand = false;
    } else if (SHELL_KEYWORDS.has(word)) {
      pushToken(tokens, word, 'keyword');
      expectCommand = word === 'sudo' || word === 'eval' || word === 'exec';
    } else if (expectCommand) {
      pushToken(tokens, word, 'function');
      expectCommand = false;
    } else if (
      word.startsWith('$') ||
      word.startsWith('~/') ||
      word.startsWith('/') ||
      word.startsWith('http://') ||
      word.startsWith('https://')
    ) {
      pushToken(tokens, word, 'type');
    } else if (/^\d+(?:\.\d+)?$/.test(word)) {
      pushToken(tokens, word, 'number');
    } else {
      pushToken(tokens, word, 'plain');
    }
    i = end;
  }

  return tokens;
}

function tokenizeSqlLine(line: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (!ch) break;
    if (ch === '-' && line[i + 1] === '-') {
      pushToken(tokens, line.slice(i), 'comment');
      break;
    }
    if (ch === "'" || ch === '"') {
      const end = readQuotedSegment(line, i, ch);
      pushToken(tokens, line.slice(i, end), 'string');
      i = end;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let end = i + 1;
      while (end < line.length && /[A-Za-z0-9_]/.test(line[end] ?? '')) end += 1;
      const word = line.slice(i, end);
      pushToken(tokens, word, SQL_KEYWORDS.has(word.toUpperCase()) ? 'keyword' : 'plain');
      i = end;
      continue;
    }
    if (/\d/.test(ch)) {
      let end = i + 1;
      while (end < line.length && /[\d.]/.test(line[end] ?? '')) end += 1;
      pushToken(tokens, line.slice(i, end), 'number');
      i = end;
      continue;
    }
    pushToken(tokens, ch, /[(),;=]/.test(ch) ? 'operator' : 'plain');
    i += 1;
  }
  return tokens;
}

function tokenizeJsonLine(line: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (!ch) break;
    if (ch === '"') {
      const end = readQuotedSegment(line, i, '"');
      const rest = line.slice(end).trimStart();
      pushToken(tokens, line.slice(i, end), rest.startsWith(':') ? 'type' : 'string');
      i = end;
      continue;
    }
    if (/[a-z]/.test(ch)) {
      let end = i + 1;
      while (end < line.length && /[a-z]/.test(line[end] ?? '')) end += 1;
      const word = line.slice(i, end);
      pushToken(
        tokens,
        word,
        word === 'true' || word === 'false' || word === 'null' ? 'keyword' : 'plain',
      );
      i = end;
      continue;
    }
    if (/[-\d]/.test(ch)) {
      let end = i + 1;
      while (end < line.length && /[\d.eE+-]/.test(line[end] ?? '')) end += 1;
      pushToken(tokens, line.slice(i, end), 'number');
      i = end;
      continue;
    }
    pushToken(tokens, ch, '{}[],:'.includes(ch) ? 'operator' : 'plain');
    i += 1;
  }
  return tokens;
}

export function tokenizeCodeLines(code: string, language: CodeLanguage = 'shell'): CodeToken[][] {
  return code.split('\n').map((line) => {
    if (language === 'sql') return tokenizeSqlLine(line);
    if (language === 'json') return tokenizeJsonLine(line);
    return tokenizeShellLine(line);
  });
}
