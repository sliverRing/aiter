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
