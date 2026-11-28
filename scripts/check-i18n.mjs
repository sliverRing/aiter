import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCALES_DIR = path.join(ROOT_DIR, 'src/core/i18n/locales');

function extractPlaceholders(text) {
  const matches = text.matchAll(/\{([a-zA-Z0-9_]+)\}/g);
  return [...new Set([...matches].map((m) => m[1]))].sort();
}

async function loadLocale(fileName, exportName) {
  const fullPath = path.join(LOCALES_DIR, fileName);
  const mod = await import(pathToFileURL(fullPath).href);
  const dict = mod[exportName];
  if (!dict || typeof dict !== 'object') {
    throw new Error(`Locale export "${exportName}" missing in ${fileName}`);
  }
  return dict;
}

const zhCN = await loadLocale('zh-CN.ts', 'zhCN');
const enUS = await loadLocale('en-US.ts', 'enUS');

const zhKeys = Object.keys(zhCN).sort();
const enKeys = Object.keys(enUS).sort();
const errors = [];

for (const key of zhKeys) {
  if (!(key in enUS)) errors.push(`Missing key in en-US.ts: "${key}"`);
}
for (const key of enKeys) {
  if (!(key in zhCN)) errors.push(`Extra key in en-US.ts not in zh-CN.ts: "${key}"`);
}

for (const key of zhKeys) {
  if (!(key in enUS)) continue;
  const zhVal = zhCN[key];
  const enVal = enUS[key];
  if (typeof zhVal !== 'string' || zhVal.trim().length === 0) {
    errors.push(`Empty translation in zh-CN.ts for key "${key}"`);
    continue;
  }
  if (typeof enVal !== 'string' || enVal.trim().length === 0) {
    errors.push(`Empty translation in en-US.ts for key "${key}"`);
    continue;
  }
  const zhParams = extractPlaceholders(zhVal).join(',');
  const enParams = extractPlaceholders(enVal).join(',');
  if (zhParams !== enParams) {
    errors.push(
      `Placeholder mismatch for "${key}": zh-CN has [${zhParams}], en-US has [${enParams}]`,
    );
  }
  const hardcodedModRe = /\bCmd\+|⌘|⌥|⌃/;
  if (hardcodedModRe.test(zhVal)) {
    errors.push(
      `Hardcoded Apple modifier in zh-CN.ts "${key}": "${zhVal}" (use {mod} placeholder)`,
    );
  }
  if (hardcodedModRe.test(enVal)) {
    errors.push(
      `Hardcoded Apple modifier in en-US.ts "${key}": "${enVal}" (use {mod} placeholder)`,
    );
  }
}

function walkTsx(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsx(p));
    } else if (entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx')) {
      out.push(p);
    }
  }
  return out;
}

const ATTR_LITERAL_RE = /\b(?:aria-label|ariaLabel|placeholder|data-tooltip)="([^"]+)"/g;
const TECH_LITERAL_ALLOW_RE = /^(?:\/|~\/|https?:\/\/|127\.0\.0\.1|localhost|root$|[0-9]+$)/;

const uiScanFiles = [
  ...walkTsx(path.join(ROOT_DIR, 'src/features')),
  ...walkTsx(path.join(ROOT_DIR, 'src/design-system')),
];
for (const file of uiScanFiles) {
  const rel = path.relative(ROOT_DIR, file).replace(/\\/g, '/');
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, idx) => {
    for (const m of line.matchAll(ATTR_LITERAL_RE)) {
      const val = m[1].trim();
      if (/[A-Za-z]{2,}/.test(val) && !TECH_LITERAL_ALLOW_RE.test(val)) {
        errors.push(`${rel}:${idx + 1} -> Unlocalized UI attribute literal "${val}"`);
      }
    }
  });
}

if (errors.length > 0) {
  console.error('i18n parity check failed:');
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}

console.log(`i18n parity verified (${zhKeys.length} keys across zh-CN and en-US).`);
