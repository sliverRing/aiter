export function formatOscColorReply(code: 10 | 11, hex: string): string | null {
  const clean = hex.trim().replace(/^#/, '');
  let normalized = '';
  if (clean.length === 3 && /^[0-9a-fA-F]{3}$/.test(clean)) {
    const [r, g, b] = clean;
    normalized = `${r}${r}${g}${g}${b}${b}`;
  } else if (clean.length === 6 && /^[0-9a-fA-F]{6}$/.test(clean)) {
    normalized = clean;
  } else {
    return null;
  }
  const lower = normalized.toLowerCase();
  const r = lower.slice(0, 2);
  const g = lower.slice(2, 4);
  const b = lower.slice(4, 6);
  return `\x1b]${code};rgb:${r}${r}/${g}${g}/${b}${b}\x1b\\`;
}

export function resolveColorFgBg(mode: 'dark' | 'light'): string {
  return mode === 'light' ? '0;15' : '15;0';
}
