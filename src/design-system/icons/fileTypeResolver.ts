export type FileIconTone =
  | 'blue'
  | 'cyan'
  | 'amber'
  | 'orange'
  | 'green'
  | 'purple'
  | 'pink'
  | 'red'
  | 'slate'
  | 'muted';

export const FILE_ICON_KINDS = [
  'typescript',
  'react',
  'javascript',
  'html',
  'css',
  'scss',
  'vue',
  'svelte',
  'vite',
  'tsconfig',
  'package',
  'test',
  'rust',
  'cargo',
  'python',
  'go',
  'java',
  'c-cpp',
  'swift',
  'ruby',
  'php',
  'dart',
  'wasm',
  'shell',
  'docker',
  'git',
  'json',
  'yaml',
  'toml',
  'xml',
  'env',
  'lint',
  'lock',
  'sql',
  'csv',
  'markdown',
  'license',
  'svg',
  'image',
  'media',
  'font',
  'pdf',
  'archive',
  'text',
  'generic',
] as const;

export type FileIconKind = (typeof FILE_ICON_KINDS)[number];

export interface FileIconMeta {
  tone: FileIconTone;
  label: string;
}

export const FILE_ICON_META: Record<FileIconKind, FileIconMeta> = {
  typescript: { tone: 'blue', label: 'TypeScript' },
  react: { tone: 'cyan', label: 'React' },
  javascript: { tone: 'amber', label: 'JavaScript' },
  html: { tone: 'orange', label: 'HTML' },
  css: { tone: 'blue', label: 'CSS' },
  scss: { tone: 'pink', label: 'Style Sheet' },
  vue: { tone: 'green', label: 'Vue' },
  svelte: { tone: 'orange', label: 'Svelte' },
  vite: { tone: 'purple', label: 'Vite' },
  tsconfig: { tone: 'blue', label: 'TSConfig' },
  package: { tone: 'green', label: 'Package' },
  test: { tone: 'green', label: 'Test' },
  rust: { tone: 'orange', label: 'Rust' },
  cargo: { tone: 'orange', label: 'Cargo' },
  python: { tone: 'blue', label: 'Python' },
  go: { tone: 'cyan', label: 'Go' },
  java: { tone: 'red', label: 'JVM' },
  'c-cpp': { tone: 'blue', label: 'C/C++' },
  swift: { tone: 'orange', label: 'Swift' },
  ruby: { tone: 'red', label: 'Ruby' },
  php: { tone: 'purple', label: 'PHP' },
  dart: { tone: 'cyan', label: 'Dart' },
  wasm: { tone: 'purple', label: 'WebAssembly' },
  shell: { tone: 'green', label: 'Shell' },
  docker: { tone: 'blue', label: 'Docker' },
  git: { tone: 'red', label: 'Git' },
  json: { tone: 'amber', label: 'JSON' },
  yaml: { tone: 'pink', label: 'YAML' },
  toml: { tone: 'slate', label: 'Config' },
  xml: { tone: 'orange', label: 'XML' },
  env: { tone: 'amber', label: 'Environment' },
  lint: { tone: 'purple', label: 'Lint / Format' },
  lock: { tone: 'slate', label: 'Lockfile' },
  sql: { tone: 'cyan', label: 'Data / Schema' },
  csv: { tone: 'green', label: 'Spreadsheet' },
  markdown: { tone: 'blue', label: 'Markdown' },
  license: { tone: 'amber', label: 'License' },
  svg: { tone: 'amber', label: 'SVG' },
  image: { tone: 'purple', label: 'Image' },
  media: { tone: 'pink', label: 'Media' },
  font: { tone: 'red', label: 'Font' },
  pdf: { tone: 'red', label: 'PDF' },
  archive: { tone: 'amber', label: 'Archive' },
  text: { tone: 'muted', label: 'Text' },
  generic: { tone: 'muted', label: 'File' },
};

const LOCK_FILENAMES = new Set([
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'cargo.lock',
  'poetry.lock',
  'uv.lock',
  'gemfile.lock',
  'composer.lock',
  'go.sum',
]);

const EXACT_FILENAME_MAP: Record<string, FileIconKind> = {
  'package.json': 'package',
  'tsconfig.json': 'tsconfig',
  'jsconfig.json': 'tsconfig',
  'cargo.toml': 'cargo',
  'biome.json': 'lint',
  'biome.jsonc': 'lint',
  '.editorconfig': 'lint',
  dockerfile: 'docker',
  '.dockerignore': 'docker',
  '.gitignore': 'git',
  '.gitattributes': 'git',
  '.gitmodules': 'git',
  '.gitkeep': 'git',
  '.gitconfig': 'git',
  '.env': 'env',
  '.npmrc': 'env',
  '.nvmrc': 'env',
  '.node-version': 'env',
  '.python-version': 'env',
  '.tool-versions': 'env',
  license: 'license',
  copying: 'license',
  notice: 'license',
  makefile: 'shell',
  justfile: 'shell',
  'cmakelists.txt': 'shell',
  'pyproject.toml': 'python',
  'requirements.txt': 'python',
  pipfile: 'python',
  'go.mod': 'go',
  gemfile: 'ruby',
  rakefile: 'ruby',
  'pubspec.yaml': 'dart',
  'pom.xml': 'java',
  'build.gradle': 'java',
  'build.gradle.kts': 'java',
  'settings.gradle': 'java',
  'settings.gradle.kts': 'java',
};

