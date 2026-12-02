import { describe, expect, it } from 'vitest';

import { parseSshCommand } from './sshCommandParser';

describe('parseSshCommand', () => {
  it('preserves backslashes in quoted and unquoted Windows private key paths', () => {
    const quoted = parseSshCommand(
      'ssh -p 2222 -i "C:\\Users\\Alice Smith\\.ssh\\id_ed25519" deploy@10.0.1.8',
    );
    expect(quoted).toMatchObject({
      host: '10.0.1.8',
      port: 2222,
      username: 'deploy',
      authMethod: 'privateKey',
      privateKeyPath: 'C:\\Users\\Alice Smith\\.ssh\\id_ed25519',
    });

    const unquoted = parseSshCommand('ssh -i ~\\.ssh\\id_rsa ubuntu@prod.example.com');
    expect(unquoted).toMatchObject({
      host: 'prod.example.com',
      port: 22,
      username: 'ubuntu',
      authMethod: 'privateKey',
      privateKeyPath: '~\\.ssh\\id_rsa',
    });

    const escapedSpace = parseSshCommand('ssh -i /Users/alice/my\\ key/id_ed25519 dev@box');
    expect(escapedSpace?.privateKeyPath).toBe('/Users/alice/my key/id_ed25519');
  });
});
