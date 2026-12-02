export function stripWindowsVerbatimPrefix(raw: string): string {
  if (raw.startsWith('\\\\?\\UNC\\')) {
    return `\\\\${raw.slice('\\\\?\\UNC\\'.length)}`;
  }
  if (raw.startsWith('//?/UNC/')) {
    return `//${raw.slice('//?/UNC/'.length)}`;
  }
  if (raw.startsWith('\\\\?\\') || raw.startsWith('//?/')) {
    return raw.slice(4);
  }
  return raw;
}

export function isWindowsFsPath(raw: string): boolean {
  const clean = stripWindowsVerbatimPrefix(raw.trim());
  return /^[A-Za-z]:(?:[\\/]|$)/.test(clean) || /^(\\\\|\/\/)[^\\/\s]+[\\/][^\\/\s]+/.test(clean);
}

export function isAbsoluteFsPath(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  return trimmed.startsWith('/') || isWindowsFsPath(trimmed);
}

export function pathKey(raw: string | null | undefined): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return '';
  if (trimmed.startsWith('sftp://')) {
    const rest = trimmed.slice('sftp://'.length);
    const slashIdx = rest.indexOf('/');
    if (slashIdx < 0) return trimmed;
    const host = rest.slice(0, slashIdx);
    const tail = rest.slice(slashIdx);
    return `sftp://${host}${tail === '/' ? '/' : tail.replace(/\/+$/, '') || '/'}`;
  }
  const clean = stripWindowsVerbatimPrefix(trimmed);
  const slash = clean.replace(/\\/g, '/');
  const winDrive = slash.match(/^([A-Za-z]):(\/.*|$)/);
  if (winDrive?.[1]) {
    const drive = winDrive[1].toLowerCase();
    const rest = (winDrive[2] || '/').replace(/\/+$/, '').toLowerCase();
    return rest ? `${drive}:${rest}` : `${drive}:/`;
  }
  const unc = slash.match(/^\/\/([^/]+)\/([^/]+)(\/.*|$)/);
  if (unc?.[1] && unc[2]) {
    const rest = (unc[3] || '').replace(/\/+$/, '').toLowerCase();
    return `//${unc[1].toLowerCase()}/${unc[2].toLowerCase()}${rest}`;
  }
  if (slash === '/') return '/';
  return slash.replace(/\/+$/, '') || '/';
}

export function isSameFsPath(a: string | null | undefined, b: string | null | undefined): boolean {
  const ka = pathKey(a);
  if (!ka) return false;
  return ka === pathKey(b);
}

export function pathIncludes(list: readonly string[], target: string | null | undefined): boolean {
  const key = pathKey(target);
  if (!key) return false;
  return list.some((item) => pathKey(item) === key);
}

export function filterOutPath(
  list: readonly string[],
  target: string | null | undefined,
): string[] {
  const key = pathKey(target);
  if (!key) return [...list];
  return list.filter((item) => pathKey(item) !== key);
}

export function toRelativeFsPath(candidate: string, root: string): string | null {
  const clean = candidate.trim();
  if (!clean) return null;
  if (!isAbsoluteFsPath(clean)) {
    return clean.replace(/\\/g, '/').replace(/^\.\//, '');
  }
  const normRoot = stripWindowsVerbatimPrefix(root.trim()).replace(/\\/g, '/');
  const rootKey = pathKey(normRoot);
  const candKey = pathKey(clean);
  if (!rootKey || !candKey) return null;

  const isDriveRoot = /^[a-z]:\/$/.test(rootKey);
  if (rootKey === '/' || isDriveRoot) {
    if (!candKey.startsWith(rootKey) || candKey.length <= rootKey.length) return null;
    const strippedCand = stripWindowsVerbatimPrefix(clean).replace(/\\/g, '/');
    return strippedCand.slice(rootKey.length).replace(/^\/+/, '');
  }
  if (!candKey.startsWith(`${rootKey}/`)) return null;
  const strippedCand = stripWindowsVerbatimPrefix(clean).replace(/\\/g, '/');
  const rootPrefixLen = normRoot.replace(/\/+$/, '').length;
  return strippedCand.slice(rootPrefixLen + 1);
}

export function pathBasename(raw: string): string {
  const clean = stripWindowsVerbatimPrefix(raw.trim()).replace(/[\\/]+$/, '');
  if (!clean) {
    return raw.trim().startsWith('/') ? '/' : '';
  }
  if (/^[A-Za-z]:$/.test(clean)) return `${clean}/`;
  const parts = clean.split(/[\\/]+/);
  return parts[parts.length - 1] ?? clean;
}

export function pathDirname(raw: string): string | null {
  const clean = stripWindowsVerbatimPrefix(raw.trim()).replace(/\\/g, '/');
  if (!clean) return null;
  const noTrail =
    clean.length > 1 && !/^[A-Za-z]:\/$/.test(clean) ? clean.replace(/\/+$/, '') : clean;
  const idx = noTrail.lastIndexOf('/');
  if (idx < 0) return null;
  if (idx === 0) return '/';
  const dir = noTrail.slice(0, idx);
  if (/^[A-Za-z]:$/.test(dir)) return `${dir}/`;
  return dir;
}

export function joinFsPath(root: string, rel: string): string {
  const cleanRoot = stripWindowsVerbatimPrefix(root.trim()).replace(/\\/g, '/');
  const cleanRel = rel
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/|\/)+/, '');
  if (!cleanRel) return cleanRoot;
  if (cleanRoot === '/' || /^[A-Za-z]:\/$/.test(cleanRoot)) {
    return `${cleanRoot}${cleanRel}`;
  }
  return `${cleanRoot.replace(/\/+$/, '')}/${cleanRel}`;
}

export function resolveHomeFallback(
  homeDir: string | null | undefined,
  isWindows?: boolean,
): string {
  const trimmed = homeDir?.trim();
  if (trimmed) return trimmed;
  const win =
    isWindows ??
    (typeof navigator !== 'undefined' && /Win/i.test(navigator.platform || navigator.userAgent));
  return win ? '' : '/';
}
