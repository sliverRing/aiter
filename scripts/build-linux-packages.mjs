import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SIDECARS } from './stage-sidecar-bins.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCKERFILE_DIR = path.join(ROOT_DIR, 'scripts', 'docker');
const DOCKERFILE_PATH = path.join(DOCKERFILE_DIR, 'Dockerfile.linux-builder');

const ARCH_MAP = {
  amd64: { platform: 'linux/amd64', triple: 'x86_64-unknown-linux-gnu' },
  arm64: { platform: 'linux/arm64', triple: 'aarch64-unknown-linux-gnu' },
};

export function parseBuildLinuxArgs(rawArgs) {
  const optionalDocker = rawArgs.includes('--if-docker-ready');
  const runVerify = rawArgs.includes('--verify');
  const debOnly = !runVerify && rawArgs.includes('--deb-only');
  const archIdx = rawArgs.indexOf('--arch');
  const requestedArch = archIdx >= 0 ? rawArgs[archIdx + 1] : 'amd64';
  const requiredBundles = debOnly ? ['deb'] : ['deb', 'appimage'];
  return {
    optionalDocker,
    runVerify,
    debOnly,
    requestedArch,
    requiredBundles,
    bundleArg: requiredBundles.join(','),
  };
}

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

export function writeBundleChecksums(bundleRoot, { requiredBundles = ['deb', 'appimage'] } = {}) {
  const missing = [];
  const written = [];
  for (const sub of requiredBundles) {
    const dir = path.join(bundleRoot, sub);
    const pattern = sub === 'deb' ? /\.deb$/i : /\.(?:AppImage|appimage)$/i;
    if (!fs.existsSync(dir)) {
      missing.push(sub);
      continue;
    }
    const matches = fs.readdirSync(dir).filter((name) => pattern.test(name));
    if (matches.length === 0) {
      missing.push(sub);
      continue;
    }
    for (const name of matches) {
      const fullPath = path.join(dir, name);
      const digest = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
      fs.writeFileSync(`${fullPath}.sha256`, `${digest}  ${name}\n`, 'utf8');
      console.log(`==> Linux artifact ready: ${path.relative(ROOT_DIR, fullPath)}`);
      console.log(`==> SHA256: ${digest}`);
      written.push(fullPath);
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `Missing required Linux bundle artifact(s): ${missing.join(', ')} in ${bundleRoot}`,
    );
  }
  return written;
}

export function buildDockerContainerScript({ spec, uid, gid, bundleArg = 'deb,appimage' }) {
  const sidecarPaths = SIDECARS.map((name) => `"src-tauri/binaries/${name}-${spec.triple}"`).join(
    ' ',
  );
  return [
    'set -euo pipefail',
    'export CARGO_TARGET_DIR=/tmp/aiter-linux-target',
    `rustup target add ${spec.triple}`,
    'pnpm install --frozen-lockfile',
    `node scripts/stage-sidecar-bins.mjs --target ${spec.triple}`,
    `./node_modules/.bin/tauri build --target ${spec.triple} --bundles ${bundleArg} -c src-tauri/tauri.sidecar.conf.json`,
    `OUT_BUNDLE="/workspace/src-tauri/target/${spec.triple}/release/bundle"`,
    'rm -rf "$OUT_BUNDLE" && mkdir -p "$OUT_BUNDLE"',
    `cp -R "$CARGO_TARGET_DIR/${spec.triple}/release/bundle/." "$OUT_BUNDLE/"`,
    `chown -R ${uid}:${gid} "$OUT_BUNDLE" ${sidecarPaths}`,
    `[ -d /workspace/dist ] && chown -R ${uid}:${gid} /workspace/dist || true`,
  ].join('\n');
}

function buildNativeLinux({ bundleArg, requiredBundles }) {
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
  const res = run(
    tauriBin,
    ['build', '--bundles', bundleArg, '-c', 'src-tauri/tauri.sidecar.conf.json'],
    { allowFailure: true },
  );
  if (res.status !== 0) {
    const hint = bundleArg !== 'deb' ? ' Pass --deb-only for local .deb-only dev builds.' : '';
    console.error(`Failed to build required Linux bundles (${bundleArg}).${hint}`);
    process.exit(res.status ?? 1);
  }
  writeBundleChecksums(path.join(ROOT_DIR, 'src-tauri', 'target', 'release', 'bundle'), {
    requiredBundles,
  });
}

function buildViaDocker(dockerBin, archKey, { bundleArg, requiredBundles }) {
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
  const containerScript = buildDockerContainerScript({ spec, uid, gid, bundleArg });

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
    { requiredBundles },
  );
}

export function main(rawArgs = process.argv.slice(2)) {
  const { optionalDocker, runVerify, requestedArch, requiredBundles, bundleArg } =
    parseBuildLinuxArgs(rawArgs);

  if (runVerify) {
    run(process.execPath, [path.join(ROOT_DIR, 'scripts', 'verify-all.mjs')]);
  }

  if (process.platform === 'linux') {
    buildNativeLinux({ bundleArg, requiredBundles });
    return;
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
    buildViaDocker(dockerBin, archKey, { bundleArg, requiredBundles });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
