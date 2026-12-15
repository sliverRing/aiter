import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  buildDockerContainerScript,
  parseBuildLinuxArgs,
  writeBundleChecksums,
} from './build-linux-packages.mjs';
import { compareDirectories } from './gen-contracts.mjs';
import { resolveTargetDir, SIDECARS } from './stage-sidecar-bins.mjs';
import { stageRuntimeArchive, verifySha256 } from './stage-windows-git-runtime.mjs';
import { formatLiveSummary } from './verify-live-app.mjs';
import { verifyFullRelease } from './verify-release.mjs';

function makeFullReleaseCandidate() {
  const context = { tag: 'v0.0.2', commit: '1'.repeat(40), releaseId: '12' };
  const release = { draft: true, tag_name: context.tag, id: 12, assets: [] };
  const proofs = {};
  const sums = [];

  for (const [index, arch] of ['aarch64', 'x64'].entries()) {
    const sha256 = String(index + 2).repeat(64);
    const archiveSha256 = String(index + 4).repeat(64);
    const name = `Aiter_0.0.2_${arch}.dmg`;
    const archive = `Aiter_${arch}.app.tar.gz`;
    proofs[arch] = {
      arch,
      tag: context.tag,
      commit: context.commit,
      release: context.releaseId,
      name,
      sha256,
      archive,
      archiveSha256,
      appCdHash: 'a'.repeat(40),
      notarizationId: '00000000-0000-0000-0000-000000000001',
    };
    for (const [filename, hash] of [
      [name, sha256],
      [archive, archiveSha256],
    ]) {
      release.assets.push({ name: filename, state: 'uploaded', digest: `sha256:${hash}` });
      sums.push(`${hash}  ${filename}`);
    }
  }

  for (const [index, filename] of [
    'Aiter_0.0.2_x64-setup.exe',
    'Aiter_0.0.2_amd64.deb',
    'Aiter_0.0.2_amd64.AppImage',
  ].entries()) {
    const hash = String(index + 6).repeat(64);
    release.assets.push({ name: filename, state: 'uploaded', digest: `sha256:${hash}` });
    sums.push(`${hash}  ${filename}`);
  }

  const sumsText = () => sums.join('\n');
  const syncManifestDigest = () => {
    const existing = release.assets.find((item) => item.name === 'SHA256SUMS.txt');
    const digest = `sha256:${createHash('sha256').update(sumsText()).digest('hex')}`;
    if (existing) {
      existing.digest = digest;
    } else {
      release.assets.push({ name: 'SHA256SUMS.txt', state: 'uploaded', digest });
    }
  };
  syncManifestDigest();

  return {
    context,
    release,
    proofs,
    sums,
    syncManifestDigest,
    check: () => verifyFullRelease(release, proofs, sumsText(), context),
  };
}

test('ARCH-03: accepts complete 7-artifact release and rejects missing/stale/tampered assets', () => {
  makeFullReleaseCandidate().check();

  const cases = [
    [
      'missing Windows NSIS installer',
      (c) => {
        c.release.assets = c.release.assets.filter((a) => !a.name.endsWith('.exe'));
        c.sums.splice(
          c.sums.findIndex((l) => l.endsWith('.exe')),
          1,
        );
        c.syncManifestDigest();
      },
    ],
    [
      'missing Linux DEB package',
      (c) => {
        c.release.assets = c.release.assets.filter((a) => !a.name.endsWith('.deb'));
        c.sums.splice(
          c.sums.findIndex((l) => l.endsWith('.deb')),
          1,
        );
        c.syncManifestDigest();
      },
    ],
    [
      'missing Linux AppImage',
      (c) => {
        c.release.assets = c.release.assets.filter((a) => !a.name.endsWith('.AppImage'));
        c.sums.splice(
          c.sums.findIndex((l) => l.endsWith('.AppImage')),
          1,
        );
        c.syncManifestDigest();
      },
    ],
    [
      'stale version Windows installer',
      (c) => {
        const asset = c.release.assets.find((a) => a.name.endsWith('.exe'));
        asset.name = 'Aiter_0.0.1_x64-setup.exe';
        const idx = c.sums.findIndex((l) => l.endsWith('.exe'));
        c.sums[idx] = c.sums[idx].replace('0.0.2', '0.0.1');
        c.syncManifestDigest();
      },
    ],
    [
      'tampered Linux asset digest',
      (c) => {
        const asset = c.release.assets.find((a) => a.name.endsWith('.AppImage'));
        asset.digest = `sha256:${'f'.repeat(64)}`;
      },
    ],
    [
      'duplicate checksum line',
      (c) => {
        c.sums.push(c.sums[4]);
        c.syncManifestDigest();
      },
    ],
    [
      'extra unexpected release asset',
      (c) => {
        c.release.assets.push({
          name: 'Aiter_0.0.1_amd64.deb',
          state: 'uploaded',
          digest: `sha256:${'e'.repeat(64)}`,
        });
      },
    ],
  ];

  for (const [, mutate] of cases) {
    const candidate = makeFullReleaseCandidate();
    mutate(candidate);
    assert.throws(candidate.check);
  }

  const workflow = fs.readFileSync(path.resolve('.github/workflows/release.yml'), 'utf8');
  assert.doesNotMatch(workflow, /secrets\.APPLE_|label: macos-/);
  assert.match(workflow, /Mac-Bundle-SHA256/);
  assert.match(workflow, /sha256sum --check/);
  assert.match(workflow, /scripts\/verify-release\.mjs/);
  assert.doesNotMatch(workflow, /if-no-files-found:\s*ignore\b/);
});

