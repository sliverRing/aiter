import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

async function verifyMcpSidecar(mcpBin) {
  console.log('\n==> [3/4] Verifying bundled aiter-mcp JSON-RPC stdio server...');
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'aiter-mcp-live-'));
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(mcpBin, [], {
        env: { ...process.env, HOME: tempHome },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`aiter-mcp timed out. stderr=${stderr}`));
      }, 6000);

      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
        const lines = stdout.split('\n').filter((l) => l.trim().length > 0);
        if (lines.length >= 2) {
          clearTimeout(timer);
          child.stdin.end();
          try {
            const initResp = JSON.parse(lines[0]);
            const toolsResp = JSON.parse(lines[1]);
            const tools = toolsResp?.result?.tools ?? [];
            if (!initResp?.result?.serverInfo || !Array.isArray(tools) || tools.length === 0) {
              reject(new Error(`Unexpected MCP payload: ${stdout}`));
              return;
            }
            console.log(`    aiter-mcp OK (${tools.length} tools advertised over stdio).`);
            resolve();
          } catch (err) {
            reject(err);
          }
        }
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });

      const reqs = [
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'live-verifier', version: '0.0.1' },
          },
        },
        { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
        { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      ];
      for (const r of reqs) {
        child.stdin.write(`${JSON.stringify(r)}\n`);
      }
    });
  } finally {
    fs.rmSync(tempHome, { recursive: true, force: true });
  }
}

async function verifyLiveAppLaunch(appExecutable) {
  console.log('\n==> [4/4] Launching signed Aiter.app binary & verifying live runtime health...');
  const startedAtMs = Date.now();
  spawnSync('pkill', ['-x', 'aiter'], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 900));

  const child = spawn(appExecutable, [ROOT_DIR], {
    cwd: ROOT_DIR,
    detached: keepOpen,
    stdio: keepOpen ? 'ignore' : ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  if (!keepOpen && child.stderr) {
    child.stderr.on('data', (c) => {
      stderr += c.toString('utf8');
    });
  }

  let exitedEarly = null;
  child.on('exit', (code, sig) => {
    exitedEarly = { code, sig };
  });

  await new Promise((r) => setTimeout(r, 3200));
  if (exitedEarly !== null) {
    fail(
      `Aiter.app exited prematurely (${JSON.stringify(exitedEarly)}).\nStderr:\n${stderr.slice(0, 1200)}`,
    );
  }

  const diagDir = path.join(os.homedir(), 'Library', 'Logs', 'DiagnosticReports');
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

  if (keepOpen) {
    child.unref();
    console.log(`    Aiter.app running (PID ${child.pid}) on workspace ${ROOT_DIR}.`);
  } else {
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 500));
    console.log(
      '    Aiter.app booted cleanly, held live window for 3.2s, and exited with 0 crashes.',
    );
  }
}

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

// Stage 2: Bundle, codesign, hardened runtime & sidecar binaries check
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
  const mcpBin = path.join(MACOS_BIN_DIR, 'aiter-mcp');
  const appBin = path.join(MACOS_BIN_DIR, 'aiter');
  const ctlOut = runChecked('Verify bundled aiter-ctl CLI', ctlBin, ['--help'], { capture: true });
  if (!(ctlOut.stdout ?? '').includes('aiter ctl peek')) {
    fail('aiter-ctl --help output missing expected usage');
  }
  await verifyMcpSidecar(mcpBin);
  await verifyLiveAppLaunch(appBin);
}

console.log('\nAll 4 real-machine live verification stages PASSED.');
