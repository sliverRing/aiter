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

function walkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath));
    } else if (ALLOWED_EXTS.has(path.extname(entry.name))) {
      results.push(fullPath);
    }
  }
  return results;
}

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

    if (
      (rel.startsWith('src/core/') || rel.startsWith('src/design-system/')) &&
      /from\s+['"]@\/features\//.test(line)
    ) {
      violations.push(`${loc} -> Core/design-system must not depend on src/features/`);
    }

    if (rel.startsWith('src/features/')) {
      const currentFeature = rel.split('/')[2];
      const match = line.match(/from\s+['"]@\/features\/([^/'"]+)\/([^'"]+)['"]/);
      if (match && match[1] !== currentFeature && match[2] !== 'index') {
        violations.push(
          `${loc} -> Deep cross-feature import forbidden; import "@/features/${match[1]}" barrel`,
        );
      }
      const relCross = line.match(/from\s+['"]\.\.\/([^/'"]+)(?:\/([^'"]+))?['"]/);
      if (relCross && relCross[1] !== currentFeature) {
        violations.push(
          `${loc} -> Relative cross-feature import "../${relCross[1]}" forbidden; import "@/features/${relCross[1]}" barrel`,
        );
      }
    }
  });
}

if (violations.length > 0) {
  console.error('Architecture guardrail violations detected:');
  for (const item of violations) console.error(`  - ${item}`);
  process.exit(1);
}

console.log(`Architecture verified (${files.length} source files checked).`);
