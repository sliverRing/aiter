import { StreamLanguage, type StreamParser, type StringStream } from '@codemirror/language';

interface WordParserOptions {
  keywords: ReadonlySet<string>;
  controlKeywords?: ReadonlySet<string> | undefined;
  types?: ReadonlySet<string> | undefined;
  constants?: ReadonlySet<string> | undefined;
  lineComments: readonly string[];
  hasBlockComment?: boolean | undefined;
  dollarVars?: boolean | undefined;
  envAssignments?: boolean | undefined;
  pascalCaseTypes?: boolean | undefined;
  annotations?: boolean | undefined;
}

const COMMON_CONSTANTS = new Set(['true', 'false', 'null', 'nil', 'none', 'iota']);

function buildWordParser(options: WordParserOptions): StreamParser<{ inComment: boolean }> {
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

      if (options.annotations && stream.match(/^@[A-Za-z_][A-Za-z0-9_.]*/)) {
        return 'meta';
      }

      if (
        options.envAssignments &&
        stream.sol() &&
        stream.match(/^[A-Za-z_][A-Za-z0-9_]*(?=\s*=)/)
      ) {
        return 'propertyName';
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
        if (!stream.match(/^\{[^}]*\}/)) {
          stream.eatWhile(/[A-Za-z0-9_?@#*$!-]/);
        }
        return 'special.brace';
      }

      if (stream.match(/^(?:0x[0-9a-fA-F_]+|0b[01_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?)/)) {
        return 'number';
      }

      if (stream.match(/^(?:->|=>|::|!=|==|<=|>=|&&|\|\||<<|>>|[+\-*/%&|^~<>!=?])/)) {
        return 'operator';
      }

      if (stream.match(/^[A-Za-z_][A-Za-z0-9_-]*/)) {
        const word = stream.current();
        const lower = word.toLowerCase();
        if (
          options.constants?.has(word) ||
          options.constants?.has(lower) ||
          COMMON_CONSTANTS.has(lower)
        ) {
          return 'atom';
        }
        if (options.controlKeywords?.has(word) || options.controlKeywords?.has(lower)) {
          return 'controlKeyword';
        }
        if (options.keywords.has(word) || options.keywords.has(lower)) {
          return 'keyword';
        }
        if (options.types?.has(word) || options.types?.has(lower)) {
          return 'typeName';
        }
        if (/^[A-Z][A-Z0-9_]{2,}$/.test(word)) {
          return 'atom';
        }
        if (options.pascalCaseTypes && /^[A-Z][A-Za-z0-9_]*$/.test(word)) {
          return 'typeName';
        }
        if (stream.match(/^\s*\(/, false)) {
          return 'variableName.function';
        }
        return 'variableName';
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
      'on',
      'group',
      'by',
      'order',
      'limit',
      'offset',
      'as',
      'and',
      'or',
      'not',
      'is',
      'in',
      'exists',
      'distinct',
      'union',
      'with',
      'primary',
      'key',
      'foreign',
      'references',
      'begin',
      'commit',
      'rollback',
      'explain',
      'analyze',
      'returning',
      'asc',
      'desc',
    ]),
    controlKeywords: new Set([
      'where',
      'join',
      'left',
      'right',
      'inner',
      'outer',
      'having',
      'case',
      'when',
      'then',
      'else',
      'end',
    ]),
    types: new Set([
      'int',
      'integer',
      'bigint',
      'smallint',
      'serial',
      'bigserial',
      'text',
      'varchar',
      'char',
      'boolean',
      'bool',
      'numeric',
      'decimal',
      'real',
      'float',
      'double',
      'date',
      'time',
      'timestamp',
      'timestamptz',
      'json',
      'jsonb',
      'uuid',
      'bytea',
      'blob',
    ]),
    lineComments: ['--'],
    hasBlockComment: true,
  }),
);

export const shellLanguage = StreamLanguage.define(
  buildWordParser({
    keywords: new Set([
      'function',
      'export',
      'local',
      'readonly',
      'set',
      'unset',
      'source',
      'echo',
      'printf',
      'alias',
      'declare',
      'typeset',
    ]),
    controlKeywords: new Set([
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
      'return',
      'exit',
      'break',
      'continue',
    ]),
    lineComments: ['#'],
    dollarVars: true,
    envAssignments: true,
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
      'go',
      'chan',
      'query',
      'mutation',
      'subscription',
      'fragment',
      'schema',
      'scalar',
      'input',
    ]),
    controlKeywords: new Set([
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
      'select',
      'range',
      'try',
      'catch',
      'throw',
    ]),
    types: new Set([
      'void',
      'int',
      'int8',
      'int16',
      'int32',
      'int64',
      'uint',
      'uint8',
      'uint16',
      'uint32',
      'uint64',
      'uintptr',
      'float',
      'float32',
      'float64',
      'double',
      'bool',
      'boolean',
      'string',
      'byte',
      'rune',
      'char',
      'size_t',
      'error',
      'any',
    ]),
    lineComments: ['//', '#'],
    hasBlockComment: true,
    pascalCaseTypes: true,
    annotations: true,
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
