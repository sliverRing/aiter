import assert from 'node:assert/strict';
import path from 'node:path';

// Windows Server can share a build number with a desktop release.
export function desktopTarget(os, arch) {
  assert.equal(os.ProductType, 1, 'Windows Server does not qualify for desktop verification');
  assert.equal(arch?.toUpperCase(), 'AMD64', 'An x64 Windows host is required');
  const build = Number(os.BuildNumber);
  assert(
    Number.isSafeInteger(build) && build >= 10240 && os.Version === `10.0.${build}`,
    'Unrecognized Windows version',
  );
  return build >= 22000 ? 'win11-x64' : 'win10-x64';
}

export function verificationMode(args, env) {
  if (args.length === 0) {
    assert(
      env.GITHUB_ACTIONS === 'true' &&
        env.AITER_RUNNER_ENVIRONMENT === 'github-hosted' &&
        env.RUNNER_OS === 'Windows' &&
        env.RUNNER_TEMP &&
        path.win32.isAbsolute(env.RUNNER_TEMP),
      'NSIS installation is restricted to GitHub-hosted Windows runners',
    );
    return { mode: 'hosted' };
  }
  const [flag, target, executable, digest] = args;
  assert(
    args.length === 4 &&
      flag === '--desktop' &&
      ['win10-x64', 'win11-x64'].includes(target) &&
      /^[a-z]:[\\/]/i.test(executable) &&
      path.win32.basename(executable).toLowerCase() === 'aiter.exe' &&
      /^[a-f0-9]{64}$/i.test(digest),
    'Expected --desktop win10-x64|win11-x64 <absolute installed aiter.exe path> <exe SHA-256>',
  );
  return { mode: 'desktop', target, executable, digest: digest.toLowerCase() };
}

// WebView2 150+ ignores environment overrides on elevated hosts (WebView2Feedback
// #5645). Only the disposable CI VM may use an app-scoped machine policy.
export function configureWebViewTest(mode, elevated, port, exec) {
  assert(Number.isInteger(port) && port > 0 && port <= 65535);
  const args = `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${port}`;
  if (mode.mode !== 'hosted' || !elevated) return { args };
  const key = String.raw`HKLM\SOFTWARE\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments`;
  const value = [key, '/v', 'aiter.exe'];
  const reg = (...params) => exec('reg.exe', params, { encoding: 'utf8', timeout: 10000 });
  // No /f when adding: reg.exe must never replace an existing policy.
  reg('add', ...value, '/t', 'REG_SZ', '/d', args);
  return {
    cleanup() {
      const current = reg('query', ...value);
      assert(current.trimEnd().endsWith(args), 'WebView2 test policy changed during the run');
      reg('delete', ...value, '/f');
    },
  };
}
