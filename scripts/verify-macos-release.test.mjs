import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { verifyMacRelease } from './verify-macos-release.mjs';

function candidate() {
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
  release.assets.push({
    name: 'SHA256SUMS.txt',
    state: 'uploaded',
    digest: `sha256:${createHash('sha256').update(sums.join('\n')).digest('hex')}`,
  });
  const data = { context, release, proofs, sums };
  return { ...data, check: () => verifyMacRelease(release, proofs, sums.join('\n'), context) };
}

test('accepts two verified apps and disk images from this tagged draft', () => candidate().check());
for (const [failure, change] of [
  [
    'missing Intel proof',
    (c) => {
      c.proofs.x64 = undefined;
    },
  ],
  [
    'missing signing digest',
    (c) => {
      c.proofs.x64.appCdHash = '';
    },
  ],
  [
    'missing notarization receipt',
    (c) => {
      c.proofs.aarch64.notarizationId = '';
    },
  ],
  [
    'stale commit',
    (c) => {
      c.proofs.aarch64.commit = '9'.repeat(40);
    },
  ],
  [
    'different tag',
    (c) => {
      c.release.tag_name = 'v0.0.1';
    },
  ],
  [
    'different draft',
    (c) => {
      c.release.id = 13;
    },
  ],
  [
    'already public',
    (c) => {
      c.release.draft = false;
    },
  ],
  [
    'replaced disk image',
    (c) => {
      c.release.assets[0].digest = `sha256:${'f'.repeat(64)}`;
    },
  ],
  [
    'replaced app archive',
    (c) => {
      c.release.assets[1].digest = `sha256:${'f'.repeat(64)}`;
    },
  ],
  [
    'unfinished upload',
    (c) => {
      c.release.assets[0].state = 'open';
    },
  ],
  [
    'missing checksum',
    (c) => {
      c.sums.pop();
    },
  ],
  [
    'replaced checksum manifest',
    (c) => {
      c.release.assets.at(-1).digest = `sha256:${'e'.repeat(64)}`;
    },
  ],
  [
    'extra macOS checksum',
    (c) => {
      c.sums.push(`${'b'.repeat(64)}  older.dmg`);
      c.release.assets.at(-1).digest =
        `sha256:${createHash('sha256').update(c.sums.join('\n')).digest('hex')}`;
    },
  ],
  [
    'unexpected disk image',
    (c) => {
      c.release.assets.push({ name: 'older.dmg' });
    },
  ],
]) {
  test(`blocks publication with ${failure}`, () => {
    const current = candidate();
    change(current);
    assert.throws(current.check);
  });
}

test(
  'both release signing steps stop immediately without credentials',
  { skip: process.platform === 'win32' },
  () => {
    for (const file of ['ci-macos-signing.sh', 'ci-notarize-dmg.sh']) {
      const attempt = spawnSync('bash', [`scripts/${file}`], {
        env: { PATH: process.env.PATH },
        encoding: 'utf8',
      });
      assert.notEqual(attempt.status, 0);
      assert.match(attempt.stderr, /APPLE_(?:CERTIFICATE|SIGNING_IDENTITY)/);
    }
  },
);
