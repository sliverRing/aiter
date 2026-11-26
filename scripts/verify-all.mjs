import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function walkFiles(target, exts) {
  const full = path.join(ROOT_DIR, target);
  if (!fs.existsSync(full)) return [];
  const stat = fs.statSync(full);
  if (stat.isFile()) return [full];
  const out = [];
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const p = path.join(full, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(path.relative(ROOT_DIR, p), exts));
    } else if (!exts || exts.has(path.extname(entry.name))) {
      out.push(p);
    }
  }
  return out;
}

function checkBrandHygiene() {
  const targets = [
    ['src', new Set(['.ts', '.tsx', '.css'])],
    ['src-tauri/src', new Set(['.rs'])],
    ['src-tauri/tauri.conf.json', null],
    ['src-tauri/Cargo.toml', null],
    ['src-tauri/capabilities', new Set(['.json'])],
    ['index.html', null],
    ['package.json', null],
  ];
  const brandViolations = [];
  const forbiddenCliViolations = [];
  for (const [target, exts] of targets) {
    for (const file of walkFiles(target, exts)) {
      const rel = path.relative(ROOT_DIR, file).replace(/\\/g, '/');
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, idx) => {
        if (/gemini/i.test(line)) {
          forbiddenCliViolations.push(`${rel}:${idx + 1}: ${line.trim()}`);
        }
        if (rel.startsWith('src/core/contracts/generated/')) return;
        if (!/aicli/i.test(line)) return;
        brandViolations.push(`${rel}:${idx + 1}: ${line.trim()}`);
      });
    }
  }
  if (brandViolations.length > 0) {
    console.error('Brand hygiene check failed (unexpected aicli leftovers):');
    for (const v of brandViolations) console.error(`  - ${v}`);
    process.exit(1);
  }
  if (forbiddenCliViolations.length > 0) {
    console.error('Forbidden integration check failed (unexpected gemini references):');
    for (const v of forbiddenCliViolations) console.error(`  - ${v}`);
    process.exit(1);
  }
  console.log('[1/8] Brand & forbidden-CLI hygiene verified (zero aicli/gemini leftovers).');
}

function runStep(label, cmd, args, extraEnv = {}) {
  console.log(`\n==> Running ${label}...`);
  const res = spawnSync(cmd, args, {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
  });
  if (res.status !== 0) {
    console.error(`\nFAILED at ${label} (exit ${res.status ?? 1}).`);
    process.exit(res.status ?? 1);
  }
}

const bin = (name) => path.join(ROOT_DIR, 'node_modules', '.bin', name);
const cargoManifest = ['--manifest-path', path.join(ROOT_DIR, 'src-tauri', 'Cargo.toml')];
const tmpContracts = path.join(ROOT_DIR, '.tmp-contracts');

checkBrandHygiene();

fs.rmSync(tmpContracts, { recursive: true, force: true });
runStep(
  '[2/8] Export Rust SSOT contracts',
  'cargo',
  ['test', ...cargoManifest, 'export_bindings', '--', '--nocapture'],
  { TS_RS_EXPORT_DIR: tmpContracts },
);
runStep('[2/8] Compare TS contracts', process.execPath, [
  path.join(ROOT_DIR, 'scripts', 'gen-contracts.mjs'),
  '--compare',
  tmpContracts,
]);
runStep('[3/8] i18n dictionary parity', process.execPath, [
  path.join(ROOT_DIR, 'scripts', 'check-i18n.mjs'),
]);
runStep('[4/8] Architecture boundaries', process.execPath, [
  path.join(ROOT_DIR, 'scripts', 'check-architecture.mjs'),
]);
runStep('[5/8] TypeScript check', bin('tsc'), ['--noEmit']);
runStep('[6/8] Biome lint & format', bin('biome'), ['check', '.']);
runStep('[7/8] Frontend unit & regression tests', bin('vitest'), ['run']);
runStep('[8/8] Rust fmt check', 'cargo', ['fmt', ...cargoManifest, '--check']);
runStep('[8/8] Rust clippy check', 'cargo', [
  'clippy',
  ...cargoManifest,
  '--all-targets',
  '--',
  '-D',
  'warnings',
]);
runStep('[8/8] Rust unit & integration tests', 'cargo', ['test', ...cargoManifest]);

console.log('\nAll 8 verification gates passed.');
