import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyMacRelease } from './verify-macos-release.mjs';

const CHECKSUM_LINE = /^([a-f0-9]{64}) {2}([^\s/\\]+)$/;
const MAC_ASSET_NAME = /(?:\.dmg|\.app\.tar\.gz)$/i;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function verifyFullRelease(release, proofs, sums, { tag, commit, releaseId }) {
  verifyMacRelease(release, proofs, sums, { tag, commit, releaseId });

  const lines = sums
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
  const parsed = [];
  const seenNames = new Set();

  for (const line of lines) {
    const match = line.match(CHECKSUM_LINE);
    assert.ok(match, `Malformed checksum line: ${line}`);
    const [, hash, filename] = match;
    assert.ok(!seenNames.has(filename), `Duplicate checksum entry for ${filename}`);
    seenNames.add(filename);
    parsed.push([filename, hash]);
  }

  const ver = escapeRegExp(tag.slice(1));
  const requiredNonMac = [
    ['windows-x64 NSIS', new RegExp(`^Aiter_${ver}_x64-setup\\.exe$`)],
    ['linux-x64 DEB', new RegExp(`^(?:Aiter|aiter)_${ver}_(?:amd64|x86_64)\\.deb$`)],
    ['linux-x64 AppImage', new RegExp(`^(?:Aiter|aiter)_${ver}_(?:amd64|x86_64)\\.AppImage$`)],
  ];

  const nonMacEntries = parsed.filter(([filename]) => !MAC_ASSET_NAME.test(filename));
  assert.equal(parsed.length, 7, `Expected 7 total release checksums, got ${parsed.length}`);
  assert.equal(
    nonMacEntries.length,
    requiredNonMac.length,
    `Expected ${requiredNonMac.length} Windows/Linux checksums, got ${nonMacEntries.length}`,
  );

  for (const [label, pattern] of requiredNonMac) {
    const matches = nonMacEntries.filter(([filename]) => pattern.test(filename));
    assert.equal(
      matches.length,
      1,
      `Expected exactly 1 checksum entry for ${label}, got ${matches.length}`,
    );
  }

  assert.equal(
    release.assets.length,
    8,
    `Expected 8 release assets (7 installers/archives + SHA256SUMS.txt), got ${release.assets.length}`,
  );

  for (const [filename, hash] of nonMacEntries) {
    const asset = release.assets.find((item) => item.name === filename);
    assert.equal(asset?.state, 'uploaded', `Missing uploaded asset ${filename}`);
    assert.equal(asset.digest, `sha256:${hash}`, `Draft asset digest differs for ${filename}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [releaseFile, directory, checksums] = process.argv.slice(2);
  const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
  const proofs = Object.fromEntries(
    ['aarch64', 'x64'].map((arch) => [arch, json(path.join(directory, `${arch}.json`))]),
  );
  verifyFullRelease(json(releaseFile), proofs, readFileSync(checksums, 'utf8'), {
    tag: process.env.GITHUB_REF_NAME,
    commit: process.env.BUILD_COMMIT,
    releaseId: process.env.RELEASE_ID,
  });
}
