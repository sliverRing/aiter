import type { PromptInputAnchor } from './commandBlocks';

export interface TerminalCellLike {
  getChars(): string;
  getWidth(): number;
  isDim(): number | boolean;
  isFgPalette?(): boolean;
  getFgColor?(): number;
  isBgDefault?(): boolean;
  getBgColorMode?(): number;
  getBgColor?(): number;
}

export interface TerminalBufferLineLike {
  readonly isWrapped?: boolean;
  readonly length?: number;
  translateToString(trimRight?: boolean, startColumn?: number, endColumn?: number): string;
  getCell?(index: number, cell?: TerminalCellLike): TerminalCellLike | undefined;
}

export interface TerminalBufferForInputSelection {
  readonly type: 'normal' | 'alternate';
  readonly cursorX: number;
  readonly cursorY: number;
  readonly viewportY: number;
  readonly baseY: number;
  readonly length: number;
  getLine(index: number): TerminalBufferLineLike | undefined;
  getNullCell?(): TerminalCellLike;
}

export interface TerminalForInputSelection {
  readonly cols: number;
  readonly rows: number;
  readonly buffer: { readonly active: TerminalBufferForInputSelection };
}

export interface TerminalSelectionPositionLike {
  start: { x: number; y: number };
  end: { x: number; y: number };
}

export type InputSelectionSource =
  | 'osc133'
  | 'tui-ruled-box'
  | 'tui-shaded-box'
  | 'tui-left-bar'
  | 'prompt-line';

export interface DetectedInputSelection {
  startCol: number;
  startRow: number;
  endCol: number;
  endRow: number;
  length: number;
  text: string;
  cursorRow: number;
  allWrapped: boolean;
  source: InputSelectionSource;
}

export type DetectInputOptions = { promptAnchor?: PromptInputAnchor | null | undefined };

export interface RowContentBounds {
  row: number;
  contentStartCol: number;
  endCol: number;
  text: string;
  hasNonDimText: boolean;
}

export const MAX_SCAN_ROWS = 24;
export const MAX_OSC_INPUT_SPAN = 30;
const HORIZONTAL_RULE_CHARS = new Set([
  '─',
  '━',
  '═',
  '┄',
  '┅',
  '┈',
  '┉',
  '╌',
  '╍',
  '⎯',
  '▔',
  '▁',
  '-',
]);
const BOX_CORNER_CHARS = new Set([
  '╭',
  '╮',
  '╰',
  '╯',
  '┌',
  '┐',
  '└',
  '┘',
  '├',
  '┤',
  '┝',
  '┥',
  '┣',
  '┫',
]);
export const FRAME_BORDER_CHARS = new Set(['│', '┃', '║', '▎', '▍', '▌']);
export const LEFT_ACCENT_CHARS = new Set(['┃', '▎', '▌', '▍', '│']);

export const DIRECT_PROMPT_PREFIX_RE =
  /^(\s{0,2}(?:[❯›»➜λ]|>+|\.{3,}|(?:multi|code|ask|architect)>|In \[\d+\]:)\s+)/;
