import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';

const KEYWORD_GROUPS: ReadonlyArray<{ exts: readonly string[]; keywords: readonly string[] }> = [
  {
    exts: ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'],
    keywords: [
      'async',
      'await',
      'break',
      'case',
      'catch',
      'class',
      'const',
      'continue',
      'default',
      'else',
      'enum',
      'export',
      'extends',
      'false',
      'finally',
      'for',
      'from',
      'function',
      'if',
      'implements',
      'import',
      'interface',
      'let',
      'new',
      'null',
      'private',
      'protected',
      'public',
      'readonly',
      'return',
      'static',
      'switch',
      'throw',
      'true',
      'try',
      'type',
      'typeof',
      'undefined',
      'void',
      'while',
    ],
  },
  {
    exts: ['rs'],
    keywords: [
      'async',
      'await',
      'break',
      'const',
      'continue',
      'crate',
      'else',
      'enum',
      'extern',
      'false',
      'fn',
      'for',
      'if',
      'impl',
      'in',
      'let',
      'loop',
      'match',
      'mod',
      'move',
      'mut',
      'pub',
      'ref',
      'return',
      'self',
      'Self',
      'static',
      'struct',
      'super',
      'trait',
      'true',
      'type',
      'unsafe',
      'use',
      'where',
      'while',
    ],
  },
  {
    exts: ['py', 'pyi'],
    keywords: [
      'and',
      'as',
      'assert',
      'async',
      'await',
      'break',
      'class',
      'continue',
      'def',
      'del',
      'elif',
      'else',
      'except',
      'False',
      'finally',
      'for',
      'from',
      'global',
      'if',
      'import',
      'in',
      'is',
      'lambda',
      'None',
      'nonlocal',
      'not',
      'or',
      'pass',
      'raise',
      'return',
      'True',
      'try',
      'while',
      'with',
      'yield',
    ],
  },
  {
    exts: ['go'],
    keywords: [
      'break',
      'case',
      'chan',
      'const',
      'continue',
      'default',
      'defer',
      'else',
      'fallthrough',
      'for',
      'func',
      'go',
      'goto',
      'if',
      'import',
      'interface',
      'map',
      'package',
      'range',
      'return',
      'select',
      'struct',
      'switch',
      'type',
      'var',
    ],
  },
  {
    exts: ['sql'],
    keywords: [
      'SELECT',
      'FROM',
      'WHERE',
      'JOIN',
      'LEFT',
      'INNER',
      'GROUP',
      'BY',
      'ORDER',
      'LIMIT',
      'INSERT',
      'INTO',
      'VALUES',
      'UPDATE',
      'SET',
      'DELETE',
      'CREATE',
      'TABLE',
      'ALTER',
      'INDEX',
      'PRIMARY',
      'KEY',
      'NULL',
    ],
  },
  {
    exts: ['sh', 'bash', 'zsh', 'fish'],
    keywords: [
      'case',
      'do',
      'done',
      'elif',
      'else',
      'esac',
      'export',
      'fi',
      'for',
      'function',
      'if',
      'in',
      'local',
      'return',
      'then',
      'while',
    ],
  },
];

function getKeywordsForPath(relPath: string): readonly string[] {
  const dot = relPath.lastIndexOf('.');
  const ext = dot > 0 ? relPath.slice(dot + 1).toLowerCase() : '';
  return KEYWORD_GROUPS.find((group) => group.exts.includes(ext))?.keywords ?? [];
}

export function collectLexicalCompletions(
  docText: string,
  relPath: string,
  typedWord: string,
): Completion[] {
  const words = new Set<string>();
  const scanLimit = Math.min(docText.length, 150_000);
  const sample = scanLimit < docText.length ? docText.slice(0, scanLimit) : docText;
  const wordRe = /[A-Za-z_$][\w$]{1,64}/g;
  let match: RegExpExecArray | null = wordRe.exec(sample);
  while (match !== null) {
    const token = match[0];
    if (token !== typedWord) {
      words.add(token);
      if (words.size >= 600) break;
    }
    match = wordRe.exec(sample);
  }

  const options: Completion[] = [];
  const seen = new Set<string>();
  for (const kw of getKeywordsForPath(relPath)) {
    if (kw !== typedWord && !seen.has(kw)) {
      seen.add(kw);
      options.push({ label: kw, type: 'keyword', boost: -2 });
    }
  }
  for (const word of words) {
    if (!seen.has(word)) {
      seen.add(word);
      options.push({ label: word, type: 'text', boost: -5 });
    }
  }
  return options;
}

export function createLexicalCompletionSource(relPath: string) {
  return (context: CompletionContext): CompletionResult | null => {
    const word = context.matchBefore(/[\w$]+/);
    if (!word && !context.explicit) return null;
    const from = word ? word.from : context.pos;
    const typed = word ? word.text : '';
    const options = collectLexicalCompletions(context.state.doc.toString(), relPath, typed);
    if (options.length === 0) return null;
    return {
      from,
      options,
      validFor: /^[\w$]*$/,
    };
  };
}
