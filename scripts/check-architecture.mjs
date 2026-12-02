import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = path.join(ROOT_DIR, 'src');

const ALLOWED_EXTS = new Set(['.ts', '.tsx', '.css']);
const COLOR_ALLOW_PREFIXES = ['src/design-system/tokens/', 'src/skins/presets/'];
const HEX_COLOR_RE =
  /(?<![\w-])#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g;
const FN_COLOR_RE = /\b(?:rgba?|hsla?|oklch|color-mix)\s*\(/g;
const RAW_TW_COLOR_RE =
  /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/g;
const BANNED_ICON_PKG_RE =
  /from\s+['"](?:lucide-react|@heroicons|react-icons|@fortawesome|@tabler\/icons)/;
const EMOJI_RE = /\p{Extended_Pictographic}/u;
const SHORTCUT_GLYPH_RE = /[⌘⇧⌥⌃]/;
const NATIVE_HTML_TITLE_RE = /<[a-z][a-z0-9]*(?:\s[^>]*)?\s+title\s*=/g;
const SPECIFIER_RE = /(?:from\s+|import\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/g;

function walkFiles(dir, exts = ALLOWED_EXTS) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath, exts));
    } else if (exts.has(path.extname(entry.name))) {
      results.push(fullPath);
    }
  }
  return results;
}

const DEFAULT_MAX_FILE_LINES = 800;
const LEGACY_FILE_LINE_RATCHET = new Map([
  ['src/App.tsx', 1290],
  ['src/features/command-palette/CommandPaletteModal.tsx', 900],
  ['src/features/database/DbConnectionModal.tsx', 900],
  ['src/features/database/DbTableTabView.tsx', 1700],
  ['src/features/peek/store.ts', 1600],
  ['src/features/peek/workbenchPanesStore.ts', 930],
  ['src/features/sidebar/FileSidebar.tsx', 1040],
  ['src/features/terminal/store.ts', 2360],
  ['src/features/terminal/XtermPane.tsx', 1470],
  ['src-tauri/src/services/db/connections.rs', 1270],
  ['src-tauri/src/services/db/dba.rs', 1660],
  ['src-tauri/src/services/db/driver_mysql.rs', 1090],
  ['src-tauri/src/services/db/driver_postgres.rs', 1370],
  ['src-tauri/src/services/db/driver_sqlite.rs', 930],
  ['src-tauri/src/services/db/guard.rs', 1050],
  ['src-tauri/src/services/db/mod.rs', 920],
  ['src-tauri/src/services/git_ops.rs', 1350],
  ['src-tauri/src/services/history/ai_scanner.rs', 930],
  ['src-tauri/src/services/lsp_manager.rs', 860],
  ['src-tauri/src/services/sftp_provider.rs', 1260],
  ['src-tauri/src/services/ssh_discovery.rs', 860],
  ['src-tauri/src/services/ssh_service.rs', 1200],
  ['src-tauri/src/services/window_registry.rs', 850],
]);

const violations = [];
const files = walkFiles(SRC_DIR);

