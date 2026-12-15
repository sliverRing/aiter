import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TAURI_CLI_JS = path.join(ROOT_DIR, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');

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

function hasBin(name) {
  const probeCmd = process.platform === 'win32' ? 'where' : 'which';
  return spawnSync(probeCmd, [name], { stdio: 'ignore' }).status === 0;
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

function readVersion() {
  const conf = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'src-tauri', 'tauri.conf.json'), 'utf8'),
  );
  return conf.version ?? '0.0.4';
}

function signAndPackageMacTarget({ triple, version, skipDmg, packExistingOnly, identity }) {
  const targetSubdir = triple ? path.join(triple, 'release') : 'release';
  const bundleRoot = path.join(ROOT_DIR, 'src-tauri', 'target', targetSubdir, 'bundle');
  const appPath = path.join(bundleRoot, 'macos', 'Aiter.app');
  const mcpBinPath = path.join(appPath, 'Contents', 'MacOS', 'aiter-mcp');
  const ctlBinPath = path.join(appPath, 'Contents', 'MacOS', 'aiter-ctl');
  const kvmBinPath = path.join(appPath, 'Contents', 'MacOS', 'aiter-kvm');

  if (!packExistingOnly) {
    const stageArgs = [path.join(ROOT_DIR, 'scripts', 'stage-sidecar-bins.mjs')];
    if (triple === 'universal-apple-darwin') stageArgs.push('--universal');
    else if (triple) stageArgs.push('--target', triple);
    console.log(`==> Staging aiter-mcp & aiter-ctl sidecars (${triple ?? process.arch})...`);
    run(process.execPath, stageArgs);

    const tauriArgs = ['build', '--bundles', 'app', '-c', 'src-tauri/tauri.sidecar.conf.json'];
    if (triple) tauriArgs.push('--target', triple);
    console.log(`==> Building Aiter.app (${triple ?? process.arch})...`);
    run(process.execPath, [TAURI_CLI_JS, ...tauriArgs]);
  } else if (!fs.existsSync(appPath)) {
    console.error(`Missing existing app bundle at ${appPath}`);
    process.exit(1);
  }

  if (!fs.existsSync(mcpBinPath)) {
    console.error(`Missing required bundled MCP binary at ${mcpBinPath}`);
    process.exit(1);
  }
  if (!fs.existsSync(ctlBinPath)) {
    console.error(`Missing required bundled CTL binary at ${ctlBinPath}`);
    process.exit(1);
  }
  if (!fs.existsSync(kvmBinPath)) {
    console.error(`Missing required bundled KVM binary at ${kvmBinPath}`);
    process.exit(1);
  }

  const hardenedFlags = identity.startsWith('Developer ID Application:')
    ? ['--options', 'runtime', '--timestamp']
    : [];
  console.log(`==> Signing ${path.relative(ROOT_DIR, appPath)} with identity: ${identity}`);
  run('codesign', [
    '--force',
    ...hardenedFlags,
    '--sign',
    identity,
    '--identifier',
    'com.sliver.aiter.mcp',
    mcpBinPath,
  ]);
  if (fs.existsSync(ctlBinPath)) {
    run('codesign', [
      '--force',
      ...hardenedFlags,
      '--sign',
      identity,
      '--identifier',
      'com.sliver.aiter.ctl',
      ctlBinPath,
    ]);
  }
  if (fs.existsSync(kvmBinPath)) {
    run('codesign', [
      '--force',
      ...hardenedFlags,
      '--sign',
      identity,
      '--identifier',
      'com.sliver.aiter.kvm',
      kvmBinPath,
    ]);
  }
  run('codesign', [
    '--force',
    ...hardenedFlags,
    '--sign',
    identity,
    '--identifier',
    'com.sliver.aiter.desktop',
    appPath,
  ]);
  run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath]);

  const info = run('codesign', ['-dvvv', appPath], { capture: true });
  const summary = `${info.stdout ?? ''}${info.stderr ?? ''}`
    .split('\n')
    .filter((l) => /^(Identifier|Signature|TeamIdentifier|Authority|Format)=/.test(l))
    .join('\n');
  console.log(summary);

  let dmgPath = null;
  if (!skipDmg) {
    const archLabel =
      triple === 'universal-apple-darwin'
        ? 'universal'
        : (triple?.startsWith('x86_64') ?? process.arch !== 'arm64')
          ? 'x64'
          : 'aarch64';
    const dmgDir = path.join(bundleRoot, 'dmg');
    const stageDir = path.join(dmgDir, '.dmg-stage');
    dmgPath = path.join(dmgDir, `Aiter_${version}_${archLabel}.dmg`);

    fs.rmSync(stageDir, { recursive: true, force: true });
    fs.mkdirSync(stageDir, { recursive: true });
    run('cp', ['-R', appPath, path.join(stageDir, 'Aiter.app')]);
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
    if (identity !== '-') {
      run('codesign', [
        '--force',
        ...(identity.startsWith('Developer ID Application:') ? ['--timestamp'] : []),
        '--sign',
        identity,
        '--identifier',
        'com.sliver.aiter.dmg',
        dmgPath,
      ]);
    }
  }
  return { appPath, dmgPath };
}

