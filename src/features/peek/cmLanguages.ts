import type { Extension } from '@codemirror/state';

export async function loadLanguageExtension(relPath: string): Promise<Extension> {
  const base = relPath.split('/').pop() ?? relPath;
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return [];
  const ext = base.slice(dot + 1).toLowerCase();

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
  if (ext === 'css' || ext === 'scss') {
    const { css } = await import('@codemirror/lang-css');
    return css();
  }
  if (ext === 'html' || ext === 'htm' || ext === 'svg') {
    const { html } = await import('@codemirror/lang-html');
    return html();
  }
  if (ext === 'md' || ext === 'mdx') {
    const { markdown } = await import('@codemirror/lang-markdown');
    return markdown();
  }
  if (ext === 'py') {
    const { python } = await import('@codemirror/lang-python');
    return python();
  }
  if (ext === 'yml' || ext === 'yaml') {
    const { yaml } = await import('@codemirror/lang-yaml');
    return yaml();
  }
  return [];
}
