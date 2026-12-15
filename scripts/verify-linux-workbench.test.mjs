import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./verify-linux-workbench.sh', import.meta.url));

test('Linux package verification refuses local and self-hosted installations', () => {
  for (const environment of ['', 'self-hosted']) {
    const result = spawnSync('bash', [script], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        GITHUB_ACTIONS: environment ? 'true' : '',
        AITER_RUNNER_ENVIRONMENT: environment,
        RUNNER_OS: 'Linux',
        RUNNER_TEMP: '/tmp',
      },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /requires a GitHub-hosted Linux x64 runner/);
  }
});

test('both the package driver and isolated X11 probe are valid Bash programs', () => {
  const driver = readFileSync(script, 'utf8');
  const probe = driver.match(/<<'PROBE'\n([\s\S]+?)\nPROBE\n/);
  assert.ok(probe, 'Missing separate X11 probe');
  for (const input of [driver, probe[1]]) {
    const result = spawnSync('bash', ['-n'], { input, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
});
