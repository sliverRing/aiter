import { describe, expect, it } from 'vitest';

import {
  formatSftpVirtualRoot,
  isInteractiveWorkspace,
  parseSftpVirtualRoot,
  resolveEffectivePathForRoot,
} from './sftpVirtualRoot';

describe('sftpVirtualRoot', () => {
  it('formats and parses sftp:// virtual roots accurately', () => {
    const root = formatSftpVirtualRoot('ssh-config:prod-edge', '/etc/nginx/');
    expect(root).toBe('sftp://ssh-config:prod-edge/etc/nginx');
    expect(parseSftpVirtualRoot(root)).toEqual({
      hostId: 'ssh-config:prod-edge',
      remoteRoot: '/etc/nginx',
    });
    expect(parseSftpVirtualRoot('sftp://host-1/')).toEqual({
      hostId: 'host-1',
      remoteRoot: '/',
    });
  });

  it('recognizes standalone ssh-workbench and database-workbench as interactive workspaces', () => {
    expect(isInteractiveWorkspace('welcome', null)).toBe(false);
    expect(isInteractiveWorkspace('ssh-workbench', null)).toBe(true);
    expect(isInteractiveWorkspace('database-workbench', null)).toBe(true);
    expect(isInteractiveWorkspace('scratch-home', null)).toBe(true);
    expect(isInteractiveWorkspace('local-project', '/tmp/demo')).toBe(true);
  });

  it('resolves clean remote POSIX paths from sftp:// virtual roots without leaking scheme', () => {
    expect(resolveEffectivePathForRoot('sftp://prod-1/srv/app', 'config/nginx.conf')).toBe(
      '/srv/app/config/nginx.conf',
    );
    expect(resolveEffectivePathForRoot('sftp://prod-1/', 'etc/hosts')).toBe('/etc/hosts');
    expect(resolveEffectivePathForRoot('/Users/dev/project', './src/main.rs')).toBe(
      '/Users/dev/project/src/main.rs',
    );
  });
});
