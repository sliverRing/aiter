import { describe, expect, it } from 'vitest';

import { parseSshCommand, resolveHostDisplayTarget } from './sshCommandParser';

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
});
