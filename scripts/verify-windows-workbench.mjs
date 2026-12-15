import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import {
  configureWebViewTest,
  desktopTarget,
  verificationMode,
} from './windows-workbench-target.mjs';

const env = process.env;
assert.equal(process.platform, 'win32', 'Only Windows can run the installed workbench test');
const mode = verificationMode(process.argv.slice(2), env);
const hosted = mode.mode === 'hosted';

const tauri = fileURLToPath(new URL('../src-tauri/', import.meta.url));
const { version, identifier } = JSON.parse(fs.readFileSync(path.join(tauri, 'tauri.conf.json')));
const installers = !hosted
  ? []
  : ['', 'x86_64-pc-windows-msvc']
      .map((target) =>
        path.join(tauri, 'target', target, 'release/bundle/nsis', `Aiter_${version}_x64-setup.exe`),
      )
      .filter((file) => fs.existsSync(file));
if (hosted) assert.equal(installers.length, 1, 'Expected exactly one Windows x64 setup executable');

// Windows desktop and Server share kernel version numbers. Retain the actual OS
// identity and installer digest in the job log even when startup later hangs.
const os = JSON.parse(
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); Get-CimInstance Win32_OperatingSystem -ErrorAction Stop | Select-Object Caption,Version,BuildNumber,ProductType,OSArchitecture | ConvertTo-Json -Compress',
    ],
    { encoding: 'utf8', timeout: 15000 },
  ),
);
const arch = env.PROCESSOR_ARCHITEW6432 ?? env.PROCESSOR_ARCHITECTURE;
const scope = hosted ? 'hosted-smoke' : desktopTarget(os, arch);
if (!hosted) {
  assert.equal(scope, mode.target, 'Windows host differs from the requested target');
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "if (!( [Environment]::UserInteractive ) -or (Get-Process -Id $PID).SessionId -eq 0 -or (Get-Process -Name aiter -ErrorAction SilentlyContinue)) { throw 'Use a clean interactive Windows test account with no Aiter instance' }",
    ],
    { timeout: 10000 },
  );
}

async function sha256(file) {
  const digest = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}
const evidence = { scope, os, arch };
if (hosted) {
  Object.assign(evidence, {
    version,
    installerSha256: await sha256(installers[0]),
    commit: env.GITHUB_SHA,
  });
}
console.log(JSON.stringify(evidence));
let stage = 'launch';
function checkpoint(name) {
  stage = name;
  console.log(`[${new Date().toISOString()}] ${name}`);
}

