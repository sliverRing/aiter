export type OscDynamicColorCode = 10 | 11 | 12;

export interface OscDynamicColors {
  foreground: string;
  background: string;
  cursor?: string | undefined;
}

export function formatOscColorReply(code: OscDynamicColorCode, hex: string): string | null {
  const clean = hex.trim().replace(/^#/, '');
  let r: string;
  let g: string;
  let b: string;
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    r = clean.slice(0, 2).toLowerCase();
    g = clean.slice(2, 4).toLowerCase();
    b = clean.slice(4, 6).toLowerCase();
  } else if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    r = `${clean.charAt(0)}${clean.charAt(0)}`.toLowerCase();
    g = `${clean.charAt(1)}${clean.charAt(1)}`.toLowerCase();
    b = `${clean.charAt(2)}${clean.charAt(2)}`.toLowerCase();
  } else {
    return null;
  }
  return `\x1b]${code};rgb:${r}${r}/${g}${g}/${b}${b}\x1b\\`;
}

/**
 * Formats one or more XParseColor replies for OSC 10/11/12 queries, including
 * chained queries such as `OSC 10;?;?;?` (foreground, background, cursor).
 */
export function formatOscColorReplies(
  startCode: OscDynamicColorCode,
  payload: string,
  colors: OscDynamicColors,
): string[] {
  const parts = payload.split(';');
  if (parts.length === 0 || !parts.every((part) => part.trim() === '?')) {
    return [];
  }

  const replies: string[] = [];
  for (let offset = 0; offset < parts.length; offset += 1) {
    const code = startCode + offset;
    if (code !== 10 && code !== 11 && code !== 12) break;
    const hex =
      code === 10
        ? colors.foreground
        : code === 11
          ? colors.background
          : (colors.cursor ?? colors.foreground);
    const reply = formatOscColorReply(code, hex);
    if (reply) replies.push(reply);
  }
  return replies;
}

export function resolveColorFgBg(mode: 'dark' | 'light'): string {
  return mode === 'light' ? '0;15' : '15;0';
}

function formatRgbBodyFromHex(hex: string): string | null {
  const clean = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    const r = clean.slice(0, 2).toLowerCase();
    const g = clean.slice(2, 4).toLowerCase();
    const b = clean.slice(4, 6).toLowerCase();
    return `rgb:${r}${r}/${g}${g}/${b}${b}`;
  }
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    const r = `${clean.charAt(0)}${clean.charAt(0)}`.toLowerCase();
    const g = `${clean.charAt(1)}${clean.charAt(1)}`.toLowerCase();
    const b = `${clean.charAt(2)}${clean.charAt(2)}`.toLowerCase();
    return `rgb:${r}${r}/${g}${g}/${b}${b}`;
  }
  return null;
}

/**
 * Answers single or chained `OSC 4;<idx>;?` ANSI 256-color queries used by
 * Charm/Lipgloss, BubbleTea, OpenCode, Neovim, bat, and delta.
 */
export function formatOsc4ColorReplies(
  payload: string,
  resolveAnsi: (index: number) => string | null,
): string[] {
  const parts = payload.split(';');
  if (parts.length < 2 || parts.length % 2 !== 0) return [];
  const replies: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const rawIdx = parts[i]?.trim() ?? '';
    const query = parts[i + 1]?.trim() ?? '';
    if (!/^\d+$/.test(rawIdx) || query !== '?') return [];
    const idx = Number.parseInt(rawIdx, 10);
    if (idx < 0 || idx > 255) return [];
    const hex = resolveAnsi(idx);
    const rgb = hex ? formatRgbBodyFromHex(hex) : null;
    if (rgb) {
      replies.push(`\x1b]4;${idx};${rgb}\x1b\\`);
    }
  }
  return replies;
}

function encodeHexAscii(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    out += text.charCodeAt(i).toString(16).padStart(2, '0');
  }
  return out;
}

function decodeHexAscii(hex: string): string | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  let out = '';
  for (let i = 0; i < hex.length; i += 2) {
    out += String.fromCharCode(Number.parseInt(hex.slice(i, i + 2), 16));
  }
  return out;
}

const XTGETTCAP_CAPABILITIES: Readonly<Record<string, string>> = {
  TN: 'xterm-256color',
  Co: '256',
  RGB: '8/8/8',
  Tc: '',
  Sync: '\x1b[?2026$p',
  Ms: '\x1b]52;%p1%s;%p2%s\x07',
  Smulx: '\x1b[4:%p1%dm',
  Setulc: '\x1b[58:2::%p1%{65536}%/%d:%p1%{256}%/%{255}%&%d:%p1%{255}%&%dm',
  Cs: '\x1b]12;%p1%s\x07',
  Cr: '\x1b]112\x07',
  Se: '\x1b[2 q',
  Ss: '\x1b[%p1%d q',
};

/**
 * Answers `DCS + q <hex>;... ST` (`XTGETTCAP`) queries from tmux, neovim, fish,
 * helix, and TUI CLIs so TrueColor, OSC 52, Sync Output, and undercurls activate.
 */
export function formatXtgettcapReplies(payload: string): string[] {
  const tokens = payload
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (tokens.length === 0) return [];
  const replies: string[] = [];
  for (const hexName of tokens) {
    const capName = decodeHexAscii(hexName);
    if (capName === null) continue;
    const normalizedHex = encodeHexAscii(capName);
    if (Object.hasOwn(XTGETTCAP_CAPABILITIES, capName)) {
      const val = XTGETTCAP_CAPABILITIES[capName] ?? '';
      const encodedVal = val.length > 0 ? `=${encodeHexAscii(val)}` : '';
      replies.push(`\x1bP1+r${normalizedHex}${encodedVal}\x1b\\`);
    } else {
      replies.push(`\x1bP0+r${normalizedHex}\x1b\\`);
    }
  }
  return replies;
}
