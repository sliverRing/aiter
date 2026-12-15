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
  return summarizePromptForBinding(normalized);
}

export function summarizePromptForBinding(raw: string): string {
  const normalized = raw.replace(/\s+/g, ' ').trim();
  const chars = Array.from(normalized);
  if (chars.length <= MAX_PROMPT_TITLE_CODE_POINTS) {
    return normalized;
  }
  return `${chars
    .slice(0, MAX_PROMPT_TITLE_CODE_POINTS - 1)
    .join('')
    .trimEnd()}…`;
}

export function isSessionResetSlashCommand(rawLine: string): boolean {
  const trimmed = rawLine.trim().toLowerCase();
  if (!trimmed.startsWith('/')) return false;
  const cmd = trimmed.split(/\s+/)[0] ?? '';
  return cmd === '/new' || cmd === '/clear' || cmd === '/resume' || cmd === '/reset';
}

export interface PromptTitleTracker {
  feed: (input: string) => void;
  seedPendingText: (text: string) => void;
  reset: () => void;
}

/**
 * Tracks user input sent to an interactive AI CLI pane across typing, IME,
 * multi-chunk bracketed pastes, and DraftBox injections, extracting the first
 * meaningful prompt summary at the exact instant Enter is pressed.
 */
export function createPromptTitleTracker(
  onCommitPromptTitle: (title: string) => void,
  onSubmitLine?: (rawLine: string, summary: string | null) => void,
): PromptTitleTracker {
  let buffer = '';
  let inBracketedPaste = false;

  const feedPlainSegment = (segment: string) => {
    const cleaned = segment.replace(SOFT_NEWLINE_RE, ' ').replace(CSI_OR_ESC_RE, '');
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
        if (inBracketedPaste) {
          buffer += ' ';
          continue;
        }
        const submitted = buffer.trim();
        const summary = summarizePromptForTitle(buffer);
        buffer = '';
        if (summary) {
          onCommitPromptTitle(summary);
        }
        if (submitted) {
          onSubmitLine?.(submitted, summary);
        }
        continue;
      }
      if (ch >= ' ') {
        buffer += ch;
      }
    }
  };

  return {
    feed: (rawInput: string) => {
      if (!rawInput) return;
      let cursor = 0;
      while (cursor < rawInput.length) {
        if (inBracketedPaste) {
          const endIdx = rawInput.indexOf(BRACKETED_PASTE_END, cursor);
          if (endIdx === -1) {
            feedPlainSegment(rawInput.slice(cursor));
            return;
          }
          feedPlainSegment(rawInput.slice(cursor, endIdx));
          inBracketedPaste = false;
          cursor = endIdx + BRACKETED_PASTE_END.length;
        } else {
          const startIdx = rawInput.indexOf(BRACKETED_PASTE_START, cursor);
          if (startIdx === -1) {
            feedPlainSegment(rawInput.slice(cursor));
            return;
          }
          feedPlainSegment(rawInput.slice(cursor, startIdx));
          inBracketedPaste = true;
          cursor = startIdx + BRACKETED_PASTE_START.length;
        }
      }
    },
    seedPendingText: (text: string) => {
      if (buffer.trim().length > 0) return;
      const normalized = text.replace(/\s+/g, ' ').trim();
      if (normalized) {
        buffer = normalized;
      }
    },
    reset: () => {
      buffer = '';
      inBracketedPaste = false;
    },
  };
}
