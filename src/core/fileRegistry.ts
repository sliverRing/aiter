import type { LspServerId } from '@/core/contracts/generated';
import { pathBasename } from '@/core/utils';

export type RichPreviewKind = 'markdown' | 'image' | 'svg' | 'video' | 'audio' | 'csv' | 'json';

export interface FileMetadataEntry {
  languageLabel: string;
  previewKind?: RichPreviewKind | undefined;
  lspServerId?: LspServerId | undefined;
  lspLanguageId?: string | undefined;
  localDbEngine?: 'sqlite' | 'duckdb' | undefined;
}

const FILE_METADATA_BY_BASENAME: Record<string, FileMetadataEntry> = {
  dockerfile: { languageLabel: 'Dockerfile' },
  makefile: { languageLabel: 'Makefile' },
  '.env': { languageLabel: 'Dotenv' },
};

const FILE_METADATA_BY_EXT: Record<string, FileMetadataEntry> = {
  ts: { languageLabel: 'TypeScript', lspServerId: 'typescript', lspLanguageId: 'typescript' },
  mts: { languageLabel: 'TypeScript', lspServerId: 'typescript', lspLanguageId: 'typescript' },
  cts: { languageLabel: 'TypeScript', lspServerId: 'typescript', lspLanguageId: 'typescript' },
  tsx: { languageLabel: 'TSX', lspServerId: 'typescript', lspLanguageId: 'typescriptreact' },
  js: { languageLabel: 'JavaScript', lspServerId: 'typescript', lspLanguageId: 'javascript' },
  mjs: { languageLabel: 'JavaScript', lspServerId: 'typescript', lspLanguageId: 'javascript' },
  cjs: { languageLabel: 'JavaScript', lspServerId: 'typescript', lspLanguageId: 'javascript' },
  jsx: { languageLabel: 'JSX', lspServerId: 'typescript', lspLanguageId: 'javascriptreact' },
  rs: { languageLabel: 'Rust', lspServerId: 'rust', lspLanguageId: 'rust' },
  py: { languageLabel: 'Python', lspServerId: 'python', lspLanguageId: 'python' },
  pyi: { languageLabel: 'Python', lspServerId: 'python', lspLanguageId: 'python' },
  go: { languageLabel: 'Go', lspServerId: 'go', lspLanguageId: 'go' },
  c: { languageLabel: 'C', lspServerId: 'clangd', lspLanguageId: 'c' },
  h: { languageLabel: 'C', lspServerId: 'clangd', lspLanguageId: 'c' },
  cpp: { languageLabel: 'C++', lspServerId: 'clangd', lspLanguageId: 'cpp' },
  hpp: { languageLabel: 'C++', lspServerId: 'clangd', lspLanguageId: 'cpp' },
  cc: { languageLabel: 'C++', lspServerId: 'clangd', lspLanguageId: 'cpp' },
  json: { languageLabel: 'JSON', previewKind: 'json', lspServerId: 'json', lspLanguageId: 'json' },
  jsonc: { languageLabel: 'JSON', lspServerId: 'json', lspLanguageId: 'json' },
  yml: { languageLabel: 'YAML', lspServerId: 'yaml', lspLanguageId: 'yaml' },
  yaml: { languageLabel: 'YAML', lspServerId: 'yaml', lspLanguageId: 'yaml' },
  md: { languageLabel: 'Markdown', previewKind: 'markdown' },
  mdx: { languageLabel: 'Markdown', previewKind: 'markdown' },
  css: { languageLabel: 'CSS' },
  scss: { languageLabel: 'SCSS' },
  less: { languageLabel: 'SCSS' },
  html: { languageLabel: 'HTML' },
  htm: { languageLabel: 'HTML' },
  svg: { languageLabel: 'SVG', previewKind: 'svg' },
  xml: { languageLabel: 'XML' },
  plist: { languageLabel: 'XML' },
  sql: { languageLabel: 'SQL' },
  sh: { languageLabel: 'Shell' },
  bash: { languageLabel: 'Shell' },
  zsh: { languageLabel: 'Shell' },
  fish: { languageLabel: 'Shell' },
  mk: { languageLabel: 'Makefile' },
  toml: { languageLabel: 'TOML' },
  ini: { languageLabel: 'Config' },
  conf: { languageLabel: 'Config' },
  cfg: { languageLabel: 'Config' },
  properties: { languageLabel: 'Config' },
  editorconfig: { languageLabel: 'Config' },
  java: { languageLabel: 'Java' },
  swift: { languageLabel: 'Swift' },
  kt: { languageLabel: 'Kotlin' },
  kts: { languageLabel: 'Kotlin' },
  php: { languageLabel: 'PHP' },
  rb: { languageLabel: 'Ruby' },
  vue: { languageLabel: 'Vue' },
  svelte: { languageLabel: 'Svelte' },
  graphql: { languageLabel: 'GraphQL' },
  gql: { languageLabel: 'GraphQL' },
  csv: { languageLabel: 'CSV', previewKind: 'csv' },
  tsv: { languageLabel: 'TSV', previewKind: 'csv' },
  png: { languageLabel: 'Image', previewKind: 'image' },
  jpg: { languageLabel: 'Image', previewKind: 'image' },
  jpeg: { languageLabel: 'Image', previewKind: 'image' },
  gif: { languageLabel: 'Image', previewKind: 'image' },
  webp: { languageLabel: 'Image', previewKind: 'image' },
  bmp: { languageLabel: 'Image', previewKind: 'image' },
  ico: { languageLabel: 'Image', previewKind: 'image' },
  avif: { languageLabel: 'Image', previewKind: 'image' },
  mp4: { languageLabel: 'Video', previewKind: 'video' },
  m4v: { languageLabel: 'Video', previewKind: 'video' },
  webm: { languageLabel: 'Video', previewKind: 'video' },
  mov: { languageLabel: 'Video', previewKind: 'video' },
  ogv: { languageLabel: 'Video', previewKind: 'video' },
  mp3: { languageLabel: 'Audio', previewKind: 'audio' },
  wav: { languageLabel: 'Audio', previewKind: 'audio' },
  ogg: { languageLabel: 'Audio', previewKind: 'audio' },
  m4a: { languageLabel: 'Audio', previewKind: 'audio' },
  flac: { languageLabel: 'Audio', previewKind: 'audio' },
  aac: { languageLabel: 'Audio', previewKind: 'audio' },
  sqlite: { languageLabel: 'SQLite', localDbEngine: 'sqlite' },
  sqlite3: { languageLabel: 'SQLite', localDbEngine: 'sqlite' },
  db: { languageLabel: 'SQLite', localDbEngine: 'sqlite' },
  duckdb: { languageLabel: 'DuckDB', localDbEngine: 'duckdb' },
};

