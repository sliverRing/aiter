import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_CACHE_DIR = path.join(ROOT_DIR, '.cache', 'win-runtime');
const DEFAULT_DEST_DIR = path.join(ROOT_DIR, 'src-tauri', 'resources', 'win-runtime');

export const PORTABLE_GIT_VERSION = '2.56.1.2';
export const PORTABLE_GIT_TAG = 'v2.56.1.windows.2';
export const PORTABLE_GIT_FILENAME = 'PortableGit-2.56.1.2-64-bit.7z.exe';
export const PORTABLE_GIT_SHA256 =
  '61c3b2828a05e801c8b0f70abfd6df3d8af8c25dfd117d96aadb28f6f326f391';
export const PORTABLE_GIT_URL = `https://github.com/git-for-windows/git/releases/download/${PORTABLE_GIT_TAG}/${PORTABLE_GIT_FILENAME}`;
export const PORTABLE_GIT_SOURCE_PAGE = `https://github.com/git-for-windows/git/releases/tag/${PORTABLE_GIT_TAG}`;

export function verifySha256(filePath, expectedHex = PORTABLE_GIT_SHA256) {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  if (hash.toLowerCase() !== expectedHex.toLowerCase()) {
    throw new Error(
      `SHA-256 mismatch for ${path.basename(filePath)}: expected ${expectedHex}, got ${hash}`,
    );
  }
  return hash;
}

export function renderPortableGitNotice() {
  return [
    `Aiter bundles an unmodified copy of Git for Windows PortableGit ${PORTABLE_GIT_VERSION} (${PORTABLE_GIT_TAG}).`,
    'License: GNU General Public License v2.0 (see bundled LICENSE.txt inside the extracted runtime).',
    `Source archives and build recipes: ${PORTABLE_GIT_SOURCE_PAGE}`,
    '',
  ].join('\n');
}

export function stageRuntimeArchive({
  sourceFile,
  destDir = DEFAULT_DEST_DIR,
  version = PORTABLE_GIT_VERSION,
  tag = PORTABLE_GIT_TAG,
  expectedSha256 = PORTABLE_GIT_SHA256,
}) {
  if (!fs.existsSync(sourceFile)) {
    throw new Error(`Missing PortableGit archive: ${sourceFile}`);
  }
  const actualSha256 = verifySha256(sourceFile, expectedSha256);
  fs.mkdirSync(destDir, { recursive: true });
  const destSfx = path.join(destDir, 'PortableGit-sfx.exe');
  fs.copyFileSync(sourceFile, destSfx);
  fs.writeFileSync(
    path.join(destDir, 'manifest.json'),
    `${JSON.stringify(
      {
        version,
        tag,
        filename: PORTABLE_GIT_FILENAME,
        sha256: actualSha256,
        entryBash: 'bin\\bash.exe',
        entryGit: 'cmd\\git.exe',
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  fs.writeFileSync(path.join(destDir, 'NOTICE-PortableGit.txt'), renderPortableGitNotice(), 'utf8');
  return { destSfx, sha256: actualSha256 };
}

async function ensureCachedArchive({
  localOverride = process.env.AITER_PORTABLE_GIT_LOCAL,
  cacheDir = DEFAULT_CACHE_DIR,
  url = PORTABLE_GIT_URL,
  expectedSha256 = PORTABLE_GIT_SHA256,
} = {}) {
  if (localOverride?.trim()) {
    const resolved = path.resolve(localOverride.trim());
    verifySha256(resolved, expectedSha256);
    return resolved;
  }
  fs.mkdirSync(cacheDir, { recursive: true });
  const cachedFile = path.join(cacheDir, PORTABLE_GIT_FILENAME);
  if (fs.existsSync(cachedFile)) {
    try {
      verifySha256(cachedFile, expectedSha256);
      return cachedFile;
    } catch {
      fs.rmSync(cachedFile, { force: true });
    }
  }
  console.log(`==> Downloading ${PORTABLE_GIT_FILENAME} (${PORTABLE_GIT_TAG})...`);
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to download PortableGit (${response.status} ${response.statusText})`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  const tmpFile = `${cachedFile}.tmp-${process.pid}`;
  fs.writeFileSync(tmpFile, bytes);
  try {
    verifySha256(tmpFile, expectedSha256);
    fs.renameSync(tmpFile, cachedFile);
  } catch (err) {
    fs.rmSync(tmpFile, { force: true });
    throw err;
  }
  return cachedFile;
}

export async function main() {
  const sourceFile = await ensureCachedArchive();
  const res = stageRuntimeArchive({ sourceFile });
  console.log(`==> Staged PortableGit SFX at ${res.destSfx} (sha256: ${res.sha256})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
