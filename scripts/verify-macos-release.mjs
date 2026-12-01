import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const architectures = ['aarch64', 'x64'];
const digest = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function verifyMacRelease(release, proofs, sums, { tag, commit, releaseId }) {
  assert.match(tag, /^v\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/);
  assert.match(commit, /^[0-9a-f]{40}$/);
  assert.equal(release.draft, true, 'Release must still be a draft');
  assert.equal(release.tag_name, tag);
  assert.equal(String(release.id), releaseId);
  const artifacts = release.assets.filter((asset) => /(?:\.dmg|\.app\.tar\.gz)$/i.test(asset.name));
  assert.equal(artifacts.length, 2 * architectures.length, 'Expected two disk images and two apps');
  const manifest = release.assets.find((asset) => asset.name === 'SHA256SUMS.txt');
  assert.equal(manifest?.state, 'uploaded', 'Missing checksum manifest');
  assert.equal(manifest.digest, `sha256:${createHash('sha256').update(sums).digest('hex')}`);
  const macSums = sums.split(/\r?\n/).filter((line) => /(?:\.dmg|\.app\.tar\.gz)$/i.test(line));
  assert.equal(macSums.length, artifacts.length, 'Unexpected macOS checksum entries');
  for (const arch of architectures) {
    const proof = proofs[arch];
    const name = `Aiter_${tag.slice(1)}_${arch}.dmg`;
    assert.ok(proof, `Missing notarization proof for ${arch}`);
    assert.equal(proof.arch, arch);
    assert.equal(proof.name, name);
    assert.equal(proof.tag, tag);
    assert.equal(proof.commit, commit);
    assert.equal(proof.release, releaseId);
    assert.match(proof.appCdHash, /^[0-9a-f]{40}$/);
    assert.match(proof.notarizationId, uuid);
    assert.equal(proof.archive, `Aiter_${arch}.app.tar.gz`);
    for (const [filename, hash] of [
      [name, proof.sha256],
      [proof.archive, proof.archiveSha256],
    ]) {
      assert.match(hash, digest);
      const asset = artifacts.find((artifact) => artifact.name === filename);
      assert.equal(asset?.state, 'uploaded', `Missing uploaded ${filename}`);
      assert.equal(asset.digest, `sha256:${hash}`, `Draft asset digest differs for ${filename}`);
      const lines = macSums.filter((line) => line.endsWith(`  ${filename}`));
      assert.deepEqual(
        lines,
        [`${hash}  ${filename}`],
        `Checksum manifest differs for ${filename}`,
      );
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [releaseFile, directory, checksums] = process.argv.slice(2);
  const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
  const proofs = Object.fromEntries(
    architectures.map((arch) => [arch, json(path.join(directory, `${arch}.json`))]),
  );
  verifyMacRelease(json(releaseFile), proofs, readFileSync(checksums, 'utf8'), {
    tag: process.env.GITHUB_REF_NAME,
    commit: process.env.BUILD_COMMIT,
    releaseId: process.env.RELEASE_ID,
  });
}
