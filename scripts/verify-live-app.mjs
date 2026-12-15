import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_BUNDLE = path.join(
  ROOT_DIR,
  'src-tauri',
  'target',
  'release',
  'bundle',
  'macos',
  'Aiter.app',
);
const MACOS_BIN_DIR = path.join(APP_BUNDLE, 'Contents', 'MacOS');
const keepOpen = process.argv.includes('--keep-open');

function fail(msg) {
  console.error(`\n[LIVE VERIFY FAILED] ${msg}`);
  process.exit(1);
}

function runChecked(label, cmd, args, opts = {}) {
  console.log(`\n==> ${label}`);
  const res = spawnSync(cmd, args, {
    cwd: ROOT_DIR,
    encoding: 'utf8',
    stdio: opts.capture ? 'pipe' : 'inherit',
    env: { ...process.env, ...(opts.env ?? {}) },
  });
  if (res.status !== 0) {
    if (opts.capture) {
      if (res.stdout) process.stdout.write(res.stdout);
      if (res.stderr) process.stderr.write(res.stderr);
    }
    fail(`${label} exited with status ${res.status ?? 1}`);
  }
  return res;
}

function verifyMcpSidecar(mcpBin) {
  console.log('\n==> [3/4] Verifying bundled aiter-mcp JSON-RPC stdio server...');
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'aiter-mcp-live-'));
  try {
    const env = { ...process.env, HOME: tempHome, USERPROFILE: tempHome, AITER_DATA_DIR: tempHome };
    for (const key of Object.keys(env)) {
      if (key.startsWith('AITER_') && key !== 'AITER_DATA_DIR') delete env[key];
    }
    const profiles = [
      { args: [], omni: true, db: false },
      { args: ['--workbench'], omni: false, db: true },
      { args: ['--project-root', tempHome], omni: false, db: true },
      { args: ['--omni', '--project-root', tempHome], omni: true, db: true },
    ];
    const messages = [
      {
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'live-verifier', version: '1' },
        },
      },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/list' },
      [
        { jsonrpc: '2.0', id: 3, method: 'ping' },
        { jsonrpc: '2.0', id: 4, method: 'ping' },
      ],
    ];
    const input = `${messages
      .map((m) => JSON.stringify(Array.isArray(m) ? m : { jsonrpc: '2.0', ...m }))
      .join('\n')}\n`;
    for (const { args, omni, db } of profiles) {
      const result = spawnSync(mcpBin, args, { env, input, encoding: 'utf8', timeout: 6000 });
      if (result.status !== 0) throw new Error(result.error?.message ?? result.stderr);
      const [init, list, batch] = result.stdout
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      const tools = list?.result?.tools ?? [];
      const dbCount = tools.filter((t) => t.name.startsWith('db_')).length;
      const omniCount = tools.filter((t) => t.name.startsWith('omni_')).length;
      if (
        init?.result?.protocolVersion !== '2025-03-26' ||
        Boolean(init.result.capabilities.resources) !== omni ||
        dbCount !== (db ? 4 : 0) ||
        (omni ? omniCount === 0 : omniCount !== 0) ||
        tools.length !== dbCount + omniCount ||
        !Array.isArray(batch) ||
        batch.length !== 2 ||
        ![3, 4].every((id) => batch.some((r) => r.id === id && r.result))
      ) {
        throw new Error(`Unexpected MCP response for ${args[0] ?? 'default'}`);
      }
      console.log(
        `    aiter-mcp ${args.join(' ') || 'default'} OK (${omniCount} Omni, ${dbCount} DB)`,
      );
    }
  } finally {
    fs.rmSync(tempHome, { recursive: true, force: true });
  }
}

async function terminateChildOnly(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      resolve();
    };
    child.once('exit', finish);
    try {
      child.kill('SIGTERM');
    } catch {
      finish();
      return;
    }
    const killTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill('SIGKILL');
        } catch {
          // Process already exited.
        }
      }
      finish();
    }, 1500);
  });
}