const EXT_ICON_MAP: Record<string, FileIconKind> = {
  '.ts': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.tsx': 'react',
  '.jsx': 'react',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.html': 'html',
  '.htm': 'html',
  '.xhtml': 'html',
  '.ejs': 'html',
  '.hbs': 'html',
  '.pug': 'html',
  '.astro': 'html',
  '.css': 'css',
  '.scss': 'scss',
  '.sass': 'scss',
  '.less': 'scss',
  '.styl': 'scss',
  '.vue': 'vue',
  '.svelte': 'svelte',
  '.rs': 'rust',
  '.py': 'python',
  '.pyw': 'python',
  '.pyi': 'python',
  '.ipynb': 'python',
  '.go': 'go',
  '.java': 'java',
  '.kt': 'java',
  '.kts': 'java',
  '.scala': 'java',
  '.groovy': 'java',
  '.gradle': 'java',
  '.c': 'c-cpp',
  '.h': 'c-cpp',
  '.cpp': 'c-cpp',
  '.cc': 'c-cpp',
  '.cxx': 'c-cpp',
  '.hpp': 'c-cpp',
  '.hh': 'c-cpp',
  '.cs': 'c-cpp',
  '.zig': 'c-cpp',
  '.swift': 'swift',
  '.rb': 'ruby',
  '.erb': 'ruby',
  '.php': 'php',
  '.dart': 'dart',
  '.wasm': 'wasm',
  '.wat': 'wasm',
  '.sh': 'shell',
  '.bash': 'shell',
  '.zsh': 'shell',
  '.fish': 'shell',
  '.ps1': 'shell',
  '.bat': 'shell',
  '.cmd': 'shell',
  '.json': 'json',
  '.jsonc': 'json',
  '.json5': 'json',
  '.jsonl': 'json',
  '.yml': 'yaml',
  '.yaml': 'yaml',
  '.toml': 'toml',
  '.ini': 'toml',
  '.cfg': 'toml',
  '.conf': 'toml',
  '.properties': 'toml',
  '.xml': 'xml',
  '.plist': 'xml',
  '.xsd': 'xml',
  '.xsl': 'xml',
  '.rss': 'xml',
  '.sql': 'sql',
  '.sqlite': 'sql',
  '.db': 'sql',
  '.prisma': 'sql',
  '.graphql': 'sql',
  '.gql': 'sql',
  '.proto': 'sql',
  '.csv': 'csv',
  '.tsv': 'csv',
  '.xls': 'csv',
  '.xlsx': 'csv',
  '.md': 'markdown',
  '.mdx': 'markdown',
  '.rst': 'markdown',
  '.adoc': 'markdown',
  '.svg': 'svg',
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.gif': 'image',
  '.webp': 'image',
  '.avif': 'image',
  '.ico': 'image',
  '.icns': 'image',
  '.bmp': 'image',
  '.tiff': 'image',
  '.psd': 'image',
  '.fig': 'image',
  '.mp4': 'media',
  '.mov': 'media',
  '.webm': 'media',
  '.mkv': 'media',
  '.avi': 'media',
  '.mp3': 'media',
  '.wav': 'media',
  '.ogg': 'media',
  '.flac': 'media',
  '.m4a': 'media',
  '.woff': 'font',
  '.woff2': 'font',
  '.ttf': 'font',
  '.otf': 'font',
  '.eot': 'font',
  '.pdf': 'pdf',
  '.zip': 'archive',
  '.tar': 'archive',
  '.gz': 'archive',
  '.tgz': 'archive',
  '.bz2': 'archive',
  '.xz': 'archive',
  '.7z': 'archive',
  '.rar': 'archive',
  '.dmg': 'archive',
  '.pkg': 'archive',
  '.txt': 'text',
  '.log': 'text',
  '.out': 'text',
  '.rtf': 'text',
};

function matchSpecialFilename(base: string): FileIconKind | null {
  if (LOCK_FILENAMES.has(base) || base.endsWith('.lock')) return 'lock';
  const exact = EXACT_FILENAME_MAP[base];
  if (exact) return exact;
  if (/^(?:tsconfig|jsconfig)\..+\.json$/.test(base)) return 'tsconfig';
  if (/^vite\.config\./.test(base)) return 'vite';
  if (/^(?:vitest|jest|playwright|cypress)\.config\./.test(base)) return 'test';
  if (
    /^(?:\.?eslint|\.?prettier|\.?stylelint|oxlint|tailwind\.config\.|postcss\.config\.)/.test(base)
  )
    return 'lint';
  if (/^(?:dockerfile\.|(?:docker-)?compose\.ya?ml$)/.test(base)) return 'docker';
  if (base.startsWith('.env.')) return 'env';
  if (base.startsWith('license.')) return 'license';
  if (/^(?:readme|changelog|contributing)(?:\.(?:md|mdx|txt))?$/.test(base)) return 'markdown';
  return null;
}

export function resolveFileIconKind(fileName: string): FileIconKind {
  const base = (fileName.split('/').pop() ?? fileName).toLowerCase();
  if (!base) return 'generic';

  const special = matchSpecialFilename(base);
  if (special) return special;

  if (/\.(?:test|spec)\.[a-z0-9]+$/.test(base) || /_test\.go$/.test(base)) return 'test';

  const dotIdx = base.lastIndexOf('.');
  if (dotIdx > 0) {
    const mapped = EXT_ICON_MAP[base.slice(dotIdx)];
    if (mapped) return mapped;
  }

  return base.startsWith('.') ? 'toml' : 'generic';
}
