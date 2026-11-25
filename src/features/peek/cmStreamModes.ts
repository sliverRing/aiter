import { StreamLanguage, type StreamParser, type StringStream } from '@codemirror/language';

function buildWordParser(options: {
  keywords: ReadonlySet<string>;
  lineComments: readonly string[];
  hasBlockComment?: boolean | undefined;
  dollarVars?: boolean | undefined;
}): StreamParser<{ inComment: boolean }> {
  return {
    startState: () => ({ inComment: false }),
    token(stream: StringStream, state) {
      if (options.hasBlockComment && state.inComment) {
        if (stream.skipTo('*/')) {
          stream.match('*/');
          state.inComment = false;
        } else {
          stream.skipToEnd();
        }
        return 'comment';
      }
      if (stream.eatSpace()) return null;

      for (const prefix of options.lineComments) {
        if (stream.match(prefix)) {
          stream.skipToEnd();
          return 'comment';
        }
      }
      if (options.hasBlockComment && stream.match('/*')) {
        state.inComment = true;
        return 'comment';
      }

      const ch = stream.peek();
      if (ch === '"' || ch === "'" || ch === '`') {
        const quote = stream.next();
        let escaped = false;
        while (!stream.eol()) {
          const cur = stream.next();
          if (escaped) {
            escaped = false;
          } else if (cur === '\\') {
            escaped = true;
          } else if (cur === quote) {
            break;
          }
        }
        return 'string';
      }

      if (options.dollarVars && ch === '$') {
        stream.next();
        stream.eatWhile(/[A-Za-z0-9_{}]/);
        return 'variableName';
      }

      if (stream.match(/^(?:0x[0-9a-fA-F_]+|\d+(?:\.\d+)?)/)) {
        return 'number';
      }

      if (stream.match(/^[A-Za-z_][A-Za-z0-9_-]*/)) {
        const word = stream.current();
        const lower = word.toLowerCase();
        if (options.keywords.has(word) || options.keywords.has(lower)) {
          return 'keyword';
        }
        return null;
      }

      stream.next();
      return null;
    },
  };
}

export const sqlLanguage = StreamLanguage.define(
  buildWordParser({
    keywords: new Set([
      'select',
      'from',
      'where',
      'insert',
      'into',
      'values',
      'update',
      'set',
      'delete',
      'create',
      'alter',
      'drop',
      'table',
      'index',
      'view',
      'join',
      'left',
      'right',
      'inner',
      'outer',
      'on',
      'group',
      'by',
      'order',
      'having',
      'limit',
      'offset',
      'as',
      'and',
      'or',
      'not',
      'null',
      'is',
      'in',
      'exists',
      'distinct',
      'union',
      'with',
      'primary',
      'key',
      'references',
      'begin',
      'commit',
      'rollback',
      'true',
      'false',
    ]),
    lineComments: ['--'],
    hasBlockComment: true,
  }),
);

export const shellLanguage = StreamLanguage.define(
  buildWordParser({
    keywords: new Set([
      'if',
      'then',
      'else',
      'elif',
      'fi',
      'for',
      'in',
      'do',
      'done',
      'while',
      'until',
      'case',
      'esac',
      'function',
      'export',
      'local',
      'readonly',
      'return',
      'exit',
      'set',
      'unset',
      'source',
      'echo',
      'printf',
      'true',
      'false',
    ]),
    lineComments: ['#'],
    dollarVars: true,
  }),
);

export const tomlIniLanguage = StreamLanguage.define({
  startState: () => ({}),
  token(stream: StringStream) {
    if (stream.eatSpace()) return null;
    if (stream.match('#') || stream.match(';')) {
      stream.skipToEnd();
      return 'comment';
    }
    if (stream.sol() && stream.match(/^\[+[^\]]+\]+/)) {
      return 'typeName';
    }
    if (stream.peek() === '"' || stream.peek() === "'") {
      const q = stream.next();
      let esc = false;
      while (!stream.eol()) {
        const c = stream.next();
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === q) break;
      }
      return 'string';
    }
    if (stream.match(/^(?:true|false)\b/)) return 'keyword';
    if (stream.match(/^\d+(?:\.\d+)?/)) return 'number';
    if (stream.match(/^[A-Za-z0-9_.-]+(?=\s*=)/)) return 'propertyName';
    stream.next();
    return null;
  },
});

export const cLikeLanguage = StreamLanguage.define(
  buildWordParser({
    keywords: new Set([
      'package',
      'import',
      'func',
      'type',
      'struct',
      'interface',
      'class',
      'enum',
      'impl',
      'public',
      'private',
      'protected',
      'static',
      'final',
      'const',
      'var',
      'val',
      'let',
      'fun',
      'def',
      'void',
      'int',
      'bool',
      'string',
      'return',
      'if',
      'else',
      'for',
      'while',
      'switch',
      'case',
      'break',
      'continue',
      'defer',
      'go',
      'chan',
      'select',
      'range',
      'query',
      'mutation',
      'subscription',
      'fragment',
      'schema',
      'scalar',
      'input',
      'true',
      'false',
      'nil',
      'null',
    ]),
    lineComments: ['//', '#'],
    hasBlockComment: true,
  }),
);

export const dockerMakeLanguage = StreamLanguage.define(
  buildWordParser({
    keywords: new Set([
      'FROM',
      'RUN',
      'CMD',
      'LABEL',
      'EXPOSE',
      'ENV',
      'ADD',
      'COPY',
      'ENTRYPOINT',
      'VOLUME',
      'USER',
      'WORKDIR',
      'ARG',
      'ONBUILD',
      'HEALTHCHECK',
      'SHELL',
      'AS',
      '.PHONY',
      'ifeq',
      'ifneq',
      'else',
      'endif',
      'include',
      'export',
    ]),
    lineComments: ['#'],
    dollarVars: true,
  }),
);
