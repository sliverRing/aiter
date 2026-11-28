import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TAURI_DIR = path.join(ROOT_DIR, 'src-tauri');
const BIN_DIR = path.join(TAURI_DIR, 'binaries');
const SIDECARS = ['aiter-mcp', 'aiter-ctl', 'aiter-kvm'];

function run(cmd, args) {
  const res = spawnSync(cmd, args, { cwd: ROOT_DIR, stdio: 'inherit' });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

function detectHostTriple() {
  const res = spawnSync('rustc', ['-vV'], { cwd: ROOT_DIR, encoding: 'utf8' });
  if (res.status !== 0 || !res.stdout) {
    console.error('Failed to query rustc host target triple.');
    process.exit(1);
  }
  const match = res.stdout.match(/^host:\s*(\S+)/m);
  if (!match?.[1]) {
    console.error('Could not parse host triple from rustc -vV.');
    process.exit(1);
  }
  return match[1];
}

function buildForTarget(triple) {
  const cargoArgs = ['build', '--release', '--manifest-path', 'src-tauri/Cargo.toml'];
  if (triple) {
    cargoArgs.push('--target', triple);
  }
  for (const name of SIDECARS) {
    cargoArgs.push('--bin', name);
  }
  run('cargo', cargoArgs);
}

const rawArgs = process.argv.slice(2);
const isUniversal = rawArgs.includes('--universal');
const targetIdx = rawArgs.indexOf('--target');
const explicitTarget = targetIdx >= 0 ? rawArgs[targetIdx + 1] : null;

fs.mkdirSync(BIN_DIR, { recursive: true });

if (isUniversal) {
  const arches = ['aarch64-apple-darwin', 'x86_64-apple-darwin'];
  for (const arch of arches) {
    buildForTarget(arch);
  }
  for (const name of SIDECARS) {
    const armBin = path.join(TAURI_DIR, 'target', 'aarch64-apple-darwin', 'release', name);
    const x64Bin = path.join(TAURI_DIR, 'target', 'x86_64-apple-darwin', 'release', name);
    const uniOut = path.join(BIN_DIR, `${name}-universal-apple-darwin`);
    run('lipo', ['-create', '-output', uniOut, armBin, x64Bin]);
    fs.chmodSync(uniOut, 0o755);
    fs.copyFileSync(armBin, path.join(BIN_DIR, `${name}-aarch64-apple-darwin`));
    fs.copyFileSync(x64Bin, path.join(BIN_DIR, `${name}-x86_64-apple-darwin`));
  }
} else {
  const triple = explicitTarget || detectHostTriple();
  const exeExt = triple.includes('windows') ? '.exe' : '';
  buildForTarget(explicitTarget);
  const outBase = explicitTarget
    ? path.join(TAURI_DIR, 'target', explicitTarget, 'release')
    : path.join(TAURI_DIR, 'target', 'release');
  for (const name of SIDECARS) {
    const src = path.join(outBase, `${name}${exeExt}`);
    if (!fs.existsSync(src)) {
      console.error(`Missing compiled sidecar binary: ${src}`);
      process.exit(1);
    }
    const dest = path.join(BIN_DIR, `${name}-${triple}${exeExt}`);
    fs.copyFileSync(src, dest);
    if (!exeExt) {
      fs.chmodSync(dest, 0o755);
    }
  }
}