const SHELL_PROMPT_PREFIX_RE =
  /^(\S+@\S+[^\n]{0,80}[$#%]\s+|PS\s+[A-Za-z]:\\[^>]{0,80}>\s+|(?:~|\/[^\s]{0,60}|[A-Za-z]:\\[^\s]{0,60})(?:\s+\([^)]{1,40}\))?\s+[$#%>❯➜»]\s+)/;

function isGhostOrDimCell(cell: TerminalCellLike): boolean {
  if (cell.isDim()) return true;
  return Boolean(cell.isFgPalette?.() && cell.getFgColor?.() === 8);
}

export function getRowBgSignature(
  line: TerminalBufferLineLike,
  cols: number,
  reusableCell: TerminalCellLike | undefined,
): { mode: number; color: number } | null {
  if (!line.getCell) return null;
  let nonDefaultCount = 0;
  let dominantKey = '';
  const counts = new Map<string, { count: number; mode: number; color: number }>();

  for (let col = 0; col < cols; col += 1) {
    const cell = line.getCell(col, reusableCell);
    if (!cell || cell.isBgDefault?.()) continue;
    const mode = cell.getBgColorMode?.() ?? 0;
    const color = cell.getBgColor?.() ?? -1;
    if (mode === 0 && color < 0) continue;
    nonDefaultCount += 1;
    const key = `${mode}:${color}`;
    const existing = counts.get(key);
    if (existing) {
      existing.count += 1;
      if (existing.count > (counts.get(dominantKey)?.count ?? 0)) {
        dominantKey = key;
      }
    } else {
      counts.set(key, { count: 1, mode, color });
      if (!dominantKey) dominantKey = key;
    }
  }

  const dominant = counts.get(dominantKey);
  if (!dominant || nonDefaultCount < Math.min(8, Math.floor(cols * 0.35))) {
    return null;
  }
  return { mode: dominant.mode, color: dominant.color };
}

export function sameBgSignature(
  a: { mode: number; color: number } | null,
  b: { mode: number; color: number } | null,
): boolean {
  return Boolean(a && b && a.mode === b.mode && a.color === b.color);
}

export function isHorizontalRuleText(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length < 10) return false;
  let ruleCount = 0;
  let totalNonSpace = 0;
  for (const ch of Array.from(trimmed)) {
    if (ch === ' ') continue;
    totalNonSpace += 1;
    if (HORIZONTAL_RULE_CHARS.has(ch) || BOX_CORNER_CHARS.has(ch)) {
      ruleCount += 1;
    }
  }
  return totalNonSpace >= 10 && ruleCount / totalNonSpace >= 0.6;
}

export function hasInteriorTableColumnBar(raw: string): boolean {
  const trimmed = raw.trimEnd();
  if (trimmed.length < 3) return false;
  const start = FRAME_BORDER_CHARS.has(trimmed[0] ?? '') ? 1 : 0;
  const end =
    trimmed.length > start + 1 && FRAME_BORDER_CHARS.has(trimmed[trimmed.length - 1] ?? '')
      ? trimmed.length - 1
      : trimmed.length;
  const inner = trimmed.slice(start, end);
  return inner.includes('│') || inner.includes('┃') || inner.includes('║');
}

export function advanceCellColFrom(
  line: TerminalBufferLineLike | undefined,
  startCol: number,
  cols: number,
  targetChars: number,
  reusableCell: TerminalCellLike | undefined,
): number {
  if (targetChars <= 0) return Math.min(cols, Math.max(0, startCol));
  if (!line?.getCell) return Math.min(cols, startCol + targetChars);
  let consumedChars = 0;
  for (let col = Math.max(0, startCol); col < cols; col += 1) {
    if (consumedChars >= targetChars) return col;
    const cell = line.getCell(col, reusableCell);
    if (!cell) break;
    const width = cell.getWidth();
    if (width === 0) continue;
    const chars = cell.getChars() || ' ';
    consumedChars += chars.length;
    if (consumedChars >= targetChars) {
      return Math.min(cols, col + width);
    }
  }
  return Math.min(cols, startCol + targetChars);
}

export function charOffsetToCellCol(
  line: TerminalBufferLineLike | undefined,
  cols: number,
  targetChars: number,
  reusableCell: TerminalCellLike | undefined,
): number {
  return advanceCellColFrom(line, 0, cols, targetChars, reusableCell);
}

export function readCellSlice(
  line: TerminalBufferLineLike | undefined,
  startCol: number,
  maxEndCol: number,
  cursorRow: number,
  row: number,
  cursorX: number,
  reusableCell: TerminalCellLike | undefined,
  preserveTrailingSpaces = false,
): { endCol: number; text: string; hasNonDimText: boolean } {
  if (!line) return { endCol: startCol, text: '', hasNonDimText: false };
  const clampedStart = Math.max(0, startCol);
  const clampedMaxEnd = Math.max(clampedStart, maxEndCol);

  if (!line.getCell) {
    const rawSlice = line.translateToString(false, clampedStart, clampedMaxEnd);
    const slice = preserveTrailingSpaces ? rawSlice : rawSlice.replace(/\s+$/, '');
    const endCol = clampedStart + slice.length;
    return { endCol, text: slice, hasNonDimText: slice.trim().length > 0 };
  }

  const cells: Array<{ col: number; width: number; chars: string; ghost: boolean }> = [];
  for (let col = clampedStart; col < clampedMaxEnd; col += 1) {
    const cell = line.getCell(col, reusableCell);
    if (!cell) break;
    const width = cell.getWidth();
    if (width === 0) continue;
    const chars = cell.getChars();
    cells.push({
      col,
      width,
      chars: chars.length > 0 ? chars : ' ',
      ghost: isGhostOrDimCell(cell),
    });
  }

  const trimCursorCutoff = row === cursorRow ? cursorX : row > cursorRow ? clampedStart : Infinity;
  while (cells.length > 0) {
    const tail = cells[cells.length - 1];
    if (!tail) break;
    if (!preserveTrailingSpaces && tail.chars.trim().length === 0) {
      cells.pop();
      continue;
    }
    if (tail.ghost && tail.col >= trimCursorCutoff) {
      cells.pop();
      continue;
    }
    break;
  }

  let hasNonDimText = false;
  let endCol = clampedStart;
  let text = '';
  for (const item of cells) {
    text += item.chars;
    endCol = Math.min(clampedMaxEnd, item.col + item.width);
    if (item.chars.trim().length > 0 && !item.ghost) {
      hasNonDimText = true;
    }
  }
  return { endCol, text, hasNonDimText };
}

export function buildSelection(
  cols: number,
  cursorRow: number,
  source: InputSelectionSource,
  rows: RowContentBounds[],
  allWrapped: boolean,
  stripIndentCols = 0,
): DetectedInputSelection | null {
  if (rows.length === 0) return null;
  if (!rows.some((row) => row.hasNonDimText)) return null;

  let firstIdx = -1;
  let lastIdx = -1;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (row && row.endCol > row.contentStartCol) {
      if (firstIdx === -1) firstIdx = i;
      lastIdx = i;
    }
  }
  if (firstIdx === -1 || lastIdx === -1) return null;

  const trimmedRows = rows.slice(firstIdx, lastIdx + 1);
  const first = trimmedRows[0];
  const last = trimmedRows[trimmedRows.length - 1];
  if (!first || !last) return null;

  const startCol = Math.max(0, Math.min(cols - 1, first.contentStartCol));
  const startRow = first.row;
  const endRow = last.row;
  const endCol = Math.max(1, Math.min(cols, last.endCol));

  if (endRow < startRow || (endRow === startRow && endCol <= startCol)) {
    return null;
  }

  const length = (endRow - startRow) * cols + (endCol - startCol);
  if (length <= 0) return null;

  const text = trimmedRows
    .map((row, idx) => {
      if (idx === 0 || allWrapped || stripIndentCols <= 0) return row.text;
      let removeCount = 0;
      while (
        removeCount < stripIndentCols &&
        removeCount < row.text.length &&
        row.text[removeCount] === ' '
      ) {
        removeCount += 1;
      }
      return row.text.slice(removeCount);
    })
    .join(allWrapped ? '' : '\n');

  if (!text.trim()) return null;

  return {
    startCol,
    startRow,
    endCol,
    endRow,
    length,
    text,
    cursorRow,
    allWrapped,
    source,
  };
}

