import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nextVersion = process.argv[2]?.trim().replace(/^v/, '');

if (!nextVersion || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(nextVersion)) {
  console.error('Usage: pnpm version:bump <major.minor.patch[-prerelease]>');
  process.exit(1);
}

function updateJsonVersion(relPath) {
  const fullPath = path.join(ROOT_DIR, relPath);
  const raw = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
  raw.version = nextVersion;
  fs.writeFileSync(fullPath, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
}

updateJsonVersion('package.json');
updateJsonVersion('src-tauri/tauri.conf.json');

const cargoPath = path.join(ROOT_DIR, 'src-tauri', 'Cargo.toml');
const cargoRaw = fs.readFileSync(cargoPath, 'utf8');
const cargoNext = cargoRaw.replace(
  /^(\[package\][\s\S]*?^version\s*=\s*)"[^"]+"/m,
  `$1"${nextVersion}"`,
);
if (cargoNext === cargoRaw) {
  console.error('Failed to locate [package] version in src-tauri/Cargo.toml');
  process.exit(1);
}
fs.writeFileSync(cargoPath, cargoNext, 'utf8');

const appMetaPath = path.join(ROOT_DIR, 'src', 'core', 'appMeta.ts');
if (fs.existsSync(appMetaPath)) {
  const metaRaw = fs.readFileSync(appMetaPath, 'utf8');
  const metaNext = metaRaw.replace(
    /(export\s+const\s+AITER_APP_VERSION\s*=\s*)['"][^'"]+['"]/,
    `$1'${nextVersion}'`,
  );
  fs.writeFileSync(appMetaPath, metaNext, 'utf8');
}

const cargoLockPath = path.join(ROOT_DIR, 'src-tauri', 'Cargo.lock');
if (fs.existsSync(cargoLockPath)) {
  const lockRaw = fs.readFileSync(cargoLockPath, 'utf8');
  const lockNext = lockRaw.replace(
    /(name\s*=\s*"aiter"\r?\nversion\s*=\s*)"[^"]+"/,
    `$1"${nextVersion}"`,
  );
  fs.writeFileSync(cargoLockPath, lockNext, 'utf8');
}

function replaceInFileIfExists(relPath, replacer) {
  const fullPath = path.join(ROOT_DIR, relPath);
  if (!fs.existsSync(fullPath)) return;
  const prev = fs.readFileSync(fullPath, 'utf8');
  const next = replacer(prev);
  if (next !== prev) {
    fs.writeFileSync(fullPath, next, 'utf8');
  }
}

replaceInFileIfExists('src/core/utils/terminalProtocol.ts', (s) =>
  s.replace(/(appVersion\.trim\(\)\s*\|\|\s*)['"][^'"]+['"]/, `$1'${nextVersion}'`),
);
replaceInFileIfExists('scripts/build-macos-app.mjs', (s) =>
  s.replace(/(conf\.version\s*\?\?\s*)['"][^'"]+['"]/, `$1'${nextVersion}'`),
);
// Website published version is sourced from official-website/scripts/changelogData.js
// via sync-releases.mjs / build.mjs when cutting a release (not bumped ahead on dev branches).
if (fs.existsSync(path.join(ROOT_DIR, 'official-website/promo-video/package.json'))) {
  updateJsonVersion('official-website/promo-video/package.json');
}

console.log(
  `Synced version -> ${nextVersion} across package.json, tauri.conf.json, Cargo.toml, Cargo.lock, appMeta.ts, and terminalProtocol.ts`,
);