for (const file of files) {
  const rel = path.relative(ROOT_DIR, file).replace(/\\/g, '/');
  if (rel.startsWith('src/core/contracts/generated/')) continue;

  const isTest = /\.test\.tsx?$/.test(rel);
  const content = fs.readFileSync(file, 'utf8');
  const lines = content.split('\n');

  lines.forEach((line, index) => {
    const loc = `${rel}:${index + 1}`;
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) return;

    if (!rel.startsWith('src/core/ipc/') && /from\s+['"]@tauri-apps\//.test(line)) {
      violations.push(`${loc} -> Forbidden @tauri-apps/* import outside src/core/ipc/`);
    }
    if (BANNED_ICON_PKG_RE.test(line)) {
      violations.push(`${loc} -> Forbidden third-party icon font/library import`);
    }
    if (!isTest && EMOJI_RE.test(line)) {
      violations.push(`${loc} -> Forbidden Unicode Emoji in source (use <SkinIcon />)`);
    }

    const colorAllowed = isTest || COLOR_ALLOW_PREFIXES.some((prefix) => rel.startsWith(prefix));
    if (!colorAllowed) {
      if (HEX_COLOR_RE.test(line) || FN_COLOR_RE.test(line)) {
        violations.push(`${loc} -> Hardcoded color literal outside design tokens/presets`);
      }
      if (RAW_TW_COLOR_RE.test(line)) {
        violations.push(`${loc} -> Raw Tailwind palette utility outside design tokens/presets`);
      }
      HEX_COLOR_RE.lastIndex = 0;
      FN_COLOR_RE.lastIndex = 0;
      RAW_TW_COLOR_RE.lastIndex = 0;
    }

    if (!isTest && rel.startsWith('src/features/') && rel.endsWith('.tsx')) {
      if (SHORTCUT_GLYPH_RE.test(line)) {
        violations.push(
          `${loc} -> Hardcoded shortcut modifier glyph in JSX; use registry.ts + <Keycap />`,
        );
      }
    }

    const specs = [...line.matchAll(SPECIFIER_RE)].map((m) => m[1]);
    for (const rawSpec of specs) {
      let spec = rawSpec;
      if (rawSpec.startsWith('../')) {
        const resolved = path.resolve(path.dirname(file), rawSpec);
        const relTarget = path.relative(SRC_DIR, resolved).replace(/\\/g, '/');
        if (!relTarget.startsWith('..')) {
          spec = `@/${relTarget}`;
        }
      }

      if (!rel.startsWith('src/core/ipc/') && spec.startsWith('@tauri-apps/')) {
        violations.push(`${loc} -> Forbidden @tauri-apps/* import outside src/core/ipc/`);
      }
      if (
        (rel.startsWith('src/core/') || rel.startsWith('src/design-system/')) &&
        spec.startsWith('@/features/')
      ) {
        violations.push(`${loc} -> Core/design-system must not depend on src/features/`);
      }
      if (
        !isTest &&
        rel.startsWith('src/design-system/') &&
        (spec === '@/core/ipc' ||
          spec.startsWith('@/core/ipc/') ||
          spec === '@/skins' ||
          spec.startsWith('@/skins/'))
      ) {
        violations.push(`${loc} -> src/design-system/ must not depend on @/core/ipc or @/skins`);
      }
      if (rel.startsWith('src/features/')) {
        const currentFeature = rel.split('/')[2];
        const aliasMatch = spec.match(/^@\/features\/([^/]+)(?:\/(.+))?$/);
        if (aliasMatch && aliasMatch[1] !== currentFeature) {
          if (rawSpec.startsWith('../')) {
            violations.push(
              `${loc} -> Relative cross-feature import "${rawSpec}" forbidden; import "@/features/${aliasMatch[1]}" barrel`,
            );
          } else if (aliasMatch[2] && aliasMatch[2] !== 'index') {
            violations.push(
              `${loc} -> Deep cross-feature import forbidden; import "@/features/${aliasMatch[1]}" barrel`,
            );
          }
        }
      }
    }
  });

  if (!isTest && rel.startsWith('src/features/') && rel.endsWith('.tsx')) {
    for (const match of content.matchAll(NATIVE_HTML_TITLE_RE)) {
      const lineNo = content.slice(0, match.index).split('\n').length;
      violations.push(
        `${rel}:${lineNo} -> Native HTML title= attribute forbidden in features JSX; use data-tooltip`,
      );
    }

    lines.forEach((line, idx) => {
      if (
        /\bhidden\b/.test(line) &&
        /\b(?:group-)?hover:(?:inline-)?(?:flex|block|grid)\b/.test(line)
      ) {
        violations.push(
          `${rel}:${idx + 1} -> Hover display toggle (hidden + hover:flex/block/grid) causes layout reflow jitter; use absolute overlay or opacity-0 + pointer-events-none`,
        );
      }
    });
  }

  if (
    !isTest &&
    (rel.endsWith('.ts') || rel.endsWith('.tsx')) &&
    !rel.startsWith('src/core/i18n/locales/')
  ) {
    const maxLines = LEGACY_FILE_LINE_RATCHET.get(rel) ?? DEFAULT_MAX_FILE_LINES;
    if (lines.length > maxLines) {
      violations.push(
        `${rel} -> File length ${lines.length} exceeds ceiling ${maxLines} (split into cohesive submodules)`,
      );
    }
  }
}

const RUST_SRC_DIR = path.join(ROOT_DIR, 'src-tauri/src');
const rustFiles = walkFiles(RUST_SRC_DIR, new Set(['.rs']));
const PROTECTED_TAURI_SERVICES = new Set([
  'src-tauri/src/services/window_chrome.rs',
  'src-tauri/src/services/vibrancy.rs',
]);
const ALLOWED_UNSAFE_RUST_FILES = new Set([
  'src-tauri/src/services/unix_pgid.rs',
  'src-tauri/src/services/windows_job.rs',
  'src-tauri/src/services/platform/windows_dpapi.rs',
  'src-tauri/src/shell/windows_pipe.rs',
  'src-tauri/src/bin/aiter_kvm.rs',
]);

for (const rsFile of rustFiles) {
  const rel = path.relative(ROOT_DIR, rsFile).replace(/\\/g, '/');
  const content = fs.readFileSync(rsFile, 'utf8');
  const lines = content.split('\n');
  const isRustTest = rel.endsWith('_tests.rs') || rel.endsWith('/tests.rs');
  const isUnsafeAllowed =
    ALLOWED_UNSAFE_RUST_FILES.has(rel) || rel.startsWith('src-tauri/src/kvm_sidecar/');

  if (rel.startsWith('src-tauri/src/services/') && !PROTECTED_TAURI_SERVICES.has(rel)) {
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('//')) return;
      if (/\btauri::|\bWebviewWindow\b|\bAppHandle\b|\bAppState\b/.test(line)) {
        violations.push(
          `${rel}:${idx + 1} -> Forbidden Tauri host/AppState coupling inside services/ (move host glue to src-tauri/src/shell/ or commands/)`,
        );
      }
    });
  }

  if (!isRustTest && !isUnsafeAllowed) {
    let inCfgTest = false;
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('#[cfg(test)]')) inCfgTest = true;
      if (inCfgTest || trimmed.startsWith('//')) return;
      if (
        /allow\s*\(\s*unsafe_code\s*\)/.test(line) ||
        /\bunsafe\s*(?:\{|\bfn\b|\bimpl\b)/.test(line)
      ) {
        violations.push(
          `${rel}:${idx + 1} -> Forbidden unsafe_code outside FFI whitelist (update REL-04 allowlist only for minimal OS FFI)`,
        );
      }
    });
  }

  if (!isRustTest) {
    const maxLines = LEGACY_FILE_LINE_RATCHET.get(rel) ?? DEFAULT_MAX_FILE_LINES;
    if (lines.length > maxLines) {
      violations.push(
        `${rel} -> File length ${lines.length} exceeds ceiling ${maxLines} (split into cohesive submodules)`,
      );
    }
  }
}

if (violations.length > 0) {
  console.error('Architecture guardrail violations detected:');
  for (const item of violations) console.error(`  - ${item}`);
  process.exit(1);
}

console.log(
  `Architecture verified (${files.length} frontend + ${rustFiles.length} Rust files checked).`,
);