export function splitFilePathTokens(relPath: string): { baseLower: string; ext: string } {
  const baseLower = pathBasename(relPath).toLowerCase();
  const dot = baseLower.lastIndexOf('.');
  return {
    baseLower,
    ext: dot > 0 ? baseLower.slice(dot + 1) : '',
  };
}

export function resolveFileMetadata(relPath: string): FileMetadataEntry | null {
  const { baseLower, ext } = splitFilePathTokens(relPath);
  if (baseLower === 'dockerfile' || baseLower.startsWith('dockerfile.')) {
    return FILE_METADATA_BY_BASENAME.dockerfile ?? null;
  }
  if (baseLower === 'makefile') {
    return FILE_METADATA_BY_BASENAME.makefile ?? null;
  }
  if (baseLower === '.env' || baseLower.startsWith('.env.')) {
    return FILE_METADATA_BY_BASENAME['.env'] ?? null;
  }
  return ext ? (FILE_METADATA_BY_EXT[ext] ?? null) : null;
}

export function isLocalDbFilePath(path: string): boolean {
  return resolveFileMetadata(path)?.localDbEngine !== undefined;
}

export function resolveLocalDbEngine(path: string): 'sqlite' | 'duckdb' | null {
  return resolveFileMetadata(path)?.localDbEngine ?? null;
}
