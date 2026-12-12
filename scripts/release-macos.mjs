import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TAURI_BIN = path.join(ROOT_DIR, 'node_modules', '.bin', 'tauri');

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

function hasBin(name) {
  return spawnSync('which', [name], { stdio: 'ignore' }).status === 0;
}

const args = new Set(process.argv.slice(2));
const isAll = args.has('--all');
const github = args.has('--github');
if (github && !isAll) throw new Error('--github requires --all');
const isUniversal = args.has('--universal');
const skipVerify = args.has('--skip-verify');

if (process.platform === 'linux' && isAll) {
  const linuxArgs = [path.join(ROOT_DIR, 'scripts', 'build-linux-packages.mjs')];
  if (!skipVerify) linuxArgs.push('--verify');
  run(process.execPath, linuxArgs);
  process.exit(0);
}

if (process.platform !== 'darwin') {
  console.error('release-macos.mjs must be run on macOS (or Linux with --all).');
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
if (!buildEnv.APPLE_API_KEY || !buildEnv.APPLE_API_ISSUER || !buildEnv.APPLE_API_KEY_PATH) {
  console.error(
    'Missing notarization credentials (APPLE_API_KEY, APPLE_API_ISSUER, APPLE_API_KEY_PATH).',
  );
  process.exit(1);
}

if (!skipVerify) {
  console.log('==> Running pre-release verification suite...');
  run(process.execPath, [path.join(ROOT_DIR, 'scripts', 'verify-all.mjs')]);
}

function releaseMacTarget(triple) {
  const label = triple ?? process.arch;
  console.log(`==> Staging aiter-mcp & aiter-ctl sidecar binaries (${label})...`);
  const stageArgs = [path.join(ROOT_DIR, 'scripts', 'stage-sidecar-bins.mjs')];
  if (triple === 'universal-apple-darwin') stageArgs.push('--universal');
  else if (triple) stageArgs.push('--target', triple);
  run(process.execPath, stageArgs, buildEnv);

  const tauriArgs = ['build', '--bundles', 'app', '-c', 'src-tauri/tauri.sidecar.conf.json'];
  if (triple) tauriArgs.push('--target', triple);

  console.log(`==> Building, signing, and notarizing Aiter (${label})...`);
  run(TAURI_BIN, tauriArgs, buildEnv);

  const targetSubdir = triple ? path.join(triple, 'release') : 'release';
  const bundleRoot = path.join(ROOT_DIR, 'src-tauri', 'target', targetSubdir, 'bundle');
  const appPath = path.join(bundleRoot, 'macos', 'Aiter.app');
  const mcpBinPath = path.join(appPath, 'Contents', 'MacOS', 'aiter-mcp');
  const ctlBinPath = path.join(appPath, 'Contents', 'MacOS', 'aiter-ctl');
  const kvmBinPath = path.join(appPath, 'Contents', 'MacOS', 'aiter-kvm');
  if (!fs.existsSync(mcpBinPath) || !fs.existsSync(ctlBinPath) || !fs.existsSync(kvmBinPath)) {
    console.error(`Missing bundled aiter-mcp, aiter-ctl, or aiter-kvm binary inside ${appPath}`);
    process.exit(1);
  }

  console.log(`==> Verifying signed & notarized Aiter.app (${label})...`);
  run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath]);
  run('xcrun', ['stapler', 'validate', appPath]);

  if (github) {
    run('bash', ['scripts/ci-notarize-dmg.sh', triple], buildEnv);
    return;
  }

  const version = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'src-tauri', 'tauri.conf.json'), 'utf8'),
  ).version;
  const archLabel =
    triple === 'universal-apple-darwin'
      ? 'universal'
      : (triple?.startsWith('x86_64') ?? process.arch !== 'arm64')
        ? 'x64'
        : 'aarch64';
  const dmgDir = path.join(bundleRoot, 'dmg');
  const stageDir = path.join(dmgDir, '.dmg-stage');
  const dmgName = `Aiter_${version}_${archLabel}.dmg`;
  const dmgPath = path.join(dmgDir, dmgName);

  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });
  run('cp', ['-R', appPath, path.join(stageDir, 'Aiter.app')]);
  fs.symlinkSync('/Applications', path.join(stageDir, 'Applications'));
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
  run('codesign', [
    '--force',
    '--timestamp',
    '--sign',
    buildEnv.APPLE_SIGNING_IDENTITY,
    '--identifier',
    'com.sliver.aiter.dmg',
    dmgPath,
  ]);
  run('xcrun', [
    'notarytool',
    'submit',
    dmgPath,
    '--key',
    buildEnv.APPLE_API_KEY_PATH,
    '--key-id',
    buildEnv.APPLE_API_KEY,
    '--issuer',
    buildEnv.APPLE_API_ISSUER,
    '--wait',
  ]);
  run('xcrun', ['stapler', 'staple', dmgPath]);
  const dmgFiles = [dmgName];

  for (const dmgName of dmgFiles) {
    const dmgPath = path.join(dmgDir, dmgName);
    run('xcrun', ['stapler', 'validate', dmgPath]);
    run('spctl', ['-a', '-vvv', '-t', 'install', dmgPath]);
    const digest = crypto.createHash('sha256').update(fs.readFileSync(dmgPath)).digest('hex');
    fs.writeFileSync(`${dmgPath}.sha256`, `${digest}  ${dmgName}\n`, 'utf8');
    console.log(`==> Artifact ready: ${dmgPath}`);
    console.log(`==> SHA256: ${digest}`);
  }
}

if (isAll) {
  for (const triple of ['aarch64-apple-darwin', 'x86_64-apple-darwin']) {
    releaseMacTarget(triple);
  }
  if (github) {
    run('bash', ['scripts/ci-notarize-dmg.sh', 'bundle'], buildEnv);
    process.exit(0);
  }
  if (hasBin('cargo-xwin') && hasBin('makensis')) {
    console.log('==> Detected cargo-xwin + makensis; cross-building windows-x64 NSIS...');
    run(
      process.execPath,
      [
        path.join(ROOT_DIR, 'scripts', 'stage-sidecar-bins.mjs'),
        '--target',
        'x86_64-pc-windows-msvc',
      ],
      buildEnv,
    );
    run(
      process.execPath,
      [path.join(ROOT_DIR, 'scripts', 'stage-windows-git-runtime.mjs')],
      buildEnv,
    );
    run(
      TAURI_BIN,
      [
        'build',
        '--runner',
        'cargo-xwin',
        '--target',
        'x86_64-pc-windows-msvc',
        '--bundles',
        'nsis',
        '-c',
        'src-tauri/tauri.sidecar.conf.json',
        '-c',
        'src-tauri/tauri.win-runtime.conf.json',
      ],
      buildEnv,
    );
  } else {
    console.warn(
      '==> [Windows Skip] 未检测到 cargo-xwin + makensis，已跳过本机交叉打包 Windows 安装包。',
    );
  }
  run(
    process.execPath,
    [path.join(ROOT_DIR, 'scripts', 'build-linux-packages.mjs'), '--if-docker-ready'],
    buildEnv,
  );
} else {
  releaseMacTarget(isUniversal ? 'universal-apple-darwin' : null);
}

const websiteSync = path.join(ROOT_DIR, 'official-website', 'sync-releases.mjs');
if (fs.existsSync(websiteSync)) {
  console.log(
    '==> Found official-website/; syncing notarized artifacts to official-website/downloads/...',
  );
  run(process.execPath, [websiteSync]);
}
