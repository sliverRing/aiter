import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const out = {};
  for (const rawLine of fs.readFileSync(filePath, 'utf8').split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const cleaned = line.replace(/^export\s+/, '');
    const eq = cleaned.indexOf('=');
    if (eq === -1) continue;
    const key = cleaned.slice(0, eq).trim();
    let val = cleaned.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function run(cmd, args, env = process.env) {
  const res = spawnSync(cmd, args, { cwd: ROOT_DIR, stdio: 'inherit', env });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

if (process.platform !== 'darwin') {
  console.error('release-macos.mjs must be run on macOS.');
  process.exit(1);
}

const fileEnv = loadDotEnv(path.join(ROOT_DIR, '.secrets', 'notarize.env'));
const buildEnv = { ...fileEnv, ...process.env };

if (buildEnv.APPLE_API_KEY_PATH) {
  buildEnv.APPLE_API_KEY_PATH = path.resolve(ROOT_DIR, buildEnv.APPLE_API_KEY_PATH);
  if (!fs.existsSync(buildEnv.APPLE_API_KEY_PATH)) {
    console.error(`Missing App Store Connect .p8 key: ${buildEnv.APPLE_API_KEY_PATH}`);
    process.exit(1);
  }
}

if (!buildEnv.APPLE_SIGNING_IDENTITY) {
  console.error('Missing APPLE_SIGNING_IDENTITY (check .secrets/notarize.env or environment).');
  process.exit(1);
}

const args = new Set(process.argv.slice(2));
const isUniversal = args.has('--universal');
const skipVerify = args.has('--skip-verify');

if (!skipVerify) {
  console.log('==> Running pre-release verification suite...');
  run(process.execPath, [path.join(ROOT_DIR, 'scripts', 'verify-all.mjs')]);
}

const tauriArgs = ['build', '--bundles', 'app,dmg'];
if (isUniversal) {
  tauriArgs.push('--target', 'universal-apple-darwin');
}

const tauriBin = path.join(ROOT_DIR, 'node_modules', '.bin', 'tauri');
console.log(
  `==> Building, signing, and notarizing Aiter (${isUniversal ? 'universal' : process.arch})...`,
);
run(tauriBin, tauriArgs, buildEnv);

const targetSubdir = isUniversal ? path.join('universal-apple-darwin', 'release') : 'release';
const bundleRoot = path.join(ROOT_DIR, 'src-tauri', 'target', targetSubdir, 'bundle');
const appPath = path.join(bundleRoot, 'macos', 'Aiter.app');
const dmgDir = path.join(bundleRoot, 'dmg');
const dmgFiles = fs.existsSync(dmgDir)
  ? fs.readdirSync(dmgDir).filter((f) => f.endsWith('.dmg'))
  : [];

console.log('==> Verifying signed & notarized artifacts...');
run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath]);

if (buildEnv.APPLE_API_KEY && buildEnv.APPLE_API_ISSUER && buildEnv.APPLE_API_KEY_PATH) {
  run('xcrun', ['stapler', 'validate', appPath]);
}

for (const dmgName of dmgFiles) {
  const dmgPath = path.join(dmgDir, dmgName);
  if (buildEnv.APPLE_API_KEY && buildEnv.APPLE_API_ISSUER && buildEnv.APPLE_API_KEY_PATH) {
    run('xcrun', ['stapler', 'validate', dmgPath]);
    run('spctl', ['-a', '-vvv', '-t', 'install', dmgPath]);
  }
  const digest = crypto.createHash('sha256').update(fs.readFileSync(dmgPath)).digest('hex');
  const sumPath = `${dmgPath}.sha256`;
  fs.writeFileSync(sumPath, `${digest}  ${dmgName}\n`, 'utf8');
  console.log(`==> Artifact ready: ${dmgPath}`);
  console.log(`==> SHA256: ${digest}`);
}

const websiteSync = path.join(ROOT_DIR, 'official-website', 'sync-releases.mjs');
if (fs.existsSync(websiteSync)) {
  console.log('==> Syncing notarized DMG into official-website/downloads/...');
  run(process.execPath, [websiteSync]);
}