test('ARCH-04 & ARCH-05: Linux sidecars reuse stage-sidecar-bins and strict AppImage+DEB checks fail if incomplete', () => {
  assert.deepEqual(SIDECARS, ['aiter-mcp', 'aiter-ctl', 'aiter-kvm']);
  assert.equal(
    resolveTargetDir({ CARGO_TARGET_DIR: '/tmp/aiter-linux-target' }, '/repo', '/repo/src-tauri'),
    path.resolve('/repo', '/tmp/aiter-linux-target'),
  );
  assert.equal(
    resolveTargetDir({}, '/repo', '/repo/src-tauri'),
    path.join('/repo/src-tauri', 'target'),
  );

  const script = buildDockerContainerScript({
    spec: { triple: 'x86_64-unknown-linux-gnu' },
    uid: 1000,
    gid: 1000,
    bundleArg: parseBuildLinuxArgs(['--verify']).bundleArg,
  });
  assert.match(script, /node scripts\/stage-sidecar-bins\.mjs --target x86_64-unknown-linux-gnu/);
  assert.match(script, /aiter-kvm-x86_64-unknown-linux-gnu/);
  assert.doesNotMatch(script, /AppImage bundling skipped/);

  const tmpBundle = fs.mkdtempSync(path.join(os.tmpdir(), 'aiter-linux-bundle-'));
  try {
    const debDir = path.join(tmpBundle, 'deb');
    const appImageDir = path.join(tmpBundle, 'appimage');
    fs.mkdirSync(debDir, { recursive: true });
    fs.writeFileSync(path.join(debDir, 'Aiter_0.0.2_amd64.deb'), 'deb-bytes');

    assert.throws(
      () => writeBundleChecksums(tmpBundle),
      /Missing required Linux bundle artifact\(s\): appimage/,
    );

    const debOnly = writeBundleChecksums(tmpBundle, parseBuildLinuxArgs(['--deb-only']));
    assert.equal(debOnly.length, 1);

    fs.mkdirSync(appImageDir, { recursive: true });
    fs.writeFileSync(path.join(appImageDir, 'Aiter_0.0.2_amd64.AppImage'), 'appimage-bytes');
    const both = writeBundleChecksums(tmpBundle, parseBuildLinuxArgs(['--verify']));
    assert.equal(both.length, 2);
  } finally {
    fs.rmSync(tmpBundle, { recursive: true, force: true });
  }
});

test('ARCH-06 & ARCH-07: live verifier never runs pkill and accurately distinguishes PASS vs SKIP', () => {
  const src = fs.readFileSync(path.resolve('scripts/verify-live-app.mjs'), 'utf8');
  assert.doesNotMatch(src, /pkill/);
  assert.match(src, /--check-accessibility/);

  const linuxSummary = formatLiveSummary(
    [
      { id: '1/4', name: 'Rust live_workbench_e2e', status: 'PASS', detail: 'passed' },
      { id: '2/4', name: 'macOS codesign', status: 'SKIP', detail: 'macOS-only' },
      { id: '3/4', name: 'MCP stdio', status: 'SKIP', detail: 'not built' },
      { id: '4/4', name: 'App launch', status: 'SKIP', detail: 'macOS-only' },
    ],
    'linux',
  );
  assert.match(linuxSummary, /1\/4 PASSED, 3 SKIPPED/);
  assert.doesNotMatch(linuxSummary, /All 4 real-machine live verification stages PASSED/);

  const macSummary = formatLiveSummary(
    [
      { id: '1/4', name: 'Rust live_workbench_e2e', status: 'PASS', detail: 'passed' },
      { id: '2/4', name: 'macOS codesign', status: 'PASS', detail: 'verified' },
      { id: '3/4', name: 'MCP stdio', status: 'PASS', detail: 'passed' },
      { id: '4/4', name: 'App launch', status: 'PASS', detail: 'passed' },
    ],
    'darwin',
  );
  assert.match(macSummary, /All 4 real-machine live verification stages PASSED\./);
});

