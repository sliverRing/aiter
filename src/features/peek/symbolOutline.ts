export type DocumentSymbolKind = 'fn' | 'class' | 'type' | 'heading';

export interface DocumentSymbol {
  name: string;
  kind: DocumentSymbolKind;
  line: number;
  detail?: string | undefined;
}

const MAX_SYMBOLS = 200;

function extensionOf(relPath: string): string {
  const clean = relPath.split('/').pop()?.toLowerCase() ?? '';
  const dot = clean.lastIndexOf('.');
  return dot >= 0 ? clean.slice(dot + 1) : '';
}

function pushUnique(out: DocumentSymbol[], seen: Set<string>, sym: DocumentSymbol): void {
  if (out.length >= MAX_SYMBOLS) return;
  const key = `${sym.line}:${sym.kind}:${sym.name}`;
  if (seen.has(key)) return;
  seen.add(key);
  out.push(sym);
}

/**
 * Extracts lightweight regex-based symbol definitions (functions, classes, types,
 * and Markdown headings) for `Cmd+P` `@` outline navigation without heavy AST/LSP startup.
 */
export function extractDocumentSymbols(content: string, relPath: string): DocumentSymbol[] {
  if (!content.trim()) return [];
  const ext = extensionOf(relPath);
  const lines = content.split(/\r?\n/);
  const out: DocumentSymbol[] = [];
  const seen = new Set<string>();

  const isMarkdown = ext === 'md' || ext === 'mdx';
  const isRust = ext === 'rs';
  const isPython = ext === 'py' || ext === 'pyi';
  const isGo = ext === 'go';
  const isStyle = ext === 'css' || ext === 'scss' || ext === 'less';
  const isJsLike = ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs'].includes(ext);

  for (let i = 0; i < lines.length && out.length < MAX_SYMBOLS; i += 1) {
    const rawLine = lines[i] ?? '';
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const lineNum = i + 1;

    if (isMarkdown) {
      const heading = trimmed.match(/^(#{1,6})\s+(.+?)(?:\s+#+)?$/);
      if (heading?.[1] && heading[2]) {
        pushUnique(out, seen, {
          name: heading[2].trim(),
          kind: 'heading',
          line: lineNum,
          detail: `H${heading[1].length}`,
        });
      }
      continue;
    }

    if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('#')) {
      continue;
    }

    if (isRust) {
      const fnMatch = trimmed.match(
        /^(?:pub(?:\([^)]+\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)/,
      );
      if (fnMatch?.[1]) {
        pushUnique(out, seen, { name: fnMatch[1], kind: 'fn', line: lineNum, detail: 'fn' });
        continue;
      }
      const typeMatch = trimmed.match(
        /^(?:pub(?:\([^)]+\))?\s+)?(struct|enum|trait|type)\s+([A-Za-z_][A-Za-z0-9_]*)/,
      );
      if (typeMatch?.[1] && typeMatch[2]) {
        pushUnique(out, seen, {
          name: typeMatch[2],
          kind: typeMatch[1] === 'struct' ? 'class' : 'type',
          line: lineNum,
          detail: typeMatch[1],
        });
        continue;
      }
      const implMatch = trimmed.match(/^impl(?:<[^>]+>)?\s+([A-Za-z_][A-Za-z0-9_:<>\s]+?)\s*\{/);
      if (implMatch?.[1]) {
        pushUnique(out, seen, {
          name: implMatch[1].trim(),
          kind: 'class',
          line: lineNum,
          detail: 'impl',
        });
      }
      continue;
    }

    if (isPython) {
      const pyMatch = trimmed.match(/^(?:async\s+)?(def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/);
      if (pyMatch?.[1] && pyMatch[2]) {
        pushUnique(out, seen, {
          name: pyMatch[2],
          kind: pyMatch[1] === 'class' ? 'class' : 'fn',
          line: lineNum,
          detail: pyMatch[1],
        });
      }
      continue;
    }

    if (isGo) {
      const goFn = trimmed.match(/^func\s+(?:\([^)]+\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (goFn?.[1]) {
        pushUnique(out, seen, { name: goFn[1], kind: 'fn', line: lineNum, detail: 'func' });
        continue;
      }
      const goType = trimmed.match(/^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(struct|interface|\S+)/);
      if (goType?.[1] && goType[2]) {
        pushUnique(out, seen, {
          name: goType[1],
          kind: goType[2] === 'struct' ? 'class' : 'type',
          line: lineNum,
          detail: goType[2],
        });
      }
      continue;
    }

    if (isStyle) {
      const selector = trimmed.match(
        /^([.#][A-Za-z_-][A-Za-z0-9_-]*(?:\s*,\s*[.#][A-Za-z_-][A-Za-z0-9_-]*)*)\s*\{/,
      );
      if (selector?.[1]) {
        pushUnique(out, seen, { name: selector[1], kind: 'type', line: lineNum, detail: 'rule' });
      }
      continue;
    }

    if (isJsLike || ext === '') {
      const fnMatch = trimmed.match(
        /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\*?\s+([A-Za-z_$][A-Za-z0-9_$]*)/,
      );
      if (fnMatch?.[1]) {
        pushUnique(out, seen, { name: fnMatch[1], kind: 'fn', line: lineNum, detail: 'function' });
        continue;
      }
      const arrowMatch = trimmed.match(
        /^export\s+const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=>/,
      );
      if (arrowMatch?.[1]) {
        pushUnique(out, seen, { name: arrowMatch[1], kind: 'fn', line: lineNum, detail: 'const' });
        continue;
      }
      const classMatch = trimmed.match(
        /^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/,
      );
      if (classMatch?.[1]) {
        pushUnique(out, seen, {
          name: classMatch[1],
          kind: 'class',
          line: lineNum,
          detail: 'class',
        });
        continue;
      }
      const typeMatch = trimmed.match(
        /^(?:export\s+)?(interface|type|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/,
      );
      if (typeMatch?.[1] && typeMatch[2]) {
        pushUnique(out, seen, {
          name: typeMatch[2],
          kind: 'type',
          line: lineNum,
          detail: typeMatch[1],
        });
      }
    }
  }

  return out;
}
