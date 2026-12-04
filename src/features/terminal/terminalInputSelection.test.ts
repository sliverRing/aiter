import { describe, expect, it } from 'vitest';

import {
  buildClearInputSequence,
  detectTerminalInputSelection,
  isSelectionMatchingDetected,
  type TerminalBufferLineLike,
  type TerminalCellLike,
  type TerminalForInputSelection,
} from './terminalInputSelection';

interface MockSpan {
  text: string;
  dim?: boolean;
  fgPalette?: number;
  bgColor?: number;
}

interface MockRowInput {
  spans: MockSpan[];
  isWrapped?: boolean;
}

function charDisplayWidth(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1faff)
  ) {
    return 2;
  }
  return 1;
}

function buildCells(spans: MockSpan[], cols: number): TerminalCellLike[] {
  const result: TerminalCellLike[] = [];
  for (const span of spans) {
    for (const ch of Array.from(span.text)) {
      const width = charDisplayWidth(ch);
      if (result.length + width > cols) break;
      result.push({
        getChars: () => ch,
        getWidth: () => width,
        isDim: () => (span.dim ? 1 : 0),
        isFgPalette: () => span.fgPalette !== undefined,
        getFgColor: () => span.fgPalette ?? 7,
        isBgDefault: () => span.bgColor === undefined,
        getBgColorMode: () => (span.bgColor === undefined ? 0 : 1),
        getBgColor: () => span.bgColor ?? -1,
      });
      if (width === 2) {
        result.push({
          getChars: () => '',
          getWidth: () => 0,
          isDim: () => (span.dim ? 1 : 0),
          isFgPalette: () => span.fgPalette !== undefined,
          getFgColor: () => span.fgPalette ?? 7,
          isBgDefault: () => span.bgColor === undefined,
          getBgColorMode: () => (span.bgColor === undefined ? 0 : 1),
          getBgColor: () => span.bgColor ?? -1,
        });
      }
    }
  }
  while (result.length < cols) {
    result.push({
      getChars: () => '',
      getWidth: () => 1,
      isDim: () => 0,
      isFgPalette: () => false,
      getFgColor: () => 7,
      isBgDefault: () => true,
      getBgColorMode: () => 0,
      getBgColor: () => -1,
    });
  }
  return result;
}

function createMockTerm(opts: {
  cols?: number;
  rows?: number;
  type?: 'normal' | 'alternate';
  cursorX: number;
  cursorY: number;
  viewportY?: number;
  baseY?: number;
  lines: Array<string | MockRowInput>;
}): TerminalForInputSelection {
  const cols = opts.cols ?? 80;
  const rows = opts.rows ?? 24;
  const rendered: TerminalBufferLineLike[] = opts.lines.map((entry) => {
    const normalized: MockRowInput =
      typeof entry === 'string' ? { spans: [{ text: entry }] } : entry;
    const cells = buildCells(normalized.spans, cols);
    return {
      isWrapped: Boolean(normalized.isWrapped),
      length: cols,
      getCell(index: number) {
        return cells[index];
      },
      translateToString(trimRight = false, startColumn = 0, endColumn = cols) {
        let raw = '';
        for (let i = Math.max(0, startColumn); i < Math.min(cols, endColumn); i += 1) {
          const cell = cells[i];
          if (!cell || cell.getWidth() === 0) continue;
          raw += cell.getChars() || ' ';
        }
        return trimRight ? raw.replace(/\s+$/, '') : raw;
      },
    };
  });

  return {
    cols,
    rows,
    buffer: {
      active: {
        type: opts.type ?? 'normal',
        cursorX: opts.cursorX,
        cursorY: opts.cursorY,
        viewportY: opts.viewportY ?? 0,
        baseY: opts.baseY ?? 0,
        length: rendered.length,
        getLine: (index: number) => rendered[index],
      },
    },
  };
}