function nsis(file, lastArg, timeout) {
  // NSIS /D= and _?= paths must be last and unquoted, even when they contain spaces.
  const result = spawnSync(file, ['/S', lastArg], {
    argv0: `"${file}"`,
    windowsVerbatimArguments: true,
    timeout,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${path.basename(file)} exited with ${result.status}`);
}

// Query the effective store independently of setup's exit code. The hosted
// runner has a fresh installation; never inspect or change desktop rules here.
function readFirewallState(executable) {
  const result = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `
      $ErrorActionPreference = 'Stop'
      $rules = @(Get-NetFirewallRule -PolicyStore ActiveStore | Where-Object {
        $_.DisplayName -eq 'Aiter Peer Link' -and
        $_.Direction -eq 'Inbound' -and $_.Action -eq 'Allow' -and $_.Enabled -eq 'True'
      } | Where-Object {
        ($_ | Get-NetFirewallApplicationFilter).Program -eq $env:AITER_TEST_EXE -and
        ($_ | Get-NetFirewallPortFilter).Protocol -in @('UDP', '17')
      })
      $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
      $principal = [Security.Principal.WindowsPrincipal]::new($identity)
      [PSCustomObject]@{
        elevated = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
        profiles = @($rules | ForEach-Object { $_.Profile.ToString() })
      } | ConvertTo-Json -Compress
    `,
    ],
    { encoding: 'utf8', timeout: 30000, env: { ...env, AITER_TEST_EXE: executable } },
  );
  const state = JSON.parse(result);
  assert.equal(typeof state.elevated, 'boolean');
  assert(Array.isArray(state.profiles));
  return state;
}

async function loopbackPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function until(description, probe, timeout = 30_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await probe();
    if (value) return value;
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function ipc(page, command, args = {}) {
  try {
    return await page.evaluate(
      ([cmd, payload]) => window.__TAURI_INTERNALS__.invoke(cmd, payload),
      [command, args],
    );
  } catch (cause) {
    throw new Error(`Native IPC failed: ${command}`, { cause });
  }
}

async function checkSession(page, labelPattern) {
  await page.locator('[data-workspace-main]').waitFor();
  const label = await page.evaluate(() => window.__TAURI_INTERNALS__.metadata.currentWindow.label);
  assert.match(label, labelPattern);
  const settings = await ipc(page, 'settings_get');
  assert.equal(typeof settings.skinId, 'string', `No native settings response from ${label}`);
  return label;
}

async function closeChild(page, main) {
  await checkSession(main, /^main$/);
  await Promise.all([
    page.waitForEvent('close'),
    page.locator('header .window-caption-btn-close').click(),
  ]);
  await main.bringToFront();
  await checkSession(main, /^main$/);
}

async function checkSqlite(page, filePath) {
  fs.writeFileSync(filePath, '', { flag: 'wx' });
  const { id } = await ipc(page, 'db_connection_save', {
    req: {
      config: {
        id: '',
        name: 'Workbench smoke',
        engine: 'sqlite',
        envTag: 'dev',
        host: null,
        port: null,
        database: null,
        username: null,
        filePath,
        sslMode: 'disable',
        caCertPath: null,
        sshHostId: null,
        secretRefId: null,
        tlsSecretRefId: null,
        readOnly: true,
        mcpReadonlyAllowed: false,
        pinnedProjectRoots: [],
        workbenchVisible: true,
        redisDb: null,
        extraParams: {},
      },
      password: null,
      clearPassword: false,
      tlsPassphrase: null,
      clearTlsPassphrase: false,
      discoveredSourceId: null,
    },
  });
  assert.ok(id, 'SQLite connection was not saved');
  try {
    const session = await ipc(page, 'db_connect', { connectionId: id });
    assert.equal(session.connected, true);
    const result = await ipc(page, 'db_query_exec', {
      connectionId: id,
      queryId: randomUUID(),
      sql: 'SELECT 42 AS answer',
      opts: null,
    });
    assert.equal(result.resultSets[0]?.rows[0]?.[0]?.text, '42');
    await ipc(page, 'db_disconnect', { connectionId: id });
  } finally {
    await ipc(page, 'db_connection_delete', { id });
  }
}

async function verify(browser, temp) {
  const context = browser.contexts()[0];
  context.setDefaultTimeout(20_000);
  const errors = [];
  const monitor = (page) => {
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('crash', () => errors.push(`WebView2 crash: ${page.url()}`));
  };
  context.on('page', monitor);
  for (const page of context.pages()) monitor(page);
  const main = await until('installed Aiter main window', () =>
    context.pages().find((page) => URL.parse(page.url())?.hostname === 'tauri.localhost'),
  );
  checkpoint('Main window DOM and IPC');
  await checkSession(main, /^main$/);
  const peer = await ipc(main, 'peer_link_get_status');
  assert.equal(
    peer.firewallSetupFailed,
    evidence.firewallSetupFailed,
    'Peer Link did not report the firewall setup result',
  );
  const labels = new Set();
  for (let pass = 1; pass <= 2; pass++) {
    if (pass === 1) {
      checkpoint('Database via File menu');
      await main
        .locator('[data-win-menubar]')
        .getByRole('button', { name: /^(File|文件)$/ })
        .click();
      await main.getByRole('menuitem', { name: /^(Database Workbench|数据库工作台)$/ }).click();
    } else {
      checkpoint('Database via command palette');
      await main.keyboard.press('Control+Shift+P');
      const palette = main.getByRole('dialog');
      await palette.getByRole('textbox').fill('database workbench');
      await palette
        .getByRole('button', { name: /Open Standalone Database Workbench|打开独立数据库工作台/ })
        .click();
    }
    checkpoint('Waiting for database WebView2 target');
    const db = await until('separate Database Workbench WebView2 target', () =>
      context
        .pages()
        .find(
          (page) => page !== main && URL.parse(page.url())?.searchParams.get('dbWorkbench') === '1',
        ),
    );
    checkpoint('Database target discovered, checking main window response');
    await checkSession(main, /^main$/);
    checkpoint('Checking database DOM and IPC');
    const label = await checkSession(db, /^db-/);
    assert(!labels.has(label), 'Database window was reused after close');
    labels.add(label);
    checkpoint('Database connection form');
    await db.locator('[data-db-terminal-toggle]').waitFor();
    await db
      .locator('aside')
      .getByRole('button', { name: /^(New Connection|新建连接)$/ })
      .first()
      .click();
    const dialog = db.getByRole('dialog');
    const name = dialog.getByLabel(/Connection Name|连接名称/);
    await name.fill('CI SQLite');
    assert.equal(await name.inputValue(), 'CI SQLite');
    await db.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    checkpoint('SQLite query via IPC');
    await checkSqlite(db, path.join(temp, `smoke-${pass}.sqlite`));
    checkpoint('Database singleton and close');
    const reopened = await ipc(main, 'window_open_db_workbench');
    assert.equal(reopened.windowLabel, label, 'Repeated open should focus the same window');
    await closeChild(db, main);
    console.log(`Verified ${label} UI, SQLite SELECT 42, native close and main window IPC`);
  }
  checkpoint('Concurrent database creation and main window IPC');
  const [opens] = await Promise.all([
    Promise.all(Array.from({ length: 8 }, () => ipc(main, 'window_open_db_workbench'))),
    checkSession(main, /^main$/),
  ]);
  const opened = new Set(opens.map((result) => result.windowLabel));
  assert.equal(opened.size, 1, 'Concurrent requests created different windows');
  const targets = () =>
    context
      .pages()
      .filter((page) => URL.parse(page.url())?.searchParams.get('dbWorkbench') === '1');
  const concurrent = await until('database window after concurrent opens', () => targets()[0]);
  const id = await checkSession(concurrent, /^db-/);
  assert(opened.has(id) && !labels.has(id), 'Unexpected database window after concurrent opens');
  assert.equal(targets().length, 1);
  await closeChild(concurrent, main);
  for (const [command, args, param, prefix] of [
    ['window_open_ssh_workbench', { focusHostId: null }, 'sshWorkbench', /^ssh-/],
    ['window_open_scratch', { cwd: temp }, 'scratch', /^scratch-/],
  ]) {
    checkpoint(`Verifying ${command}`);
    const { windowLabel } = await ipc(main, command, args);
    const child = await until(command, () =>
      context
        .pages()
        .find((page) => page !== main && new URL(page.url()).searchParams.get(param) === '1'),
    );
    assert.equal(await checkSession(child, prefix), windowLabel);
    await closeChild(child, main);
  }
  await main.keyboard.press('Control+Shift+P');
  await main.getByRole('dialog').getByRole('textbox').waitFor();
  await main.keyboard.press('Escape');
  await main.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.deepEqual(errors, [], 'Uncaught WebView2 errors');
}

// Tauri uses the Windows roaming known folder even when APPDATA is overridden.
// Redirect only a fresh application's folder, never replace existing data.
const roaming = path.join(env.APPDATA, identifier);
assert(!fs.existsSync(roaming), 'Aiter already has a Windows profile on this runner');
if (!hosted) {
  assert(
    !fs.existsSync(path.join(env.LOCALAPPDATA, identifier)),
    'Use a fresh Windows test account',
  );
}
const temp = fs.mkdtempSync(path.join(hosted ? env.RUNNER_TEMP : tmpdir(), 'aiter-workbench-'));
const home = path.join(temp, 'home');
const profile = path.join(home, 'AppData', 'Roaming', identifier);
const install = path.join(temp, 'app');
const uninstaller = path.join(install, 'uninstall.exe');
let linked = false;
let app;
let browser;
let deadline;
let webview;
try {
  fs.mkdirSync(profile, { recursive: true });
  fs.symlinkSync(profile, roaming, 'junction');
  linked = true;
  if (hosted) {
    console.log('Installing the NSIS package in RUNNER_TEMP');
    nsis(installers[0], `/D=${install}`, 180_000);
    assert(fs.existsSync(uninstaller), 'Missing installed NSIS uninstaller');
  }
  const executable = hosted ? path.join(install, 'aiter.exe') : mode.executable;
  evidence.exeSha256 = await sha256(executable);
  if (!hosted)
    assert.equal(evidence.exeSha256, mode.digest, 'Installed application digest mismatch');
  console.log('Installed executable SHA-256:', evidence.exeSha256);
  const failureMarker = path.join(path.dirname(executable), 'peer-link-firewall.failed');
  evidence.firewallSetupFailed = fs.existsSync(failureMarker);
  if (hosted) {
    checkpoint('Firewall rule after install');
    const { elevated, profiles } = readFirewallState(executable);
    evidence.elevated = elevated;
    if (evidence.firewallSetupFailed) {
      const failure = fs.readFileSync(failureMarker, 'utf8').trim();
      assert(!elevated, `Elevated firewall registration failed: ${failure}`);
      assert.match(failure, /^[1-9]\d*$/, 'netsh did not complete');
      assert.equal(profiles.length, 0);
      console.warn('Firewall registration unavailable to standard user. Testing degraded mode.');
    } else {
      assert.equal(profiles.length, 1, 'Expected exactly one inbound UDP allow rule');
      if (profiles[0] !== 'Any') {
        assert.deepEqual(profiles[0].split(/,\s*/).sort(), ['Domain', 'Private', 'Public']);
      }
    }
  }
  const port = await loopbackPort();
  const endpoint = `http://127.0.0.1:${port}`;
  checkpoint(
    `Launching installed Aiter (mode=${mode.mode}, elevated=${evidence.elevated ?? 'unknown'})`,
  );
  webview = configureWebViewTest(mode, evidence.elevated, port, execFileSync);
  app = spawn(executable, ['--scratch'], {
    cwd: home,
    stdio: 'inherit',
    env: {
      ...env,
      HOME: home,
      USERPROFILE: home,
      APPDATA: path.dirname(profile),
      AITER_DATA_DIR: profile,
      WEBVIEW2_USER_DATA_FOLDER: path.join(temp, 'webview2'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: webview.args,
    },
  });
  await Promise.race([
    new Promise((_, reject) => {
      app.once('error', reject);
      app.once('exit', (code) => reject(new Error(`Aiter exited early: ${code}`)));
      deadline = setTimeout(
        () => reject(new Error('Windows workbench verification timed out')),
        120_000,
      );
    }),
    (async () => {
      checkpoint('Waiting for the WebView2 loopback endpoint');
      const runtime = await until('WebView2 debugging endpoint', async () => {
        const response = await fetch(`${endpoint}/json/version`, {
          signal: AbortSignal.timeout(1500),
        }).catch(() => null);
        const info = response?.ok ? await response.json() : null;
        return info?.webSocketDebuggerUrl && info;
      });
      evidence.browser = runtime.Browser;
      evidence.userAgent = runtime['User-Agent'];
      checkpoint(`WebView2 browser: ${runtime.Browser}, user agent: ${runtime['User-Agent']}`);
      browser = await chromium.connectOverCDP(endpoint, { timeout: 15_000, noDefaults: true });
      await verify(browser, temp);
    })(),
  ]);
} catch (error) {
  console.error('Failed at stage:', stage);
  for (const context of browser?.contexts() ?? []) {
    for (const page of context.pages()) console.error('WebView2 target:', page.url());
  }
  throw error;
} finally {
  clearTimeout(deadline);
  if (app?.pid && app.exitCode === null && !app.signalCode) {
    spawnSync('taskkill.exe', ['/PID', String(app.pid), '/T', '/F'], { timeout: 10_000 });
  }
  if (browser)
    await Promise.race([browser.close().catch(() => {}), sleep(3000, null, { ref: false })]);
  try {
    webview?.cleanup?.();
    if (hosted && fs.existsSync(uninstaller)) {
      nsis(uninstaller, `_?=${install}`, 60_000);
      assert.equal(
        readFirewallState(path.join(install, 'aiter.exe')).profiles.length,
        0,
        'Uninstaller left a firewall rule',
      );
    }
  } finally {
    if (linked) fs.unlinkSync(roaming);
    fs.rmSync(temp, { force: true, recursive: true, maxRetries: 8, retryDelay: 300 });
  }
}
console.log(JSON.stringify({ ...evidence, workbench: 'passed' }));
