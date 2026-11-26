const ESC = String.fromCharCode(0x1b);
const BRACKETED_PASTE_START = `${ESC}[200~`;
const BRACKETED_PASTE_END = `${ESC}[201~`;
const SOFT_NEWLINE_RE = new RegExp(`${ESC}\\[13;\\d+u|${ESC}\\r`, 'g');
const CSI_OR_ESC_RE = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]|${ESC}O.|${ESC}.`, 'g');

const IGNORED_SHORT_TOKENS = new Set([
  'y',
  'n',
  'yes',
  'no',
  'ok',
  'q',
  'exit',
  'quit',
  'clear',
  'ls',
  'pwd',
]);

const MAX_PROMPT_TITLE_CODE_POINTS = 40;

export function summarizePromptForTitle(raw: string): string | null {
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (normalized.length < 2) return null;
  if (normalized.startsWith('/')) return null;
  const lower = normalized.toLowerCase();
  if (IGNORED_SHORT_TOKENS.has(lower) || /^\d+$/.test(normalized)) {
    return null;
  }
  const chars = Array.from(normalized);
  if (chars.length <= MAX_PROMPT_TITLE_CODE_POINTS) {
    return normalized;
  }
  return `${chars
    .slice(0, MAX_PROMPT_TITLE_CODE_POINTS - 1)
    .join('')
    .trimEnd()}…`;
}

export interface PromptTitleTracker {
  feed: (input: string) => void;
  reset: () => void;
}

/**
 * Tracks user input sent to a non-scanner AI CLI (such as Antigravity CLI) and
 * extracts the first meaningful prompt line when submitted with Enter.
 */
export function createPromptTitleTracker(
  onCommitPromptTitle: (title: string) => void,
): PromptTitleTracker {
  let buffer = '';

  return {
    feed: (rawInput: string) => {
      if (!rawInput) return;
      let hadPaste = false;
      if (rawInput.includes(BRACKETED_PASTE_START)) {
        hadPaste = true;
      }
      const cleaned = rawInput
        .split(BRACKETED_PASTE_START)
        .join('')
        .split(BRACKETED_PASTE_END)
        .join('')
        .replace(SOFT_NEWLINE_RE, ' ')
        .replace(CSI_OR_ESC_RE, '');

      for (const ch of Array.from(cleaned)) {
        if (ch === '\x03' || ch === '\x15') {
          buffer = '';
          continue;
        }
        if (ch === '\x7f' || ch === '\x08') {
          const codePoints = Array.from(buffer);
          codePoints.pop();
          buffer = codePoints.join('');
          continue;
        }
        if (ch === '\r' || ch === '\n') {
          if (hadPaste) {
            buffer += ' ';
            continue;
          }
          const summary = summarizePromptForTitle(buffer);
          buffer = '';
          if (summary) {
            onCommitPromptTitle(summary);
          }
          continue;
        }
        if (ch >= ' ') {
          buffer += ch;
        }
      }
    },
    reset: () => {
      buffer = '';
    },
  };
}
