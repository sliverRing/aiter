import type { ImagePasteMode } from '@/core/contracts/generated';

const UNQUOTED_SAFE_RE = /^[A-Za-z0-9_./~-]+$/;

export function quoteFilePathForCli(rawPath: string, atPrefixed: boolean): string {
  if (/^[A-Za-z]:[\\/]/.test(rawPath)) {
    const normalized = rawPath.replace(/\\/g, '/');
    if (/^[A-Za-z]:\/[A-Za-z0-9_./~-]+$/.test(normalized)) {
      return normalized;
    }
    return `"${normalized.replace(/"/g, '\\"')}"`;
  }
  if (UNQUOTED_SAFE_RE.test(rawPath)) {
    return rawPath;
  }
  if (atPrefixed) {
    return `"${rawPath.replace(/"/g, '\\"')}"`;
  }
  return `'${rawPath.replace(/'/g, "'\\''")}'`;
}

export function formatFileRef(template: string, relPath: string, absPath: string): string {
  const isAtPrefixed = template.trimStart().startsWith('@');
  const safeRel = quoteFilePathForCli(relPath, isAtPrefixed);
  const safeAbs = quoteFilePathForCli(absPath, isAtPrefixed);
  return template.replace(/\{\{relPath\}\}/g, safeRel).replace(/\{\{absPath\}\}/g, safeAbs);
}

export function formatImagePasteRef(
  mode: ImagePasteMode,
  fileRefTemplate: string,
  absPath: string,
): string {
  if (mode === 'template') {
    const isAtPrefixed = fileRefTemplate.trimStart().startsWith('@');
    const safeAbs = quoteFilePathForCli(absPath, isAtPrefixed);
    if (fileRefTemplate.includes('{{absPath}}') || fileRefTemplate.includes('{{relPath}}')) {
      return fileRefTemplate
        .replace(/\{\{absPath\}\}/g, safeAbs)
        .replace(/\{\{relPath\}\}/g, safeAbs);
    }
    return `${safeAbs} `;
  }
  return `${quoteFilePathForCli(absPath, false)} `;
}

export function decodeEscapeSequence(raw: string): string {
  return raw.replace(
    /\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|n|r|t|\\)/g,
    (_, token: string): string => {
      if (token === 'n') return '\n';
      if (token === 'r') return '\r';
      if (token === 't') return '\t';
      if (token === '\\') return '\\';
      if (token.startsWith('x') || token.startsWith('u')) {
        return String.fromCharCode(Number.parseInt(token.slice(1), 16));
      }
      return token;
    },
  );
}

export function wrapBracketedPaste(text: string): string {
  const sanitized = text.replaceAll('\x1b[200~', '').replaceAll('\x1b[201~', '');
  return `\x1b[200~${sanitized}\x1b[201~`;
}

export function trimSelectionTrailingSpaces(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n');
}

export interface SnippetExpandContext {
  branch: string;
  changedFiles: string[];
  relPath: string;
}

export function expandSnippetBody(body: string, ctx: SnippetExpandContext): string {
  const branchText = ctx.branch.trim() || 'HEAD';
  const changedText =
    ctx.changedFiles.length > 0
      ? ctx.changedFiles.map((file) => `- ${file}`).join('\n')
      : '(clean)';
  const relText = ctx.relPath.trim() || '.';
  return body
    .replace(/\{\{branch\}\}/g, branchText)
    .replace(/\{\{changedFiles\}\}/g, changedText)
    .replace(/\{\{relPath\}\}/g, relText);
}

export function abbreviatePath(absPath: string): string {
  const macUsers = absPath.match(/^\/Users\/[^/]+(\/.*)?$/);
  if (macUsers) {
    return `~${macUsers[1] ?? ''}`;
  }
  const linuxHome = absPath.match(/^\/home\/[^/]+(\/.*)?$/);
  if (linuxHome) {
    return `~${linuxHome[1] ?? ''}`;
  }
  return absPath;
}

const FENCE_LANG_BY_EXT: Record<string, string> = {
  ts: 'ts',
  tsx: 'tsx',
  mts: 'ts',
  cts: 'ts',
  js: 'js',
  jsx: 'jsx',
  mjs: 'js',
  cjs: 'js',
  rs: 'rust',
  py: 'python',
  go: 'go',
  css: 'css',
  scss: 'scss',
  html: 'html',
  htm: 'html',
  json: 'json',
  jsonc: 'json',
  toml: 'toml',
  yaml: 'yaml',
  yml: 'yaml',
  md: 'markdown',
  mdx: 'mdx',
  sh: 'bash',
  bash: 'bash',
  zsh: 'zsh',
  sql: 'sql',
};

export function formatLineRef(
  template: string,
  relPath: string,
  absPath: string,
  startLine: number,
  endLine: number,
): string {
  const start = Math.max(1, Math.min(startLine, endLine));
  const end = Math.max(start, Math.max(startLine, endLine));
  const isAtPrefixed = template.trimStart().startsWith('@');
  const safeRel = quoteFilePathForCli(relPath, isAtPrefixed);
  const safeAbs = quoteFilePathForCli(absPath, isAtPrefixed);

  let rendered = template;
  if (start === end) {
    rendered = rendered.replace(/\{\{startLine\}\}-\{\{endLine\}\}/g, '{{startLine}}');
  }
  return rendered
    .replace(/\{\{relPath\}\}/g, safeRel)
    .replace(/\{\{absPath\}\}/g, safeAbs)
    .replace(/\{\{startLine\}\}/g, String(start))
    .replace(/\{\{endLine\}\}/g, String(end));
}

export function inferCodeFenceLang(relPath: string): string {
  const base = relPath.split('/').pop() ?? relPath;
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0) return '';
  const ext = base.slice(dotIdx + 1).toLowerCase();
  return FENCE_LANG_BY_EXT[ext] ?? '';
}

export function formatCodeSnippet(
  relPath: string,
  startLine: number,
  endLine: number,
  code: string,
): string {
  const start = Math.max(1, Math.min(startLine, endLine));
  const end = Math.max(start, Math.max(startLine, endLine));
  const range = start === end ? `L${start}` : `L${start}-${end}`;
  const lang = inferCodeFenceLang(relPath);
  const body = code.replace(/\r\n/g, '\n').replace(/\n+$/, '');
  return `${relPath}:${range}\n\`\`\`${lang}\n${body}\n\`\`\`\n`;
}
