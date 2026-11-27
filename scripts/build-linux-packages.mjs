import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCKERFILE_DIR = path.join(ROOT_DIR, 'scripts', 'docker');
const DOCKERFILE_PATH = path.join(DOCKERFILE_DIR, 'Dockerfile.linux-builder');

const ARCH_MAP = {
  amd64: { platform: 'linux/amd64', triple: 'x86_64-unknown-linux-gnu' },
  arm64: { platform: 'linux/arm64', triple: 'aarch64-unknown-linux-gnu' },
};

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: ROOT_DIR,
    stdio: opts.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: opts.capture ? 'utf8' : undefined,
    timeout: opts.timeout,
    env: opts.env ?? process.env,
  });
  if (res.status !== 0 && !opts.allowFailure) {
    process.exit(res.status ?? 1);
  }
  return res;
}

function resolveDockerBin() {
  const explicit = process.env.AITER_DOCKER_BIN?.trim();
  if (explicit) {
    const res = spawnSync(explicit, ['--version'], { stdio: 'ignore', timeout: 4000 });
    return res.status === 0 ? explicit : null;
  }
  const candidates = [
    'docker',
    '/usr/local/bin/docker',
    '/opt/homebrew/bin/docker',
    '/Applications/Docker.app/Contents/Resources/bin/docker',
  ];
  for (const bin of candidates) {
    const res = spawnSync(bin, ['--version'], { stdio: 'ignore', timeout: 4000 });
    if (res.status === 0) return bin;
  }
  return null;
}

function writeBundleChecksums(bundleRoot) {
  for (const sub of ['deb', 'appimage']) {
    const dir = path.join(bundleRoot, sub);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (!/\.(deb|AppImage|appimage)$/.test(name)) continue;
      const fullPath = path.join(dir, name);
      const digest = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
      fs.writeFileSync(`${fullPath}.sha256`, `${digest}  ${name}\n`, 'utf8');
      console.log(`==> Linux artifact ready: ${path.relative(ROOT_DIR, fullPath)}`);
      console.log(`==> SHA256: ${digest}`);
    }
  }
}

function buildNativeLinux() {
  const probe = spawnSync('pkg-config', ['--exists', 'webkit2gtk-4.1'], { stdio: 'ignore' });
  if (probe.status !== 0) {
    console.error(
      'Missing Linux WebKitGTK headers. Install dependencies first:\n' +
        '  sudo apt-get update && sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf pkg-config xdg-utils',
    );
    process.exit(1);
  }
  run(process.execPath, [path.join(ROOT_DIR, 'scripts', 'stage-sidecar-bins.mjs')]);
  const tauriBin = path.join(ROOT_DIR, 'node_modules', '.bin', 'tauri');
  const tryAppImage = run(
    tauriBin,
    ['build', '--bundles', 'deb,appimage', '-c', 'src-tauri/tauri.sidecar.conf.json'],
    { allowFailure: true },
  );
  if (tryAppImage.status !== 0) {
    console.warn('==> AppImage bundler unavailable on this arch; falling back to .deb package...');
    run(tauriBin, ['build', '--bundles', 'deb', '-c', 'src-tauri/tauri.sidecar.conf.json']);
  }
  writeBundleChecksums(path.join(ROOT_DIR, 'src-tauri', 'target', 'release', 'bundle'));
}

