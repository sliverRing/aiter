export type SshSplitRightGuard =
  | { status: 'hidden' }
  | { status: 'redundant-launcher' }
  | { status: 'disabled'; reason: 'max-panes' | 'no-space' }
  | { status: 'enabled' };

export interface ParsedSftpVirtualRoot {
  hostId: string;
  remoteRoot: string;
}

export function formatSftpVirtualRoot(hostId: string, remoteRoot: string): string {
  const trimmed = remoteRoot.trim();
  const norm =
    !trimmed || trimmed === '/'
      ? '/'
      : trimmed.startsWith('/')
        ? trimmed.replace(/\/+$/, '') || '/'
        : `/${trimmed.replace(/\/+$/, '')}`;
  return `sftp://${hostId.trim()}${norm}`;
}

export function parseSftpVirtualRoot(raw: string | null | undefined): ParsedSftpVirtualRoot | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('sftp://')) return null;
  const rest = trimmed.slice('sftp://'.length);
  if (!rest || rest.startsWith('/')) return null;
  const slashIdx = rest.indexOf('/');
  if (slashIdx < 0) {
    return { hostId: rest, remoteRoot: '/' };
  }
  const hostId = rest.slice(0, slashIdx);
  const remotePart = rest.slice(slashIdx);
  const remoteRoot = remotePart === '/' ? '/' : remotePart.replace(/\/+$/, '') || '/';
  return { hostId, remoteRoot };
}

export function isRemoteFsRoot(
  workspaceKind: string,
  projectRoot: string | null | undefined,
): boolean {
  return workspaceKind === 'remote-sftp' || Boolean(projectRoot?.startsWith('sftp://'));
}

export function isInteractiveWorkspace(
  workspaceKind: string,
  projectRoot: string | null | undefined,
): boolean {
  return (
    (projectRoot !== null && projectRoot !== undefined) ||
    workspaceKind === 'scratch-home' ||
    workspaceKind === 'database-workbench' ||
    workspaceKind === 'ssh-workbench'
  );
}

export function resolveEffectivePathForRoot(root: string, relPath: string): string {
  const cleanRel = relPath
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '');
  const parsedSftp = parseSftpVirtualRoot(root);
  const rawBase = parsedSftp ? parsedSftp.remoteRoot : root.replace(/\\/g, '/');
  const base =
    rawBase === '/' || /^[A-Za-z]:\/$/.test(rawBase)
      ? rawBase
      : /^[A-Za-z]:$/.test(rawBase)
        ? `${rawBase}/`
        : rawBase.replace(/\/+$/, '') || '/';
  if (!cleanRel) return base;
  return base === '/' || /^[A-Za-z]:\/$/.test(base) ? `${base}${cleanRel}` : `${base}/${cleanRel}`;
}
