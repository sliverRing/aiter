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
    ['e2e', new Set(['.ts'])],
    ['scripts', new Set(['.mjs', '.js', '.ts'])],
    ['official-website', new Set(['.html', '.css', '.js', '.mjs', '.md'])],
    ['src-tauri/src', new Set(['.rs'])],
    ['src-tauri/tauri.conf.json', null],
    ['src-tauri/Cargo.toml', null],
    ['src-tauri/capabilities', new Set(['.json'])],
    ['index.html', null],
    ['package.json', null],
    ['README.md', null],
    ['README.zh-CN.md', null],
    ['docs', new Set(['.md', '.svg'])],
    ['.github', new Set(['.yml', '.yaml', '.md'])],
  ];
  const brandViolations = [];
  const forbiddenCliViolations = [];
  for (const [target, exts] of targets) {
    for (const file of walkFiles(target, exts)) {
      const rel = path.relative(ROOT_DIR, file).replace(/\\/g, '/');
      if (
        rel === 'scripts/verify-all.mjs' ||
        rel.includes('/node_modules/') ||
        rel.includes('/dist/') ||
        rel.includes('/.quarantine/')
      ) {
        continue;
      }
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, idx) => {
        if (
          /gemini(?!(?:\/|\\{1,4})(?:antigravity|config(?:\/|\\{1,4})mcp_config\.json))/i.test(
            line,
          ) ||
          /\baider\b|cli-aider/i.test(line)
        ) {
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
    console.error('Forbidden integration check failed (unexpected gemini/aider references):');
    for (const v of forbiddenCliViolations) console.error(`  - ${v}`);
    process.exit(1);
  }
  console.log('[1/10] Brand & forbidden-CLI hygiene verified (zero aicli/gemini/aider leftovers).');
}

function matchesWindowPattern(pattern, label) {
  if (pattern === '*') return true;
  if (pattern.endsWith('*')) return label.startsWith(pattern.slice(0, -1));
  return pattern === label;
}

function checkStaticReleaseGates() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const tauriConf = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'src-tauri/tauri.conf.json'), 'utf8'),
  );
  const cargoToml = fs.readFileSync(path.join(ROOT_DIR, 'src-tauri/Cargo.toml'), 'utf8');
  const cargoVerMatch = cargoToml.match(/^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m);
  const appMeta = fs.readFileSync(path.join(ROOT_DIR, 'src/core/appMeta.ts'), 'utf8');
  const metaVerMatch = appMeta.match(/AITER_APP_VERSION\s*=\s*'([^']+)'/);
  const termProto = fs.readFileSync(
    path.join(ROOT_DIR, 'src/core/utils/terminalProtocol.ts'),
    'utf8',
  );
  const protoVerMatch = termProto.match(/appVersion\.trim\(\)\s*\|\|\s*'([^']+)'/);
  const versions = {
    'package.json': pkg.version,
    'src-tauri/tauri.conf.json': tauriConf.version,
    'src-tauri/Cargo.toml': cargoVerMatch?.[1] ?? '',
    'src/core/appMeta.ts': metaVerMatch?.[1] ?? '',
    'src/core/utils/terminalProtocol.ts': protoVerMatch?.[1] ?? '',
  };
  const websiteDir = path.join(ROOT_DIR, 'official-website');
  if (fs.existsSync(websiteDir)) {
    const changelogSyncScript = path.join(websiteDir, 'sync-changelog.mjs');
    const clRes = spawnSync(process.execPath, [changelogSyncScript, '--verify'], {
      cwd: ROOT_DIR,
      stdio: 'inherit',
    });
    if (clRes.status !== 0) {
      process.exit(clRes.status ?? 1);
    }
  }
  const distinct = new Set(Object.values(versions));
  if (distinct.size !== 1 || distinct.has('')) {
    console.error('Version SSOT mismatch detected:', versions);
    process.exit(1);
  }

  const capPatterns = [];
  for (const capFile of walkFiles('src-tauri/capabilities', new Set(['.json']))) {
    const cap = JSON.parse(fs.readFileSync(capFile, 'utf8'));
    if (Array.isArray(cap.windows)) capPatterns.push(...cap.windows);
  }
  const sampleLabels = new Set(
    (tauriConf.app?.windows ?? []).map((w) => w.label).concat(['quick-terminal']),
  );
  const winSources = [
    ...walkFiles('src-tauri/src/commands', new Set(['.rs'])),
    ...walkFiles('src-tauri/src/services/platform', new Set(['.rs'])),
    ...walkFiles('src-tauri/src/shell', new Set(['.rs'])),
  ];
  for (const rsFile of winSources) {
    const prodSrc = fs.readFileSync(rsFile, 'utf8').split('#[cfg(test)]')[0] ?? '';
    for (const m of prodSrc.matchAll(
      /format!\(\s*"((?:project|scratch|sftp|ssh|db|peek|quick)[a-z0-9-]*-)\{/g,
    )) {
      sampleLabels.add(`${m[1]}sample`);
    }
    for (const m of prodSrc.matchAll(
      /let\s+(?:mut\s+)?(?:\w+_)?label\s*=\s*format!\(\s*"([a-z][a-z0-9-]*-)\{/g,
    )) {
      sampleLabels.add(`${m[1]}sample`);
    }
  }
  for (const label of sampleLabels) {
    if (!capPatterns.some((pat) => matchesWindowPattern(pat, label))) {
      console.error(
        `Tauri capability coverage failed: window label "${label}" not matched by [${capPatterns.join(', ')}]`,
      );
      process.exit(1);
    }
  }

  const sidecarConf = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'src-tauri/tauri.sidecar.conf.json'), 'utf8'),
  );
  const extBins = sidecarConf.bundle?.externalBin ?? [];
  if (
    !extBins.includes('binaries/aiter-mcp') ||
    !extBins.includes('binaries/aiter-ctl') ||
    !extBins.includes('binaries/aiter-kvm')
  ) {
    console.error(
      'Sidecar packaging gate failed: externalBin missing aiter-mcp, aiter-ctl, or aiter-kvm',
    );
    process.exit(1);
  }
  const buildScript = fs.readFileSync(path.join(ROOT_DIR, 'scripts/build-macos-app.mjs'), 'utf8');
  const linuxBuildScript = fs.readFileSync(
    path.join(ROOT_DIR, 'scripts/build-linux-packages.mjs'),
    'utf8',
  );
  const stageSidecarScript = fs.readFileSync(
    path.join(ROOT_DIR, 'scripts/stage-sidecar-bins.mjs'),
    'utf8',
  );
  const releaseScript = fs.readFileSync(path.join(ROOT_DIR, 'scripts/release-macos.mjs'), 'utf8');
  if (
    !buildScript.includes('aiter-mcp') ||
    !buildScript.includes('aiter-ctl') ||
    !buildScript.includes("'runtime'") ||
    !stageSidecarScript.includes('aiter-kvm') ||
    !linuxBuildScript.includes('stage-sidecar-bins.mjs') ||
    !releaseScript.includes('aiter-mcp') ||
    !releaseScript.includes('aiter-ctl') ||
    !releaseScript.includes("'stapler'")
  ) {
    console.error(
      'Packaging script integrity gate failed: missing aiter-mcp/aiter-ctl/aiter-kvm/runtime/stapler guard',
    );
    process.exit(1);
  }
  console.log(
    `[1b/10] Version SSOT (${pkg.version}), capability coverage (${sampleLabels.size} window classes), & sidecar packaging verified.`,
  );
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

