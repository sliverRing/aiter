import type { Extension } from '@codemirror/state';

function splitFileTokens(relPath: string): { baseLower: string; ext: string } {
  const base = (relPath.split('/').pop() ?? relPath).toLowerCase();
  const dot = base.lastIndexOf('.');
  return {
    baseLower: base,
    ext: dot > 0 ? base.slice(dot + 1) : '',
  };
}

export function detectLanguageLabel(relPath: string): string {
  const { baseLower, ext } = splitFileTokens(relPath);
  if (baseLower === 'dockerfile' || baseLower.startsWith('dockerfile.')) return 'Dockerfile';
  if (baseLower === 'makefile' || ext === 'mk') return 'Makefile';
  if (baseLower === '.env' || baseLower.startsWith('.env.')) return 'Dotenv';

  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
      return 'TypeScript';
    case 'tsx':
      return 'TSX';
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'JavaScript';
    case 'jsx':
      return 'JSX';
    case 'rs':
      return 'Rust';
    case 'json':
    case 'jsonc':
      return 'JSON';
    case 'css':
      return 'CSS';
    case 'scss':
    case 'less':
      return 'SCSS';
    case 'html':
    case 'htm':
      return 'HTML';
    case 'svg':
      return 'SVG';
    case 'xml':
    case 'plist':
      return 'XML';
    case 'md':
    case 'mdx':
      return 'Markdown';
    case 'py':
    case 'pyi':
      return 'Python';
    case 'yml':
    case 'yaml':
      return 'YAML';
    case 'sql':
      return 'SQL';
    case 'go':
      return 'Go';
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'fish':
      return 'Shell';
    case 'toml':
      return 'TOML';
    case 'ini':
    case 'conf':
    case 'cfg':
    case 'properties':
    case 'editorconfig':
      return 'Config';
    case 'c':
    case 'h':
      return 'C';
    case 'cpp':
    case 'hpp':
    case 'cc':
      return 'C++';
    case 'java':
      return 'Java';
    case 'swift':
      return 'Swift';
    case 'kt':
    case 'kts':
      return 'Kotlin';
    case 'php':
      return 'PHP';
    case 'graphql':
    case 'gql':
      return 'GraphQL';
    case 'csv':
    case 'tsv':
      return ext.toUpperCase();
    default:
      return 'Plain Text';
  }
}

export function detectIndentationLabel(content: string): { kind: 'tab' | 'spaces'; size: number } {
  const lines = content.split(/\r?\n/, 120);
  let tabs = 0;
  let twoSpaces = 0;
  let fourSpaces = 0;
  for (const line of lines) {
    if (line.startsWith('\t')) {
      tabs += 1;
    } else if (/^ {4}[^ ]/.test(line)) {
      fourSpaces += 1;
    } else if (/^ {2}[^ ]/.test(line)) {
      twoSpaces += 1;
    }
  }
  if (tabs > twoSpaces && tabs > fourSpaces) {
    return { kind: 'tab', size: 2 };
  }
  if (fourSpaces > twoSpaces) {
    return { kind: 'spaces', size: 4 };
  }
  return { kind: 'spaces', size: 2 };
}

export async function loadLanguageExtension(relPath: string): Promise<Extension> {
  const { baseLower, ext } = splitFileTokens(relPath);

  if (
    baseLower === 'dockerfile' ||
    baseLower.startsWith('dockerfile.') ||
    baseLower === 'makefile' ||
    ext === 'mk'
  ) {
    const { dockerMakeLanguage } = await import('./cmStreamModes');
    return dockerMakeLanguage;
  }
  if (
    baseLower === '.env' ||
    baseLower.startsWith('.env.') ||
    ['sh', 'bash', 'zsh', 'fish'].includes(ext)
  ) {
    const { shellLanguage } = await import('./cmStreamModes');
    return shellLanguage;
  }

  if (ext === 'ts' || ext === 'mts' || ext === 'cts') {
    const { javascript } = await import('@codemirror/lang-javascript');
    return javascript({ typescript: true });
  }
  if (ext === 'tsx') {
    const { javascript } = await import('@codemirror/lang-javascript');
    return javascript({ typescript: true, jsx: true });
  }
  if (ext === 'js' || ext === 'mjs' || ext === 'cjs') {
    const { javascript } = await import('@codemirror/lang-javascript');
    return javascript();
  }
  if (ext === 'jsx') {
    const { javascript } = await import('@codemirror/lang-javascript');
    return javascript({ jsx: true });
  }
  if (ext === 'rs') {
    const { rust } = await import('@codemirror/lang-rust');
    return rust();
  }
  if (ext === 'json' || ext === 'jsonc') {
    const { json } = await import('@codemirror/lang-json');
    return json();
  }
  if (ext === 'css' || ext === 'scss' || ext === 'less') {
    const { css } = await import('@codemirror/lang-css');
    return css();
  }
  if (['html', 'htm', 'svg', 'xml', 'plist'].includes(ext)) {
    const { html } = await import('@codemirror/lang-html');
    return html();
  }
  if (ext === 'md' || ext === 'mdx') {
    const { markdown } = await import('@codemirror/lang-markdown');
    return markdown();
  }
  if (ext === 'py' || ext === 'pyi') {
    const { python } = await import('@codemirror/lang-python');
    return python();
  }
  if (ext === 'yml' || ext === 'yaml') {
    const { yaml } = await import('@codemirror/lang-yaml');
    return yaml();
  }
  if (ext === 'sql') {
    const { sqlLanguage } = await import('./cmStreamModes');
    return sqlLanguage;
  }
  if (['toml', 'ini', 'conf', 'cfg', 'properties', 'editorconfig'].includes(ext)) {
    const { tomlIniLanguage } = await import('./cmStreamModes');
    return tomlIniLanguage;
  }
  if (
    [
      'go',
      'c',
      'h',
      'cpp',
      'hpp',
      'cc',
      'java',
      'swift',
      'kt',
      'kts',
      'php',
      'graphql',
      'gql',
    ].includes(ext)
  ) {
    const { cLikeLanguage } = await import('./cmStreamModes');
    return cLikeLanguage;
  }
  return [];
}