function buildNonMacHost({ explicitTarget }) {
  const stageArgs = [path.join(ROOT_DIR, 'scripts', 'stage-sidecar-bins.mjs')];
  if (explicitTarget) stageArgs.push('--target', explicitTarget);
  console.log(`==> Staging sidecars for ${process.platform}/${process.arch}...`);
  run(process.execPath, stageArgs);

  const bundles = process.platform === 'win32' ? 'nsis' : 'deb,appimage';
  const tauriArgs = ['build', '--bundles', bundles, '-c', 'src-tauri/tauri.sidecar.conf.json'];
  if (process.platform === 'win32') {
    run(process.execPath, [path.join(ROOT_DIR, 'scripts', 'stage-windows-git-runtime.mjs')]);
    tauriArgs.push('-c', 'src-tauri/tauri.win-runtime.conf.json');
  }
  if (explicitTarget) tauriArgs.push('--target', explicitTarget);
  console.log(`==> Building ${process.platform}/${process.arch} installer (${bundles})...`);
  run(process.execPath, [TAURI_CLI_JS, ...tauriArgs]);
}

const rawArgs = process.argv.slice(2);
const argSet = new Set(rawArgs);
const isAll = argSet.has('--all');
const isUniversal = argSet.has('--universal');
const packExistingOnly = argSet.has('--pack-existing');
const skipDmg = argSet.has('--no-dmg');
if (argSet.has('--sync-website')) {
  console.error(
    'Refusing --sync-website in build-macos-app.mjs (unnotarized DMGs). Run `pnpm release:all` to notarize & sync official-website/downloads/.',
  );
  process.exit(1);
}
const targetIdx = rawArgs.indexOf('--target');
const explicitTarget = targetIdx >= 0 ? (rawArgs[targetIdx + 1] ?? null) : null;

const version = readVersion();

if (process.platform !== 'darwin') {
  buildNonMacHost({ explicitTarget });
} else {
  const identity = resolveSigningIdentity();
  if (isAll) {
    const hostTriple = process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
    for (const triple of ['aarch64-apple-darwin', 'x86_64-apple-darwin']) {
      const built = signAndPackageMacTarget({
        triple,
        version,
        skipDmg,
        packExistingOnly,
        identity,
      });
      if (triple === hostTriple) {
        const defaultMacosDir = path.join(
          ROOT_DIR,
          'src-tauri',
          'target',
          'release',
          'bundle',
          'macos',
        );
        fs.mkdirSync(defaultMacosDir, { recursive: true });
        fs.rmSync(path.join(defaultMacosDir, 'Aiter.app'), { recursive: true, force: true });
        run('cp', ['-R', built.appPath, path.join(defaultMacosDir, 'Aiter.app')]);
        if (built.dmgPath) {
          const defaultDmgDir = path.join(
            ROOT_DIR,
            'src-tauri',
            'target',
            'release',
            'bundle',
            'dmg',
          );
          fs.mkdirSync(defaultDmgDir, { recursive: true });
          fs.copyFileSync(built.dmgPath, path.join(defaultDmgDir, path.basename(built.dmgPath)));
        }
      }
    }
    if (hasBin('cargo-xwin') && hasBin('makensis')) {
      console.log('==> Detected cargo-xwin + makensis; cross-building windows-x64 NSIS...');
      run(process.execPath, [
        path.join(ROOT_DIR, 'scripts', 'stage-sidecar-bins.mjs'),
        '--target',
        'x86_64-pc-windows-msvc',
      ]);
      run(process.execPath, [path.join(ROOT_DIR, 'scripts', 'stage-windows-git-runtime.mjs')]);
      run(process.execPath, [
        TAURI_CLI_JS,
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
      ]);
    } else {
      console.warn(
        '==> [Windows Skip] 未检测到 cargo-xwin + makensis，已跳过本机交叉打包 Windows 安装包。',
      );
    }
    run(process.execPath, [
      path.join(ROOT_DIR, 'scripts', 'build-linux-packages.mjs'),
      '--if-docker-ready',
    ]);
  } else {
    const triple = isUniversal
      ? 'universal-apple-darwin'
      : argSet.has('--x64')
        ? 'x86_64-apple-darwin'
        : argSet.has('--arm64')
          ? 'aarch64-apple-darwin'
          : explicitTarget;
    signAndPackageMacTarget({ triple, version, skipDmg, packExistingOnly, identity });
  }
}
