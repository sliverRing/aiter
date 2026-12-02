import { createTranslator } from '@/core/i18n';

export type Osc133Signal =
  | { kind: 'A' }
  | { kind: 'B' }
  | { kind: 'C'; cmdline: string | null }
  | { kind: 'D'; exitCode: number | null };

function decodeUriSafe(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw.replace(/%(?:[0-9a-fA-F]{2})+/g, (seq) => {
      try {
        return decodeURIComponent(seq);
      } catch {
        return seq;
      }
    });
  }
}

export function normalizePosixPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= 1) return trimmed;
  return trimmed.replace(/\/+$/, '') || '/';
}

export function isLocalOsc7Host(host: string, localHostname?: string | null | undefined): boolean {
  const normalized = host.trim().replace(/\.+$/, '').toLowerCase();
  if (
    !normalized ||
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1'
  ) {
    return true;
  }
  const localNorm = localHostname?.trim().replace(/\.+$/, '').toLowerCase() ?? '';
  if (!localNorm) return false;
  if (normalized === localNorm) return true;
  const hostShort = normalized.split('.')[0] ?? '';
  const localShort = localNorm.split('.')[0] ?? '';
  return Boolean(hostShort) && hostShort === localShort;
}

function defaultIsWindowsHost(): boolean {
  return typeof navigator !== 'undefined' && /Win/i.test(navigator.platform || navigator.userAgent);
}

export function normalizeLocalFsPath(raw: string, normalizeMsys = defaultIsWindowsHost()): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withoutVerbatim = trimmed.replace(/^(?:\\\\\?\\|\/\/\?\/)/, '');
  const slash = withoutVerbatim.replace(/\\/g, '/');
  if (normalizeMsys) {
    const msys = slash.match(/^\/([A-Za-z])(\/.*|$)/);
    if (msys?.[1]) {
      const tail = (msys[2] || '/').replace(/\/+$/, '');
      return tail ? `${msys[1].toUpperCase()}:${tail}` : `${msys[1].toUpperCase()}:/`;
    }
  }
  const winDrive = slash.match(/^\/?([A-Za-z]):(\/.*|$)/);
  if (winDrive?.[1]) {
    const tail = (winDrive[2] || '/').replace(/\/+$/, '');
    return tail ? `${winDrive[1].toUpperCase()}:${tail}` : `${winDrive[1].toUpperCase()}:/`;
  }
  return normalizePosixPath(slash);
}

export function isSameOrSubPath(candidate: string, root: string): boolean {
  const rawRoot = root
    .trim()
    .replace(/^(?:\\\\\?\\|\/\/\?\/)/, '')
    .replace(/\\/g, '/');
  const isWinRoot = /^[A-Za-z]:\//.test(rawRoot) || defaultIsWindowsHost();
  const normCand = normalizeLocalFsPath(candidate, isWinRoot);
  const normRoot = normalizeLocalFsPath(root, isWinRoot);
  if (!normCand || !normRoot) return false;
  const bothWin = /^[A-Za-z]:\//.test(normCand) && /^[A-Za-z]:\//.test(normRoot);
  const cmpCand = bothWin ? normCand.toLowerCase() : normCand;
  const cmpRoot = bothWin ? normRoot.toLowerCase() : normRoot;
  if (cmpCand === cmpRoot) return true;
  if (cmpRoot === '/' || /^[A-Za-z]:\/$/.test(cmpRoot)) {
    return cmpCand.startsWith(cmpRoot);
  }
  return cmpCand.startsWith(`${cmpRoot}/`);
}