export function matchPromptColumn(
  rawLine: string,
  line: TerminalBufferLineLike,
  cols: number,
  allowShellHeuristic: boolean,
  cursorX: number | null,
  reusableCell: TerminalCellLike | undefined,
): number | null {
  const directMatch = rawLine.match(DIRECT_PROMPT_PREFIX_RE);
  if (directMatch?.[1]) {
    return charOffsetToCellCol(line, cols, directMatch[1].length, reusableCell);
  }
  if (allowShellHeuristic) {
    const shellMatch = rawLine.match(SHELL_PROMPT_PREFIX_RE);
    if (shellMatch?.[1]) {
      const col = charOffsetToCellCol(line, cols, shellMatch[1].length, reusableCell);
      if (cursorX === null || col <= cursorX) {
        return col;
      }
    }
  }
  return null;
}

export function collectWrappedChainEnd(
  buf: TerminalBufferForInputSelection,
  startRow: number,
  cursorRow: number,
): { endScanRow: number; allWrapped: boolean } {
  let endScanRow = Math.max(startRow, cursorRow);
  let allWrapped = true;
  for (let r = startRow + 1; r < buf.length && r <= startRow + MAX_OSC_INPUT_SPAN; r += 1) {
    const line = buf.getLine(r);
    if (!line?.isWrapped) break;
    if (r > endScanRow) endScanRow = r;
  }
  for (let r = startRow + 1; r <= endScanRow; r += 1) {
    if (!buf.getLine(r)?.isWrapped) {
      allWrapped = false;
      break;
    }
  }
  return { endScanRow, allWrapped };
}

/**
 * Builds the PTY control sequence to clear the currently selected prompt input
 * before deleting, cutting, pasting, or typing replacement text.
 */
export function buildClearInputSequence(
  selection: Pick<DetectedInputSelection, 'startRow' | 'endRow' | 'cursorRow' | 'allWrapped'>,
  applicationCursorKeysMode = false,
): string {
  if (selection.endRow <= selection.startRow || selection.allWrapped) {
    return '\x05\x15';
  }
  const downKey = applicationCursorKeysMode ? '\x1bOB' : '\x1b[B';
  const downSteps = Math.min(30, Math.max(0, selection.endRow - selection.cursorRow));
  const rowCount = Math.min(30, selection.endRow - selection.startRow + 1);
  let seq = downKey.repeat(downSteps);
  for (let i = 0; i < rowCount; i += 1) {
    seq += '\x05\x15';
    if (i < rowCount - 1) {
      seq += '\x7f';
    }
  }
  return seq;
}

/**
 * Verifies whether xterm's current 0-based buffer selection matches our
 * detected smart input selection range.
 */
export function isSelectionMatchingDetected(
  pos: TerminalSelectionPositionLike | undefined,
  detected: DetectedInputSelection | null,
): boolean {
  if (!pos || !detected) return false;
  return (
    pos.start.x === detected.startCol &&
    pos.start.y === detected.startRow &&
    pos.end.x === detected.endCol &&
    pos.end.y === detected.endRow
  );
}
