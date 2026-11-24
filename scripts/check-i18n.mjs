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
}

if (errors.length > 0) {
  console.error('i18n parity check failed:');
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}

console.log(`i18n parity verified (${zhKeys.length} keys across zh-CN and en-US).`);