export function parseOsc7Payload(
  payload: string,
  localHostname?: string | null | undefined,
  isWindows = defaultIsWindowsHost(),
): string | null {
  const trimmed = payload.trim();
  if (!trimmed.startsWith('file://')) return null;
  const afterScheme = trimmed.slice(7);
  const slashIdx = afterScheme.indexOf('/');
  if (slashIdx === -1) return null;
  const host = afterScheme.slice(0, slashIdx);
  if (!isLocalOsc7Host(host, localHostname)) return null;
  const decoded = decodeUriSafe(afterScheme.slice(slashIdx));
  const winDrive = decoded.match(/^\/([A-Za-z]):(\/.*|$)/);
  if (winDrive?.[1]) {
    const tail = (winDrive[2] || '/').replace(/\/+$/, '');
    return tail ? `${winDrive[1].toUpperCase()}:${tail}` : `${winDrive[1].toUpperCase()}:/`;
  }
  if (isWindows) {
    const msysDrive = decoded.match(/^\/([A-Za-z])(\/.*|$)/);
    if (msysDrive?.[1]) {
      const tail = (msysDrive[2] || '/').replace(/\/+$/, '');
      return tail ? `${msysDrive[1].toUpperCase()}:${tail}` : `${msysDrive[1].toUpperCase()}:/`;
    }
  }
  const normalized = normalizePosixPath(decoded);
  return normalized.startsWith('/') ? normalized : null;
}

export function parseOsc133Payload(payload: string): Osc133Signal | null {
  const trimmed = payload.trim();
  if (!trimmed) return null;
  const semiIdx = trimmed.indexOf(';');
  const code = (semiIdx === -1 ? trimmed : trimmed.slice(0, semiIdx)).trim().toUpperCase();
  const tail = semiIdx === -1 ? '' : trimmed.slice(semiIdx + 1);

  if (code === 'A') return { kind: 'A' };
  if (code === 'B') return { kind: 'B' };

  if (code === 'C') {
    let cmdline: string | null = null;
    for (const part of tail.split(';')) {
      if (part.startsWith('cmdline_url=')) {
        const decoded = decodeUriSafe(part.slice(12)).trim();
        if (decoded) cmdline = decoded;
        break;
      }
      if (part.startsWith('cmdline=')) {
        const raw = part.slice(8).trim();
        if (raw) cmdline = raw;
        break;
      }
    }
    return { kind: 'C', cmdline };
  }

  if (code === 'D') {
    const firstParam = tail.split(';')[0]?.trim() ?? '';
    const exitCode = /^-?\d+$/.test(firstParam) ? Number.parseInt(firstParam, 10) : null;
    return { kind: 'D', exitCode };
  }

  return null;
}

export function formatRelativeCwd(cwd: string | null | undefined, projectRoot: string): string {
  if (!cwd) return '';
  const cleanCwd = normalizePosixPath(cwd.replace(/\\/g, '/'));
  const cleanRoot = normalizePosixPath(projectRoot.replace(/\\/g, '/'));
  if (!cleanCwd) return '';
  const isWinPair = /^[A-Za-z]:\//.test(cleanCwd) && /^[A-Za-z]:\//.test(cleanRoot);
  const cmpCwd = isWinPair ? cleanCwd.toLowerCase() : cleanCwd;
  const cmpRoot = isWinPair ? cleanRoot.toLowerCase() : cleanRoot;
  if (cmpCwd === cmpRoot) return '';
  if (cleanRoot && cleanRoot !== '/' && cmpCwd.startsWith(`${cmpRoot}/`)) {
    return cleanCwd.slice(cleanRoot.length + 1);
  }
  const segments = cleanCwd.split('/').filter(Boolean);
  if (segments.length <= 2) return cleanCwd;
  return `…/${segments.slice(-2).join('/')}`;
}

export function isAbsoluteOscCwd(cwd: string): boolean {
  return /^(\/|[A-Za-z]:[\\/])/.test(cwd);
}

export function formatFailedCommandDiagnostic(opts: {
  command: string;
  exitCode: number;
  cwd: string;
  output: string;
  locale: 'zh-CN' | 'en-US';
}): string {
  const t = createTranslator(opts.locale);
  const cmd = opts.command.trim() || t('diagnostic.shellFallback');
  const tailLines = opts.output.replace(/\r\n/g, '\n').split('\n').slice(-80).join('\n').trimEnd();
  const clipped = tailLines.length > 6000 ? tailLines.slice(-6000) : tailLines;
  const bodyBlock = clipped || t('diagnostic.noOutput');
  return [
    t('diagnostic.failedHeader'),
    t('diagnostic.command', { cmd }),
    t('diagnostic.exitCode', { code: opts.exitCode }),
    t('diagnostic.cwd', { cwd: opts.cwd }),
    t('diagnostic.output'),
    '```',
    bodyBlock,
    '```',
  ].join('\n');
}
