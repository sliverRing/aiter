import { StreamLanguage, type StringStream } from '@codemirror/language';

interface SqlStreamState {
  inComment: boolean;
  dollarTag: string | null;
  parenDepth: number;
  inCreateTable: boolean;
  expectObjectName: boolean;
  lineFirstWord: boolean;
  lastKeyword: string | null;
}

const SQL_CONSTANTS = new Set([
  'true',
  'false',
  'null',
  'unknown',
  'current_timestamp',
  'current_date',
  'current_time',
  'localtimestamp',
  'localtime',
  'current_user',
  'session_user',
  'current_schema',
  'current_database',
]);

const SQL_CONTROL_KEYWORDS = new Set([
  'where',
  'join',
  'left',
  'right',
  'inner',
  'outer',
  'full',
  'cross',
  'natural',
  'having',
  'case',
  'when',
  'then',
  'else',
  'end',
]);

const SQL_OBJECT_TARGET_KEYWORDS = new Set([
  'table',
  'from',
  'into',
  'update',
  'view',
  'index',
  'references',
  'on',
  'truncate',
]);

const TABLE_CONSTRAINT_STARTERS = new Set([
  'constraint',
  'primary',
  'foreign',
  'unique',
  'check',
  'exclude',
]);

const SQL_KEYWORDS = new Set([
  'select',
  'from',
  'insert',
  'into',
  'values',
  'update',
  'set',
  'delete',
  'merge',
  'upsert',
  'replace',
  'create',
  'alter',
  'drop',
  'truncate',
  'rename',
  'comment',
  'table',
  'tablespace',
  'view',
  'materialized',
  'index',
  'unique',
  'sequence',
  'schema',
  'database',
  'extension',
  'domain',
  'trigger',
  'function',
  'procedure',
  'routine',
  'policy',
  'role',
  'column',
  'constraint',
  'primary',
  'foreign',
  'key',
  'references',
  'check',
  'default',
  'collate',
  'generated',
  'always',
  'identity',
  'stored',
  'virtual',
  'auto_increment',
  'unsigned',
  'zerofill',
  'nulls',
  'first',
  'last',
  'asc',
  'desc',
  'on',
  'using',
  'as',
  'to',
  'by',
  'with',
  'without',
  'recursive',
  'only',
  'if',
  'exists',
  'cascade',
  'restrict',
  'action',
  'no',
  'deferrable',
  'initially',
  'deferred',
  'immediate',
  'and',
  'or',
  'not',
  'is',
  'in',
  'between',
  'like',
  'ilike',
  'similar',
  'any',
  'some',
  'all',
  'distinct',
  'union',
  'intersect',
  'except',
  'group',
  'order',
  'limit',
  'offset',
  'fetch',
  'next',
  'rows',
  'over',
  'partition',
  'window',
  'filter',
  'within',
  'begin',
  'start',
  'transaction',
  'commit',
  'rollback',
  'savepoint',
  'release',
  'grant',
  'revoke',
  'owner',
  'explain',
  'analyze',
  'returning',
  'conflict',
  'do',
  'nothing',
  'for',
  'share',
  'nowait',
  'vacuum',
  'reindex',
  'copy',
  'show',
  'describe',
  'pragma',
  'add',
]);

const SQL_TYPES = new Set([
  'int',
  'int2',
  'int4',
  'int8',
  'integer',
  'bigint',
  'smallint',
  'tinyint',
  'mediumint',
  'serial',
  'smallserial',
  'bigserial',
  'float',
  'float4',
  'float8',
  'real',
  'double',
  'precision',
  'numeric',
  'decimal',
  'dec',
  'money',
  'char',
  'character',
  'varchar',
  'varying',
  'nchar',
  'nvarchar',
  'text',
  'tinytext',
  'mediumtext',
  'longtext',
  'clob',
  'blob',
  'tinyblob',
  'mediumblob',
  'longblob',
  'bytea',
  'binary',
  'varbinary',
  'bit',
  'varbit',
  'boolean',
  'bool',
  'date',
  'time',
  'timetz',
  'timestamp',
  'timestamptz',
  'datetime',
  'datetime2',
  'smalldatetime',
  'datetimeoffset',
  'year',
  'interval',
  'zone',
  'json',
  'jsonb',
  'uuid',
  'xml',
  'cidr',
  'inet',
  'macaddr',
  'macaddr8',
  'point',
  'line',
  'lseg',
  'box',
  'path',
  'polygon',
  'circle',
  'tsvector',
  'tsquery',
  'regclass',
  'regtype',
  'regproc',
  'oid',
  'enum',
  'array',
  'hstore',
  'vector',
]);

function consumeQuoted(stream: StringStream, quote: string): void {
  let escaped = false;
  while (!stream.eol()) {
    const ch = stream.next();
    if (escaped) {
      escaped = false;
    } else if (ch === '\\') {
      escaped = true;
    } else if (ch === quote) {
      if (quote === "'" && stream.peek() === "'") {
        stream.next();
        continue;
      }
      break;
    }
  }
}