async function verifyLiveAppLaunch(appExecutable, shouldKeepOpen = keepOpen) {
  console.log('\n==> [4/4] Launching signed Aiter.app binary & verifying live runtime health...');
  const startedAtMs = Date.now();
  const diagDir = path.join(os.homedir(), 'Library', 'Logs', 'DiagnosticReports');
  const tempHome = shouldKeepOpen
    ? null
    : fs.mkdtempSync(path.join(os.tmpdir(), 'aiter-live-app-'));
  const env = { ...process.env };
  if (tempHome) {
    for (const key of Object.keys(env)) {
      if (key.startsWith('AITER_')) delete env[key];
    }
    Object.assign(env, { HOME: tempHome, USERPROFILE: tempHome, AITER_DATA_DIR: tempHome });
  }
  const child = spawn(appExecutable, [ROOT_DIR], {
    cwd: ROOT_DIR,
    detached: shouldKeepOpen,
    env,
    stdio: shouldKeepOpen ? 'ignore' : ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  if (!shouldKeepOpen && child.stderr) {
    child.stderr.on('data', (c) => {
      stderr += c.toString('utf8');
    });
  }

  let exitedEarly = null;
  child.on('exit', (code, sig) => {
    exitedEarly = { code, sig };
  });

  try {
    await new Promise((r) => setTimeout(r, 3200));
    if (exitedEarly !== null) {
      fail(
        `Aiter.app exited prematurely (${JSON.stringify(exitedEarly)}).\nStderr:\n${stderr.slice(0, 1200)}`,
      );
    }

    if (fs.existsSync(diagDir)) {
      const recentCrash = fs.readdirSync(diagDir).find((name) => {
        if (!name.toLowerCase().startsWith('aiter')) return false;
        const st = fs.statSync(path.join(diagDir, name));
        return st.mtimeMs >= startedAtMs - 1000;
      });
      if (recentCrash) {
        fail(`Crash report detected during live launch: ${recentCrash}`);
      }
    }

    if (shouldKeepOpen) {
      child.unref();
      console.log(`    Aiter.app running (PID ${child.pid}) on workspace ${ROOT_DIR}.`);
    } else {
      console.log(
        `    Aiter.app (PID ${child.pid}) booted cleanly, held live window for 3.2s, and had 0 crashes.`,
      );
    }
  } finally {
    if (!shouldKeepOpen) {
      await terminateChildOnly(child);
      if (tempHome) {
        fs.rmSync(tempHome, { recursive: true, force: true });
      }
    }
  }
}

export function formatLiveSummary(stages, platform = process.platform) {
  const lines = stages.map(
    (s) => `  [${s.id}] ${s.status} - ${s.name}${s.detail ? ` (${s.detail})` : ''}`,
  );
  const passed = stages.filter((s) => s.status === 'PASS').length;
  const skipped = stages.filter((s) => s.status === 'SKIP').length;
  const failed = stages.filter((s) => s.status === 'FAIL').length;

  let headline;
  if (failed > 0) {
    headline = `Live verification FAILED on ${platform}: ${passed} PASSED, ${skipped} SKIPPED, ${failed} FAILED.`;
  } else if (skipped === 0) {
    headline = `All ${stages.length} real-machine live verification stages PASSED.`;
  } else {
    headline = `Live verification completed on ${platform}: ${passed}/${stages.length} PASSED, ${skipped} SKIPPED (macOS-only stages skipped).`;
  }
  return `\n${lines.join('\n')}\n\n${headline}`;
}

export async function runLiveVerification() {
  const stages = [];

  // Stage 1: Real-machine Rust + Git + PTY + SQLite + SSH Discovery E2E
  runChecked('[1/4] Real-machine Rust & Git/PTY/DB/SSH integration suite', 'cargo', [
    'test',
    '--manifest-path',
    path.join(ROOT_DIR, 'src-tauri', 'Cargo.toml'),
    '--test',
    'live_workbench_e2e',
    '--',
    '--nocapture',
  ]);
  stages.push({ id: '1/4', name: 'Rust live_workbench_e2e', status: 'PASS', detail: 'passed' });

  // Stage 2-4: Bundle, codesign, hardened runtime & sidecar binaries check
  if (process.platform === 'darwin') {
    if (!fs.existsSync(APP_BUNDLE)) {
      fail(`Missing ${APP_BUNDLE}. Run "pnpm build:app" first.`);
    }
    runChecked('[2/4] Verify macOS deep codesign & Info.plist binding', 'codesign', [
      '--verify',
      '--deep',
      '--strict',
      APP_BUNDLE,
    ]);
    const signMeta = runChecked('Inspect codesign metadata', 'codesign', ['-dv', APP_BUNDLE], {
      capture: true,
    });
    const combinedMeta = `${signMeta.stdout ?? ''}\n${signMeta.stderr ?? ''}`;
    if (combinedMeta.includes('Info.plist=not bound') || !combinedMeta.includes('runtime')) {
      fail(`Invalid signature flags or unbound Info.plist:\n${combinedMeta}`);
    }
    const ctlBin = path.join(MACOS_BIN_DIR, 'aiter-ctl');
    const kvmBin = path.join(MACOS_BIN_DIR, 'aiter-kvm');
    const mcpBin = path.join(MACOS_BIN_DIR, 'aiter-mcp');
    const appBin = path.join(MACOS_BIN_DIR, 'aiter');
    const ctlOut = runChecked('Verify bundled aiter-ctl CLI', ctlBin, ['--help'], {
      capture: true,
    });
    if (!(ctlOut.stdout ?? '').includes('aiter ctl peek')) {
      fail('aiter-ctl --help output missing expected usage');
    }
    const kvmOut = runChecked(
      'Verify bundled aiter-kvm accessibility probe',
      kvmBin,
      ['--check-accessibility'],
      { capture: true },
    );
    let kvmProbe = null;
    try {
      kvmProbe = JSON.parse((kvmOut.stdout ?? '').trim());
    } catch (err) {
      fail(`aiter-kvm --check-accessibility returned invalid JSON: ${String(err)}`);
    }
    if (!kvmProbe || typeof kvmProbe !== 'object') {
      fail('aiter-kvm --check-accessibility returned empty payload');
    }
    stages.push({
      id: '2/4',
      name: 'macOS codesign & bundled aiter-ctl/aiter-kvm',
      status: 'PASS',
      detail: 'verified',
    });

    verifyMcpSidecar(mcpBin);
    stages.push({
      id: '3/4',
      name: 'Bundled aiter-mcp stdio probe',
      status: 'PASS',
      detail: 'passed',
    });

    await verifyLiveAppLaunch(appBin, keepOpen);
    stages.push({
      id: '4/4',
      name: 'Signed Aiter.app live launch',
      status: 'PASS',
      detail: 'passed',
    });
  } else {
    stages.push({
      id: '2/4',
      name: 'macOS codesign & bundle check',
      status: 'SKIP',
      detail: `macOS-only (current: ${process.platform})`,
    });
    const exeExt = process.platform === 'win32' ? '.exe' : '';
    const releaseMcp = path.join(ROOT_DIR, 'src-tauri', 'target', 'release', `aiter-mcp${exeExt}`);
    if (fs.existsSync(releaseMcp)) {
      verifyMcpSidecar(releaseMcp);
      stages.push({
        id: '3/4',
        name: 'Release aiter-mcp stdio probe',
        status: 'PASS',
        detail: 'passed',
      });
    } else {
      stages.push({
        id: '3/4',
        name: 'aiter-mcp stdio probe',
        status: 'SKIP',
        detail: `compiled aiter-mcp${exeExt} not present`,
      });
    }
    stages.push({
      id: '4/4',
      name: 'Aiter.app live launch',
      status: 'SKIP',
      detail: `macOS-only (current: ${process.platform})`,
    });
  }

  console.log(formatLiveSummary(stages, process.platform));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runLiveVerification();
}
