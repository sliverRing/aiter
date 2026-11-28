import { describe, expect, it, vi } from 'vitest';

import type { SshHostConfig } from '@/core/contracts/generated';
import {
  isLikelyGitSshTarget,
  parseSshCommand,
  resolveAndSavePastedSshCommand,
  resolveHostDisplayTarget,
} from './sshCommandParser';

describe('sshCommandParser', () => {
  it('parses full ssh cli commands with port, key, jump host, and user@host', () => {
    const parsed = parseSshCommand('ssh -p 2222 -i ~/.ssh/id_ed25519 -J bastion deploy@10.0.1.8');
    expect(parsed).toEqual({
      name: '10.0.1.8',
      host: '10.0.1.8',
      port: 2222,
      username: 'deploy',
      authMethod: 'privateKey',
      privateKeyPath: '~/.ssh/id_ed25519',
      jumpHostHint: 'bastion',
    });
  });

  it('parses bare user@host, -l user, and ssh:// URIs', () => {
    expect(parseSshCommand('ubuntu@prod.example.com')).toMatchObject({
      host: 'prod.example.com',
      username: 'ubuntu',
      port: 22,
    });
    expect(parseSshCommand('ssh -l ops -o StrictHostKeyChecking=no 192.168.1.10')).toMatchObject({
      host: '192.168.1.10',
      username: 'ops',
      port: 22,
    });
    expect(parseSshCommand('ssh://admin@db.internal:2202')).toMatchObject({
      host: 'db.internal',
      username: 'admin',
      port: 2202,
    });
    expect(parseSshCommand('   ')).toBeNull();
  });

  it('formats host target cleanly with optional user and non-22 port', () => {
    expect(resolveHostDisplayTarget({ username: 'deploy', host: 'api.local', port: 2222 })).toBe(
      'deploy@api.local:2222',
    );
    expect(resolveHostDisplayTarget({ username: '', host: 'bastion', port: 22 })).toBe('bastion');
  });

  it('preserves -J jumpHostId and classifies Git SSH hosts as git-identity on paste', async () => {
    const bastion: SshHostConfig = {
      id: 'host-bastion-1',
      name: 'bastion',
      group: null,
      host: '10.0.0.1',
      port: 22,
      username: 'ops',
      authMethod: 'agent',
      privateKeyPath: null,
      secretRefId: null,
      jumpHostId: null,
      defaultRemoteDir: null,
      envTag: null,
      env: null,
      source: 'aiter',
      role: 'bastion',
      roleOverride: 'bastion',
      pinnedProjectRoots: [],
      workbenchVisible: true,
      lastConnectedAtMs: null,
    };
    const saveMock = vi.fn(async (req) => ({ ...req.host, id: 'saved-1' }));
    const savedApp = await resolveAndSavePastedSshCommand(
      'ssh -J bastion deploy@10.0.1.9',
      [bastion],
      saveMock,
    );
    expect(savedApp?.jumpHostId).toBe('host-bastion-1');
    expect(savedApp?.role).toBe('server');

    const parsedGit = parseSshCommand('ssh -T git@github.com');
    expect(parsedGit && isLikelyGitSshTarget('ssh -T git@github.com', parsedGit)).toBe(true);
    const savedGit = await resolveAndSavePastedSshCommand('ssh -T git@github.com', [], saveMock);
    expect(savedGit?.role).toBe('git-identity');
    expect(savedGit?.username).toBe('git');
  });
});