function buildViaDocker(dockerBin, archKey) {
  const spec = ARCH_MAP[archKey];
  const imageTag = `aiter-linux-builder:ubuntu22.04-${archKey}`;
  console.log(`==> Preparing Ubuntu 22.04 builder image (${spec.platform})...`);
  run(dockerBin, [
    'build',
    '--platform',
    spec.platform,
    '-t',
    imageTag,
    '-f',
    DOCKERFILE_PATH,
    DOCKERFILE_DIR,
  ]);

  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  const gid = typeof process.getgid === 'function' ? process.getgid() : 1000;
  const containerScript = [
    'set -euo pipefail',
    'export CARGO_TARGET_DIR=/tmp/aiter-linux-target',
    `rustup target add ${spec.triple}`,
    'pnpm install --frozen-lockfile',
    `cargo build --release --manifest-path src-tauri/Cargo.toml --target ${spec.triple} --bin aiter-mcp --bin aiter-ctl`,
    'mkdir -p src-tauri/binaries',
    `cp "$CARGO_TARGET_DIR/${spec.triple}/release/aiter-mcp" "src-tauri/binaries/aiter-mcp-${spec.triple}"`,
    `cp "$CARGO_TARGET_DIR/${spec.triple}/release/aiter-ctl" "src-tauri/binaries/aiter-ctl-${spec.triple}"`,
    `chmod 755 "src-tauri/binaries/aiter-mcp-${spec.triple}" "src-tauri/binaries/aiter-ctl-${spec.triple}"`,
    `if ! ./node_modules/.bin/tauri build --target ${spec.triple} --bundles deb,appimage -c src-tauri/tauri.sidecar.conf.json; then`,
    '  echo "==> AppImage bundling skipped in container; building .deb package..."',
    `  ./node_modules/.bin/tauri build --target ${spec.triple} --bundles deb -c src-tauri/tauri.sidecar.conf.json`,
    'fi',
    `OUT_BUNDLE="/workspace/src-tauri/target/${spec.triple}/release/bundle"`,
    'rm -rf "$OUT_BUNDLE" && mkdir -p "$OUT_BUNDLE"',
    `cp -R "$CARGO_TARGET_DIR/${spec.triple}/release/bundle/." "$OUT_BUNDLE/"`,
    `chown -R ${uid}:${gid} "$OUT_BUNDLE" "src-tauri/binaries/aiter-mcp-${spec.triple}" "src-tauri/binaries/aiter-ctl-${spec.triple}"`,
    `[ -d /workspace/dist ] && chown -R ${uid}:${gid} /workspace/dist || true`,
  ].join('\n');

  console.log(`==> Building Ubuntu/Debian packages in Docker (${spec.triple})...`);
  run(dockerBin, [
    'run',
    '--rm',
    '--platform',
    spec.platform,
    '-v',
    `${ROOT_DIR}:/workspace`,
    '-v',
    `aiter-linux-node-modules-${archKey}:/workspace/node_modules`,
    '-v',
    'aiter-linux-pnpm-store:/root/.local/share/pnpm/store',
    '-v',
    'aiter-linux-cargo-registry:/usr/local/cargo/registry',
    '-v',
    'aiter-linux-cargo-git:/usr/local/cargo/git',
    '-v',
    `aiter-linux-target-${archKey}:/tmp/aiter-linux-target`,
    imageTag,
    'bash',
    '-lc',
    containerScript,
  ]);

  writeBundleChecksums(
    path.join(ROOT_DIR, 'src-tauri', 'target', spec.triple, 'release', 'bundle'),
  );
}

const rawArgs = process.argv.slice(2);
const optionalDocker = rawArgs.includes('--if-docker-ready');
const runVerify = rawArgs.includes('--verify');
const archIdx = rawArgs.indexOf('--arch');
const requestedArch = archIdx >= 0 ? rawArgs[archIdx + 1] : 'amd64';

if (runVerify) {
  run(process.execPath, [path.join(ROOT_DIR, 'scripts', 'verify-all.mjs')]);
}

if (process.platform === 'linux') {
  buildNativeLinux();
  process.exit(0);
}

const dockerBin = resolveDockerBin();
if (!dockerBin) {
  console.warn(
    '==> [Linux Skip] 未检测到 Docker CLI，已跳过 Ubuntu/Debian (.deb / .AppImage) 打包。\n' +
      '    如需在当前机器一键打出 Linux 安装包，请安装并启动 Docker Desktop 或 OrbStack 后重试。',
  );
  process.exit(optionalDocker ? 0 : 1);
}

const daemonProbe = spawnSync(dockerBin, ['info'], { stdio: 'ignore', timeout: 8000 });
if (daemonProbe.status !== 0) {
  console.warn(
    '==> [Linux Skip] 检测到已安装 Docker，但 Docker 守护进程未启动，已跳过 Ubuntu/Debian 打包。\n' +
      '    请先启动 Docker Desktop 或 OrbStack 后重新执行打包命令。',
  );
  process.exit(optionalDocker ? 0 : 1);
}

const arches =
  requestedArch === 'all'
    ? ['amd64', 'arm64']
    : [requestedArch in ARCH_MAP ? requestedArch : 'amd64'];
for (const archKey of arches) {
  buildViaDocker(dockerBin, archKey);
}