test('ARCH-08: compareDirectories ignores CRLF vs LF differences while catching content diffs', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiter-contracts-crlf-'));
  try {
    const expectedDir = path.join(tmpDir, 'expected');
    const actualDir = path.join(tmpDir, 'actual');
    fs.mkdirSync(expectedDir, { recursive: true });
    fs.mkdirSync(actualDir, { recursive: true });

    fs.writeFileSync(
      path.join(expectedDir, 'Demo.ts'),
      'export interface Demo {\n  ok: boolean;\n}\n',
    );
    fs.writeFileSync(
      path.join(actualDir, 'Demo.ts'),
      'export interface Demo {\r\n  ok: boolean;\r\n}\r\n',
    );
    assert.deepEqual(compareDirectories(expectedDir, actualDir), []);

    fs.writeFileSync(
      path.join(actualDir, 'Demo.ts'),
      'export interface Demo {\r\n  ok: string;\r\n}\r\n',
    );
    assert.deepEqual(compareDirectories(expectedDir, actualDir), [
      'Out-of-sync contract content: Demo.ts',
    ]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('UI-05: 0.x tags resolve to preview channel and render preview badge cleanly', async (t) => {
  const syncScript = path.resolve('official-website/sync-changelog.mjs');
  if (!fs.existsSync(syncScript)) {
    t.skip('official-website/ is local-only and absent in CI checkout');
    return;
  }
  const { renderStaticFallbackBlock, resolveReleaseChannel } = await import(
    pathToFileURL(syncScript).href
  );

  assert.equal(resolveReleaseChannel('v0.0.2'), 'preview');
  assert.equal(resolveReleaseChannel('v0.9.5'), 'preview');
  assert.equal(resolveReleaseChannel('v1.0.0-rc.1'), 'preview');
  assert.equal(resolveReleaseChannel('v1.0.0'), 'stable');
  assert.equal(resolveReleaseChannel('v0.0.2', 'stable'), 'stable');
  assert.throws(() => resolveReleaseChannel('v0.0.2', 'nightly'));

  const previewHtml = renderStaticFallbackBlock({
    version: '0.0.2',
    date: '2026-12-01',
    channel: 'preview',
    'zh-CN': { title: 'v0.0.2 公开预览版', summary: '测试摘要' },
  });
  assert.match(previewHtml, /cl-badge preview">预览版</);
  assert.doesNotMatch(previewHtml, /is-stable/);

  const stableHtml = renderStaticFallbackBlock({
    version: '1.0.0',
    date: '2026-12-15',
    channel: 'stable',
    'zh-CN': { title: 'v1.0.0 正式版', summary: '正式摘要' },
  });
  assert.match(stableHtml, /is-stable/);
  assert.match(stableHtml, /cl-badge stable">正式版</);
});

test('Windows PortableGit runtime staging enforces SHA-256 and wires CI/NSIS configs', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiter-win-rt-stage-'));
  try {
    const srcArchive = path.join(tmpDir, 'PortableGit.7z.exe');
    const payload = Buffer.from('mock-portable-git-sfx-bytes');
    fs.writeFileSync(srcArchive, payload);
    const digest = createHash('sha256').update(payload).digest('hex');

    assert.throws(() => verifySha256(srcArchive, '0'.repeat(64)), /SHA-256 mismatch/);

    const destDir = path.join(tmpDir, 'out');
    const staged = stageRuntimeArchive({
      sourceFile: srcArchive,
      destDir,
      expectedSha256: digest,
    });
    assert.equal(staged.sha256, digest);
    assert.equal(fs.existsSync(path.join(destDir, 'PortableGit-sfx.exe')), true);
    const manifest = JSON.parse(fs.readFileSync(path.join(destDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.entryBash, 'bin\\bash.exe');
    assert.equal(manifest.entryGit, 'cmd\\git.exe');
    const notice = fs.readFileSync(path.join(destDir, 'NOTICE-PortableGit.txt'), 'utf8');
    assert.match(notice, /GNU General Public License/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const winConf = JSON.parse(
    fs.readFileSync(path.resolve('src-tauri/tauri.win-runtime.conf.json'), 'utf8'),
  );
  assert.equal(winConf.bundle.windows.nsis.installerHooks, 'windows/hooks.nsh');
  const ciYml = fs.readFileSync(path.resolve('.github/workflows/ci.yml'), 'utf8');
  assert.match(ciYml, /stage-windows-git-runtime\.mjs/);
  assert.match(ciYml, /tauri\.win-runtime\.conf\.json/);
  const releaseYml = fs.readFileSync(path.resolve('.github/workflows/release.yml'), 'utf8');
  assert.match(releaseYml, /stage-windows-git-runtime\.mjs/);
  assert.match(releaseYml, /tauri\.win-runtime\.conf\.json/);

  const hooksNsh = fs.readFileSync(path.resolve('src-tauri/windows/hooks.nsh'), 'utf8');
  const install = hooksNsh.slice(hooksNsh.indexOf('aiter_rt_check_sfx:'));
  const ready = install.indexOf('FileOpen $3 "$R1\\.ready"');
  assert.ok(ready > 0 && ready < install.indexOf('Rename "$R1" "$R0"'));
  const checks = install.slice(0, ready);
  for (const command of [
    '--command=post-install.bat',
    'bash.exe" --version',
    'git.exe" --version',
  ]) {
    const start = checks.indexOf(command);
    assert.ok(start >= 0, command);
    assert.match(
      checks.slice(start + command.length),
      /^'\s+Pop \$0\s+(?:SetOutPath "\$INSTDIR"\s+)?StrCmp \$0 "0" 0 aiter_rt_rollback/,
    );
  }
  assert.match(hooksNsh, /active-git-runtime\.json/);
  assert.match(hooksNsh, /-gm2/);
  assert.match(hooksNsh, /ClearErrors/);
  assert.match(hooksNsh, /NSIS_HOOK_POSTUNINSTALL/);
  assert.doesNotMatch(hooksNsh, /NSIS_HOOK_PREUNINSTALL/);
});

test('WIN-PKG-01: verify-all invokes JS CLIs via process.execPath instead of .bin shims', () => {
  const verifyAll = fs.readFileSync(path.resolve('scripts/verify-all.mjs'), 'utf8');
  assert.doesNotMatch(verifyAll, /\.bin/);
  assert.match(verifyAll, /process\.execPath/);
  for (const rel of [
    ['node_modules', 'typescript', 'bin', 'tsc'],
    ['node_modules', '@biomejs', 'biome', 'bin', 'biome'],
    ['node_modules', 'vitest', 'vitest.mjs'],
    ['node_modules', 'vite', 'bin', 'vite.js'],
    ['node_modules', '@playwright', 'test', 'cli.js'],
  ]) {
    assert.equal(fs.existsSync(path.resolve(...rel)), true);
  }
});

test('WIN-PKG-03 & WIN-LINK-04: cross-platform contract scripts, SFX retention, and NSIS firewall rules', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
  assert.equal(pkg.scripts['types:gen'], 'node scripts/gen-contracts.mjs --generate');
  assert.equal(pkg.scripts['types:verify'], 'node scripts/gen-contracts.mjs --verify');
  assert.doesNotMatch(pkg.scripts['types:gen'], /rm -rf/);
  assert.doesNotMatch(pkg.scripts['types:verify'], /TS_RS_EXPORT_DIR=/);

  const hooksNsh = fs.readFileSync(path.resolve('src-tauri/windows/hooks.nsh'), 'utf8');
  assert.doesNotMatch(hooksNsh, /Delete "\$R2"/);
  assert.match(hooksNsh, /-gm2/);
  const commands = hooksNsh.split('\n').filter((line) => line.includes('advfirewall firewall'));
  assert.equal(commands.length, 3);
  assert.equal(commands.filter((cmd) => cmd.includes('delete rule')).length, 2);
  for (const cmd of commands) {
    assert.ok(cmd.includes('name="Aiter Peer Link"'));
    assert.ok(cmd.includes('program="$INSTDIR\\aiter.exe"'));
    assert.match(cmd, /dir=in/);
    assert.match(cmd, /protocol=UDP/);
    assert.match(
      hooksNsh.slice(hooksNsh.indexOf(cmd) + cmd.length),
      /^\s+Pop \$0\s+(StrCmp \$0 "0"|\$\{If\} \$0 != "0")/,
    );
  }
  assert.match(hooksNsh, /add rule [^\n]+\n\s+Pop \$0\s+StrCmp \$0 "0" aiter_fw_configured/);
  assert.match(hooksNsh, /FileOpen \$3 "\$INSTDIR\\peer-link-firewall.failed" w/);
  assert.match(hooksNsh, /aiter_fw_configured:[^!]+Delete "\$INSTDIR\\peer-link-firewall.failed"/);
});

test('ARCH-02: website release sync rejects stale old-version binaries and frontend trusts verified manifest', async (t) => {
  const syncPath = path.resolve('official-website/sync-releases.mjs');
  const changelogSyncPath = path.resolve('official-website/sync-changelog.mjs');
  const dlPath = path.resolve('official-website/scripts/downloads.js');
  if (!fs.existsSync(syncPath) || !fs.existsSync(changelogSyncPath) || !fs.existsSync(dlPath)) {
    t.skip('official-website/ is local-only and absent in CI checkout');
    return;
  }
  const { syncReleaseArtifacts } = await import(pathToFileURL(syncPath).href);
  const { syncManifestVersion } = await import(pathToFileURL(changelogSyncPath).href);
  const { verifyArtifactExists } = await import(pathToFileURL(dlPath).href);

  assert.equal(await verifyArtifactExists('./downloads/Aiter-linux-x64.deb', false), false);
  assert.equal(await verifyArtifactExists('./downloads/Aiter-linux-x64.deb', true), true);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aiter-arch02-'));
  try {
    const websiteDir = path.join(tmpRoot, 'website');
    const downloadsDir = path.join(websiteDir, 'downloads');
    const candidateDir = path.join(tmpRoot, 'candidates');
    fs.mkdirSync(downloadsDir, { recursive: true });
    fs.mkdirSync(candidateDir, { recursive: true });

    // Sample 1: bumping manifest to 0.0.2 invalidates 0.0.1 entries & prunes stale binary -> 0/5
    const staleDeb = path.join(downloadsDir, 'Aiter-linux-x64.deb');
    const staleSha = createHash('sha256').update('stale-0.0.1-deb-bytes').digest('hex');
    fs.writeFileSync(staleDeb, 'stale-0.0.1-deb-bytes');
    const manifestPath = path.join(downloadsDir, 'manifest.json');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        version: '0.0.1',
        artifacts: {
          'linux-deb': {
            available: true,
            file: 'Aiter-linux-x64.deb',
            size: '1.0 MB',
            sha256: staleSha,
          },
        },
      }),
    );

    syncManifestVersion(manifestPath, '0.0.2');
    const invalidated = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(invalidated.version, '0.0.2');
    assert.equal(invalidated.artifacts['linux-deb'].available, false);
    assert.equal(invalidated.artifacts['linux-deb'].sha256, null);

    const pruned = syncReleaseArtifacts({
      version: '0.0.2',
      websiteDir,
      rootDir: tmpRoot,
      customDir: candidateDir,
      skipStapler: true,
    });
    assert.equal(pruned.readyCount, 0);
    assert.equal(fs.existsSync(staleDeb), false);
    assert.equal(pruned.manifest.artifacts['linux-deb'].available, false);

    // Sample 2: old 0.0.1 binary placed in custom candidateDir is ignored when targeting 0.0.2
    fs.writeFileSync(path.join(candidateDir, 'Aiter_0.0.1_amd64.deb'), 'stale-candidate');
    const emptyRes = syncReleaseArtifacts({
      version: '0.0.2',
      websiteDir,
      rootDir: tmpRoot,
      customDir: candidateDir,
      skipStapler: true,
    });
    assert.equal(emptyRes.readyCount, 0);

    // Sample 3: matching 0.0.2 candidate verified against SHA256SUMS.txt -> 1/5
    const goodPayload = 'valid-0.0.2-deb-bytes';
    const goodSha = createHash('sha256').update(goodPayload).digest('hex');
    fs.writeFileSync(path.join(candidateDir, 'Aiter_0.0.2_amd64.deb'), goodPayload);
    fs.writeFileSync(
      path.join(candidateDir, 'SHA256SUMS.txt'),
      `${goodSha}  Aiter_0.0.2_amd64.deb\n`,
    );
    const validRes = syncReleaseArtifacts({
      version: '0.0.2',
      websiteDir,
      rootDir: tmpRoot,
      customDir: candidateDir,
      skipStapler: true,
    });
    assert.equal(validRes.readyCount, 1);
    assert.equal(validRes.manifest.artifacts['linux-deb'].available, true);
    assert.equal(validRes.manifest.artifacts['linux-deb'].sha256, goodSha);

    // Sample 4: same-version rerun preserves matching artifact, whereas tampering prunes it
    const rerunRes = syncReleaseArtifacts({
      version: '0.0.2',
      websiteDir,
      rootDir: tmpRoot,
      customDir: path.join(tmpRoot, 'empty-rerun'),
      skipStapler: true,
    });
    assert.equal(rerunRes.readyCount, 1);

    fs.writeFileSync(path.join(downloadsDir, 'Aiter-linux-x64.deb'), 'tampered-bytes');
    const tamperedRes = syncReleaseArtifacts({
      version: '0.0.2',
      websiteDir,
      rootDir: tmpRoot,
      customDir: path.join(tmpRoot, 'empty-rerun'),
      skipStapler: true,
    });
    assert.equal(tamperedRes.readyCount, 0);
    assert.equal(tamperedRes.manifest.artifacts['linux-deb'].available, false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Windows desktop workbench results require matching workstation builds and x64 hardware', async () => {
  const { desktopTarget } = await import('./windows-workbench-target.mjs');
  const host = (build, type = 1) => ({
    ProductType: type,
    Version: `10.0.${build}`,
    BuildNumber: String(build),
  });
  assert.equal(desktopTarget(host(19045), 'AMD64'), 'win10-x64');
  assert.equal(desktopTarget(host(22000), 'AMD64'), 'win11-x64');
  assert.equal(desktopTarget(host(26100), 'AMD64'), 'win11-x64');
  for (const type of [2, 3]) assert.throws(() => desktopTarget(host(26100, type), 'AMD64'));
  assert.throws(() => desktopTarget(host(26100), 'ARM64'));
  assert.throws(() => desktopTarget(host(9600), 'AMD64'));
});

test('desktop verification cannot fall through to installer mode', async () => {
  const { verificationMode } = await import('./windows-workbench-target.mjs');
  const env = {
    GITHUB_ACTIONS: 'true',
    AITER_RUNNER_ENVIRONMENT: 'github-hosted',
    RUNNER_OS: 'Windows',
    RUNNER_TEMP: 'D:/tmp',
  };
  const args = ['--desktop', 'win11-x64', 'D:/Aiter/aiter.exe', 'a'.repeat(64)];
  assert.equal(verificationMode(args, {}).mode, 'desktop');
  assert.equal(verificationMode([], env).mode, 'hosted');
  assert.throws(() => verificationMode([], {}));
  assert.throws(() => verificationMode([], { ...env, AITER_RUNNER_ENVIRONMENT: 'self-hosted' }));
  assert.throws(() => verificationMode(args.slice(0, 3), env));
  assert.throws(() => verificationMode([...args, 'extra'], env));
});

test('WebView2 test policy is limited to the installed app on an elevated hosted runner', async () => {
  const { configureWebViewTest } = await import('./windows-workbench-target.mjs');
  const calls = [];
  let current = '';
  const exec = (program, args) => {
    assert.equal(program, 'reg.exe');
    calls.push(args);
    if (args[0] === 'add') current = args.at(-1);
    if (args[0] === 'query') return `aiter.exe REG_SZ   ${current}\r\n`;
  };
  for (const [mode, elevated] of [
    ['desktop', true],
    ['desktop', false],
    ['hosted', false],
  ]) {
    assert.match(configureWebViewTest({ mode }, elevated, 18320, exec).args, /127\.0\.0\.1/);
  }
  assert.equal(calls.length, 0);
  const policy = configureWebViewTest({ mode: 'hosted' }, true, 18320, exec);
  assert(!calls[0].includes('/f'));
  assert.match(current, /--remote-debugging-port=18320$/);
  policy.cleanup();
  assert.deepEqual(
    calls.map((args) => args[0]),
    ['add', 'query', 'delete'],
  );
  for (const args of calls) assert.deepEqual(args.slice(2, 4), ['/v', 'aiter.exe']);
  current = 'changed';
  assert.throws(() => policy.cleanup());
  assert.equal(calls.at(-1)[0], 'query');
});