describe('detectTerminalInputSelection', () => {
  it('selects Chinese user input inside a Claude Code horizontal-rule box accurately by cell width', () => {
    const promptText = '> 先整体过一遍看看当前UI有些什么问题？';
    const term = createMockTerm({
      cols: 80,
      cursorX: 38,
      cursorY: 2,
      lines: [
        'Assistant finished checking the codebase.',
        '─'.repeat(80),
        promptText,
        '─'.repeat(80),
        '  ? for shortcuts',
      ],
    });

    const detected = detectTerminalInputSelection(term);
    expect(detected).not.toBeNull();
    expect(detected?.source).toBe('tui-ruled-box');
    expect(detected?.startCol).toBe(2);
    expect(detected?.startRow).toBe(2);
    expect(detected?.endRow).toBe(2);
    // 17 CJK chars (width 2 = 34) + 2 ASCII chars ('UI', width 1 = 2) => 36 cells + '> ' (2) = 38
    expect(detected?.endCol).toBe(38);
    expect(detected?.length).toBe(36);
    expect(detected?.text).toBe('先整体过一遍看看当前UI有些什么问题？');
  });

  it('selects multi-line input inside a ruled box and generates clean multi-line clear sequence', () => {
    const term = createMockTerm({
      cols: 80,
      cursorX: 8,
      cursorY: 2,
      lines: [
        `╭${'─'.repeat(78)}╮`,
        '│ > first line of prompt                                                       │',
        '│   second line                                                                │',
        `╰${'─'.repeat(78)}╯`,
      ],
    });

    const detected = detectTerminalInputSelection(term);
    if (!detected) throw new Error('expected multi-line ruled box detection');
    expect(detected.source).toBe('tui-ruled-box');
    expect(detected.startCol).toBe(4);
    expect(detected.startRow).toBe(1);
    expect(detected.endRow).toBe(2);
    expect(detected.text).toBe('first line of prompt\nsecond line');
    expect(detected.allWrapped).toBe(false);

    expect(buildClearInputSequence(detected)).toBe('\x05\x15\x7f\x05\x15');

    const midCursorClear = buildClearInputSequence({
      ...detected,
      cursorRow: 1,
    });
    expect(midCursorClear).toBe('\x1b[B\x05\x15\x7f\x05\x15');
    expect(
      buildClearInputSequence(
        {
          ...detected,
          cursorRow: 1,
        },
        true,
      ),
    ).toBe('\x1bOB\x05\x15\x7f\x05\x15');
  });

  it('returns null on empty ruled box displaying dim placeholder text', () => {
    const term = createMockTerm({
      cols: 80,
      cursorX: 2,
      cursorY: 1,
      lines: [
        '─'.repeat(80),
        {
          spans: [{ text: '> ' }, { text: 'Try "fix typecheck errors"', dim: true }],
        },
        '─'.repeat(80),
      ],
    });

    expect(detectTerminalInputSelection(term)).toBeNull();
  });

  it('detects Codex CLI shaded background box and strips prompt prefix', () => {
    const term = createMockTerm({
      cols: 80,
      type: 'alternate',
      cursorX: 16,
      cursorY: 2,
      lines: [
        '• Explored 3 files',
        { spans: [{ text: ' '.repeat(80), bgColor: 236 }] },
        { spans: [{ text: `› audit shortcuts${' '.repeat(63)}`, bgColor: 236 }] },
        { spans: [{ text: ' '.repeat(80), bgColor: 236 }] },
        '  gpt-5-codex · 95% left',
      ],
    });

    const detected = detectTerminalInputSelection(term);
    expect(detected).not.toBeNull();
    expect(detected?.source).toBe('tui-shaded-box');
    expect(detected?.startCol).toBe(2);
    expect(detected?.startRow).toBe(2);
    expect(detected?.endCol).toBe(17);
    expect(detected?.text).toBe('audit shortcuts');
  });

  it('detects OpenCode left vertical accent bar composer', () => {
    const term = createMockTerm({
      cols: 80,
      type: 'alternate',
      cursorX: 14,
      cursorY: 2,
      lines: ['Response text', '┃ > refactor ipc', '┃   handlers', '  tab switch mode'],
    });

    const detected = detectTerminalInputSelection(term);
    expect(detected).not.toBeNull();
    expect(detected?.source).toBe('tui-left-bar');
    expect(detected?.startCol).toBe(4);
    expect(detected?.startRow).toBe(1);
    expect(detected?.endRow).toBe(2);
    expect(detected?.text).toBe('refactor ipc\nhandlers');
  });

  it('uses OSC 133;B prompt anchor for shell prompts, handles wrapped lines and strips zsh-autosuggestions ghost suffix', () => {
    const prefix = '~/aiter (0.0.3) ❯ ';
    const row0Text = `${prefix}pnpm exec vitest run src/features/terminal/xtermHelpers.test.`;
    const term = createMockTerm({
      cols: 80,
      cursorX: 22,
      cursorY: 1,
      lines: [
        {
          spans: [{ text: `${row0Text} ` }],
        },
        {
          isWrapped: true,
          spans: [
            { text: 'src/features/terminal/' },
            { text: 'terminalInputSelection.test.ts', fgPalette: 8 },
          ],
        },
      ],
    });

    const detected = detectTerminalInputSelection(term, {
      promptAnchor: {
        promptLine: 0,
        inputStartLine: 0,
        inputStartCol: prefix.length,
      },
    });

    if (!detected) throw new Error('expected OSC 133 detection');
    expect(detected.source).toBe('osc133');
    expect(detected.startCol).toBe(prefix.length);
    expect(detected.startRow).toBe(0);
    expect(detected.endRow).toBe(1);
    expect(detected.endCol).toBe(22);
    expect(detected.allWrapped).toBe(true);
    expect(detected.text).toBe(
      'pnpm exec vitest run src/features/terminal/xtermHelpers.test. src/features/terminal/',
    );
    expect(buildClearInputSequence(detected)).toBe('\x05\x15');
  });

  it('supports plain prompt lines (REPL / SSH / Python) and avoids false positives on command redirections', () => {
    const replTerm = createMockTerm({
      cols: 80,
      cursorX: 16,
      cursorY: 0,
      lines: ['> fix unit tests'],
    });
    const repl = detectTerminalInputSelection(replTerm);
    expect(repl?.source).toBe('prompt-line');
    expect(repl?.text).toBe('fix unit tests');

    const sshTerm = createMockTerm({
      cols: 80,
      cursorX: 30,
      cursorY: 0,
      lines: ['ubuntu@prod:~/app$ tail -f app.log'],
    });
    const ssh = detectTerminalInputSelection(sshTerm);
    expect(ssh?.source).toBe('prompt-line');
    expect(ssh?.text).toBe('tail -f app.log');

    const redirectTerm = createMockTerm({
      cols: 80,
      cursorX: 18,
      cursorY: 0,
      lines: ['echo hello > world'],
    });
    expect(detectTerminalInputSelection(redirectTerm)).toBeNull();
  });

  it('returns null when scrolled away from cursor or when cursor is inside a markdown table', () => {
    const scrolled = createMockTerm({
      cols: 80,
      rows: 24,
      viewportY: 0,
      baseY: 40,
      cursorX: 5,
      cursorY: 2,
      lines: Array.from({ length: 45 }, () => 'line'),
    });
    expect(detectTerminalInputSelection(scrolled)).toBeNull();

    const table = createMockTerm({
      cols: 80,
      cursorX: 5,
      cursorY: 1,
      lines: ['─'.repeat(80), '│ > col1 │ col2 │', '─'.repeat(80)],
    });
    expect(detectTerminalInputSelection(table)).toBeNull();
  });

  it('matches xterm selection position consistently', () => {
    const term = createMockTerm({
      cols: 80,
      cursorX: 12,
      cursorY: 0,
      lines: ['> hello ai'],
    });
    const detected = detectTerminalInputSelection(term);
    if (!detected) throw new Error('expected prompt-line detection');
    expect(
      isSelectionMatchingDetected(
        {
          start: { x: detected.startCol, y: detected.startRow },
          end: { x: detected.endCol, y: detected.endRow },
        },
        detected,
      ),
    ).toBe(true);
    expect(
      isSelectionMatchingDetected(
        {
          start: { x: 0, y: 0 },
          end: { x: 80, y: 0 },
        },
        detected,
      ),
    ).toBe(false);
  });
});