export const sqlLanguage = StreamLanguage.define<SqlStreamState>({
  name: 'sql',
  startState: () => ({
    inComment: false,
    dollarTag: null,
    parenDepth: 0,
    inCreateTable: false,
    expectObjectName: false,
    lineFirstWord: true,
    lastKeyword: null,
  }),
  blankLine(state) {
    state.lineFirstWord = true;
  },
  token(stream: StringStream, state: SqlStreamState) {
    if (stream.sol()) state.lineFirstWord = true;

    if (state.dollarTag !== null) {
      if (stream.skipTo(state.dollarTag)) {
        stream.match(state.dollarTag);
        state.dollarTag = null;
      } else {
        stream.skipToEnd();
      }
      state.lineFirstWord = false;
      state.expectObjectName = false;
      return 'string';
    }

    if (state.inComment) {
      if (stream.skipTo('*/')) {
        stream.match('*/');
        state.inComment = false;
      } else {
        stream.skipToEnd();
      }
      return 'comment';
    }

    if (stream.eatSpace()) return null;

    if (stream.match('--')) {
      stream.skipToEnd();
      return 'comment';
    }

    if (stream.match('/*')) {
      if (stream.skipTo('*/')) {
        stream.match('*/');
      } else {
        stream.skipToEnd();
        state.inComment = true;
      }
      return 'comment';
    }

    const ch = stream.peek();
    if (ch === "'") {
      stream.next();
      consumeQuoted(stream, "'");
      state.lineFirstWord = false;
      state.expectObjectName = false;
      return 'string';
    }

    if (ch === '"' || ch === '`') {
      const q = stream.next() ?? '"';
      consumeQuoted(stream, q);
      state.lineFirstWord = false;
      if (state.expectObjectName) {
        if (stream.peek() !== '.') state.expectObjectName = false;
        return 'variableName.function';
      }
      return 'propertyName';
    }

    if (ch === '$') {
      if (stream.match(/^\$[0-9]+/)) {
        state.lineFirstWord = false;
        return 'special.brace';
      }
      if (stream.match(/^\$(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/)) {
        const tag = stream.current();
        if (stream.skipTo(tag)) {
          stream.match(tag);
        } else {
          stream.skipToEnd();
          state.dollarTag = tag;
        }
        state.lineFirstWord = false;
        state.expectObjectName = false;
        return 'string';
      }
    }

    if (stream.match(/^(?:0x[0-9a-fA-F_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?)/)) {
      state.lineFirstWord = false;
      return 'number';
    }

    if (stream.match(/^(?:::|->>|->|#>>|#>|@>|<@|\|\||!=|<>|<=|>=|!~\*|!~|~\*|[=+\-*/%&|^~<>])/)) {
      state.lineFirstWord = false;
      return 'operator';
    }

    if (ch === '(' || ch === '[') {
      stream.next();
      state.parenDepth += 1;
      state.expectObjectName = false;
      state.lineFirstWord = false;
      return 'paren';
    }

    if (ch === ')' || ch === ']') {
      stream.next();
      state.parenDepth = Math.max(0, state.parenDepth - 1);
      if (state.parenDepth === 0) state.inCreateTable = false;
      state.expectObjectName = false;
      state.lineFirstWord = false;
      return 'paren';
    }

    if (ch === ';') {
      stream.next();
      state.parenDepth = 0;
      state.inCreateTable = false;
      state.expectObjectName = false;
      state.lineFirstWord = false;
      state.lastKeyword = null;
      return 'punctuation';
    }

    if (ch === ',') {
      stream.next();
      state.expectObjectName = false;
      if (state.inCreateTable && state.parenDepth === 1) state.lineFirstWord = true;
      return 'punctuation';
    }

    if (ch === '.') {
      stream.next();
      return 'punctuation';
    }

    if (stream.match(/^[A-Za-z_\u0080-\uffff][A-Za-z0-9_$\u0080-\uffff]*/)) {
      const lower = stream.current().toLowerCase();
      const wasFirstWord = state.lineFirstWord;
      state.lineFirstWord = false;

      if (
        wasFirstWord &&
        state.inCreateTable &&
        state.parenDepth === 1 &&
        !TABLE_CONSTRAINT_STARTERS.has(lower)
      ) {
        return 'propertyName';
      }

      if (SQL_CONSTANTS.has(lower)) {
        state.expectObjectName = false;
        return 'atom';
      }

      if (SQL_CONTROL_KEYWORDS.has(lower)) {
        state.expectObjectName = lower === 'join';
        return 'controlKeyword';
      }

      if (SQL_KEYWORDS.has(lower)) {
        if (lower === 'table') {
          if (state.lastKeyword === 'create') {
            state.inCreateTable = true;
          }
          state.expectObjectName = true;
        } else if (SQL_OBJECT_TARGET_KEYWORDS.has(lower)) {
          state.expectObjectName = true;
        } else if (
          !(
            state.expectObjectName &&
            (lower === 'if' || lower === 'not' || lower === 'exists' || lower === 'only')
          )
        ) {
          state.expectObjectName = false;
        }
        if (lower !== 'temporary' && lower !== 'temp' && lower !== 'unlogged') {
          state.lastKeyword = lower;
        }
        return 'keyword';
      }

      if (SQL_TYPES.has(lower)) {
        state.expectObjectName = false;
        return 'typeName';
      }

      if (state.expectObjectName) {
        if (stream.peek() !== '.') state.expectObjectName = false;
        return 'variableName.function';
      }

      if (stream.peek() === '(') return 'variableName.function';
      if (stream.peek() === '.') return 'namespace';
      return 'variableName';
    }

    stream.next();
    return null;
  },
});
