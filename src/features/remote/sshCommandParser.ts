import type { SshAuthMethod, SshHostConfig, SshHostSaveRequest } from '@/core/contracts/generated';

export interface ParsedSshCommand {
  name?: string | undefined;
  host: string;
  port: number;
  username: string;
  authMethod?: SshAuthMethod | undefined;
  privateKeyPath?: string | undefined;
  jumpHostHint?: string | undefined;
}

function tokenizeShellArgs(raw: string): string[] {
  const input = raw.trim();
  const tokens: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i] ?? '';
    const next = input[i + 1] ?? '';

    if (quote === '"') {
      if (ch === '\\' && next === '"') {
        cur += '"';
        i += 1;
        continue;
      }
      if (ch === '"') {
        quote = null;
        continue;
      }
      cur += ch;
      continue;
    }

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
        continue;
      }
      cur += ch;
      continue;
    }

    if (ch === '\\' && (next === ' ' || next === '\t' || next === '"' || next === "'")) {
      cur += next;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur.length > 0) {
        tokens.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (cur.length > 0) tokens.push(cur);
  return tokens;
}

export function parseSshCommand(rawInput: string): ParsedSshCommand | null {
  const tokens = tokenizeShellArgs(rawInput);
  if (tokens.length === 0) return null;

  let idx = 0;
  if (tokens[0]?.toLowerCase() === 'ssh') {
    idx = 1;
  }

  let port = 22;
  let userFlag = '';
  let privateKeyPath: string | undefined;
  let jumpHostHint: string | undefined;
  let targetToken = '';

  const FLAGS_WITH_VALUE = new Set([
    '-p',
    '-i',
    '-l',
    '-J',
    '-F',
    '-o',
    '-b',
    '-c',
    '-D',
    '-L',
    '-R',
    '-W',
  ]);

  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (!tok) {
      idx += 1;
      continue;
    }
    if (tok === '-p' && tokens[idx + 1]) {
      const parsed = Number.parseInt(tokens[idx + 1] ?? '', 10);
      if (Number.isFinite(parsed) && parsed > 0 && parsed <= 65535) port = parsed;
      idx += 2;
      continue;
    }
    if (tok.startsWith('-p') && tok.length > 2) {
      const parsed = Number.parseInt(tok.slice(2), 10);
      if (Number.isFinite(parsed) && parsed > 0 && parsed <= 65535) port = parsed;
      idx += 1;
      continue;
    }
    if (tok === '-l' && tokens[idx + 1]) {
      userFlag = tokens[idx + 1] ?? '';
      idx += 2;
      continue;
    }
    if (tok === '-i' && tokens[idx + 1]) {
      privateKeyPath = tokens[idx + 1];
      idx += 2;
      continue;
    }
    if (tok === '-J' && tokens[idx + 1]) {
      jumpHostHint = tokens[idx + 1];
      idx += 2;
      continue;
    }
    if (FLAGS_WITH_VALUE.has(tok) && tokens[idx + 1]) {
      idx += 2;
      continue;
    }
    if (tok.startsWith('-')) {
      idx += 1;
      continue;
    }
    if (!targetToken) {
      targetToken = tok;
    }
    idx += 1;
  }

  if (!targetToken) return null;

  let parsedTarget = targetToken;
  if (parsedTarget.startsWith('ssh://')) {
    parsedTarget = parsedTarget.slice(6);
  }
  const slashIdx = parsedTarget.indexOf('/');
  if (slashIdx >= 0) {
    parsedTarget = parsedTarget.slice(0, slashIdx);
  }

  let username = userFlag;
  let hostPart = parsedTarget;
  const atIdx = parsedTarget.lastIndexOf('@');
  if (atIdx > 0) {
    username = parsedTarget.slice(0, atIdx);
    hostPart = parsedTarget.slice(atIdx + 1);
  }

  const colonIdx = hostPart.lastIndexOf(':');
  if (colonIdx > 0 && !hostPart.includes('[')) {
    const maybePort = Number.parseInt(hostPart.slice(colonIdx + 1), 10);
    if (Number.isFinite(maybePort) && maybePort > 0 && maybePort <= 65535) {
      port = maybePort;
      hostPart = hostPart.slice(0, colonIdx);
    }
  }
  hostPart = hostPart.replace(/^\[|\]$/g, '').trim();
  if (!hostPart) return null;

  const authMethod: SshAuthMethod | undefined = privateKeyPath ? 'privateKey' : undefined;
  return {
    name: hostPart,
    host: hostPart,
    port,
    username,
    ...(authMethod ? { authMethod } : {}),
    ...(privateKeyPath ? { privateKeyPath } : {}),
    ...(jumpHostHint ? { jumpHostHint } : {}),
  };
}

export function resolveHostDisplayTarget(
  host: Pick<SshHostConfig, 'username' | 'host' | 'port'>,
): string {
  const userPrefix = host.username.trim() ? `${host.username.trim()}@` : '';
  const portSuffix = host.port !== 22 ? `:${host.port}` : '';
  return `${userPrefix}${host.host}${portSuffix}`;
}

const GIT_FORGE_HOST_RE =
  /(?:^|\.)(?:github\.com|gitlab\.[a-z.]+|bitbucket\.org|gitee\.com|codeberg\.org|ssh\.dev\.azure\.com)$/i;

export function isLikelyGitSshTarget(rawInput: string, parsed: ParsedSshCommand): boolean {
  const user = parsed.username.trim().toLowerCase();
  if (user === 'git' && GIT_FORGE_HOST_RE.test(parsed.host)) return true;
  if (/\bssh\b[^;|&\n]*\s-T\b/.test(rawInput) && user === 'git') return true;
  return false;
}

export async function resolveAndSavePastedSshCommand(
  rawInput: string,
  hosts: readonly SshHostConfig[],
  saveHost: (req: SshHostSaveRequest) => Promise<SshHostConfig>,
): Promise<SshHostConfig | null> {
  const parsed = parseSshCommand(rawInput);
  if (!parsed) return null;

  const jumpHost = parsed.jumpHostHint
    ? hosts.find(
        (h) =>
          h.id === parsed.jumpHostHint ||
          h.name.toLowerCase() === parsed.jumpHostHint?.toLowerCase() ||
          h.host.toLowerCase() === parsed.jumpHostHint?.toLowerCase() ||
          resolveHostDisplayTarget(h).toLowerCase() === parsed.jumpHostHint?.toLowerCase(),
      )
    : undefined;

  const existing = hosts.find(
    (h) =>
      h.host.toLowerCase() === parsed.host.toLowerCase() &&
      h.port === parsed.port &&
      (!parsed.username || h.username === parsed.username) &&
      (!jumpHost || h.jumpHostId === jumpHost.id),
  );
  if (existing) return existing;

  const isGit = isLikelyGitSshTarget(rawInput, parsed);
  return saveHost({
    host: {
      id: '',
      name: parsed.name || parsed.host,
      group: null,
      host: parsed.host,
      port: parsed.port,
      username: parsed.username || (isGit ? 'git' : 'root'),
      authMethod: parsed.authMethod ?? 'agent',
      privateKeyPath: parsed.privateKeyPath ?? null,
      secretRefId: null,
      jumpHostId: jumpHost?.id ?? null,
      defaultRemoteDir: null,
      envTag: null,
      env: null,
      source: 'aiter',
      role: isGit ? 'git-identity' : 'server',
      roleOverride: isGit ? 'git-identity' : null,
      pinnedProjectRoots: [],
      workbenchVisible: true,
      lastConnectedAtMs: null,
    },
    secretValue: null,
    clearSecret: false,
  });
}
