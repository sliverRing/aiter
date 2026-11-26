import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_PATH = path.join(
  ROOT_DIR,
  'src-tauri',
  'target',
  'release',
  'bundle',
  'macos',
  'Aiter.app',
);
const MCP_BIN_PATH = path.join(APP_PATH, 'Contents', 'MacOS', 'aiter-mcp');

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: ROOT_DIR,
    stdio: opts.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: opts.capture ? 'utf8' : undefined,
  });
  if (res.status !== 0 && !opts.allowFailure) {
    if (opts.capture) {
      if (res.stdout) process.stdout.write(res.stdout);
      if (res.stderr) process.stderr.write(res.stderr);
    }
    process.exit(res.status ?? 1);
  }
  return res;
}

function resolveSigningIdentity() {
  const explicit = process.env.APPLE_SIGNING_IDENTITY?.trim();
  if (explicit) return explicit;

  const probe = run('security', ['find-identity', '-v', '-p', 'codesigning'], {
    capture: true,
    allowFailure: true,
  });
  if (probe.status !== 0 || !probe.stdout) return '-';

  const lines = probe.stdout.split('\n');
  const extract = (prefix) => {
    for (const line of lines) {
      const m = line.match(/"([^"]+)"/);
      if (m?.[1]?.startsWith(prefix)) return m[1];
    }
    return null;
  };
  return extract('Developer ID Application:') ?? extract('Apple Development:') ?? '-';
}

const args = new Set(process.argv.slice(2));
const packExistingOnly = args.has('--pack-existing');
const skipDmg = args.has('--no-dmg');

if (!packExistingOnly) {
  const tauriBin = path.join(ROOT_DIR, 'node_modules', '.bin', 'tauri');
  console.log('==> Building Aiter.app bundle...');
  run(tauriBin, ['build', '--bundles', 'app']);
} else if (!fs.existsSync(APP_PATH)) {
  console.error(`Missing existing app bundle at ${APP_PATH}`);
  process.exit(1);
}

if (process.platform !== 'darwin') {
  console.log('Non-macOS host detected; skipping codesign.');
  process.exit(0);
}

const identity = resolveSigningIdentity();
console.log(`==> Signing Aiter.app with identity: ${identity}`);

if (fs.existsSync(MCP_BIN_PATH)) {
  run('codesign', [
    '--force',
    '--sign',
    identity,
    '--identifier',
    'com.sliver.aiter.mcp',
    MCP_BIN_PATH,
  ]);
}
run('codesign', [
  '--force',
  '--sign',
  identity,
  '--identifier',
  'com.sliver.aiter.desktop',
  APP_PATH,
]);

console.log('==> Verifying codesign signature...');
run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', APP_PATH]);

const info = run('codesign', ['-dvvv', APP_PATH], { capture: true });
const summary = `${info.stdout ?? ''}${info.stderr ?? ''}`
  .split('\n')
  .filter((line) =>
    /^(Identifier|Signature|TeamIdentifier|Info\.plist|Authority|Format)=/.test(line),
  )
  .join('\n');
console.log(summary);

if (!skipDmg) {
  const tauriConf = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'src-tauri', 'tauri.conf.json'), 'utf8'),
  );
  const version = tauriConf.version ?? '0.1.0';
  const archLabel = process.arch === 'arm64' ? 'aarch64' : 'x64';
  const dmgDir = path.join(ROOT_DIR, 'src-tauri', 'target', 'release', 'bundle', 'dmg');
  const stageDir = path.join(dmgDir, '.dmg-stage');
  const dmgPath = path.join(dmgDir, `Aiter_${version}_${archLabel}.dmg`);

  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });
  run('cp', ['-R', APP_PATH, path.join(stageDir, 'Aiter.app')]);
  fs.symlinkSync('/Applications', path.join(stageDir, 'Applications'));

  console.log(`==> Packaging signed DMG: ${path.relative(ROOT_DIR, dmgPath)}...`);
  run('hdiutil', [
    'create',
    '-volname',
    'Aiter',
    '-srcfolder',
    stageDir,
    '-ov',
    '-format',
    'UDZO',
    dmgPath,
  ]);
  fs.rmSync(stageDir, { recursive: true, force: true });

  const websiteSync = path.join(ROOT_DIR, 'official-website', 'sync-releases.mjs');
  if (fs.existsSync(websiteSync)) {
    console.log('==> Syncing DMG into official-website/downloads/...');
    run(process.execPath, [websiteSync]);
  }
}