const NODE_BIN_ENTRIES = {
  tsc: ['node_modules', 'typescript', 'bin', 'tsc'],
  biome: ['node_modules', '@biomejs', 'biome', 'bin', 'biome'],
  vitest: ['node_modules', 'vitest', 'vitest.mjs'],
  vite: ['node_modules', 'vite', 'bin', 'vite.js'],
  playwright: ['node_modules', '@playwright', 'test', 'cli.js'],
};

function runNodeBin(label, name, args, extraEnv = {}) {
  const entry = path.join(ROOT_DIR, ...NODE_BIN_ENTRIES[name]);
  runStep(label, process.execPath, [entry, ...args], extraEnv);
}

const cargoManifest = ['--manifest-path', path.join(ROOT_DIR, 'src-tauri', 'Cargo.toml')];
const tmpContracts = path.join(ROOT_DIR, '.tmp-contracts');

checkBrandHygiene();
checkStaticReleaseGates();
runStep('[1b/10] Release & packaging script checks', process.execPath, [
  '--test',
  'scripts/verify-macos-release.test.mjs',
  'scripts/release-tooling.test.mjs',
]);

fs.rmSync(tmpContracts, { recursive: true, force: true });
runStep(
  '[2/10] Export Rust SSOT contracts',
  'cargo',
  ['test', ...cargoManifest, 'export_bindings', '--', '--nocapture'],
  { TS_RS_EXPORT_DIR: tmpContracts },
);
runStep('[2/10] Compare TS contracts', process.execPath, [
  path.join(ROOT_DIR, 'scripts', 'gen-contracts.mjs'),
  '--compare',
  tmpContracts,
]);
runStep('[3/10] i18n dictionary parity', process.execPath, [
  path.join(ROOT_DIR, 'scripts', 'check-i18n.mjs'),
]);
runStep('[4/10] Architecture boundaries', process.execPath, [
  path.join(ROOT_DIR, 'scripts', 'check-architecture.mjs'),
]);
runNodeBin('[5/10] TypeScript check', 'tsc', ['--noEmit']);
runNodeBin('[6/10] Biome lint & format', 'biome', ['check', '.']);
runNodeBin('[7/10] Frontend unit & DOM mount lifecycle tests', 'vitest', ['run']);
runNodeBin('[8/10] Production bundle & Rollup chunk-cycle gate', 'vite', ['build']);
runStep('[9/10] Rust fmt check', 'cargo', ['fmt', ...cargoManifest, '--check']);
runStep('[9/10] Rust clippy check', 'cargo', [
  'clippy',
  ...cargoManifest,
  '--all-targets',
  '--',
  '-D',
  'warnings',
]);
runStep('[9/10] Rust unit & integration tests', 'cargo', [
  'test',
  '--no-fail-fast',
  ...cargoManifest,
]);

if (process.platform === 'darwin' && !process.argv.includes('--skip-e2e')) {
  runNodeBin('[10/10] Real-viewport WebKit E2E UI & CLI compatibility tests', 'playwright', [
    'test',
  ]);
} else {
  console.log('[10/10] WebKit E2E skipped on this run.');
}

console.log(
  `\nSelected checks passed on ${process.platform}/${process.arch}. Installed-app tests are separate.`,
);
