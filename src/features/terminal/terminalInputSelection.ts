import type { PromptInputAnchor } from './commandBlocks';
import {
  advanceCellColFrom,
  buildClearInputSequence,
  buildSelection,
  charOffsetToCellCol,
  collectWrappedChainEnd,
  type DetectedInputSelection,
  type DetectInputOptions,
  DIRECT_PROMPT_PREFIX_RE,
  FRAME_BORDER_CHARS,
  getRowBgSignature,
  hasInteriorTableColumnBar,
  isHorizontalRuleText,
  isSelectionMatchingDetected,
  LEFT_ACCENT_CHARS,
  MAX_OSC_INPUT_SPAN,
  MAX_SCAN_ROWS,
  matchPromptColumn,
  type RowContentBounds,
  readCellSlice,
  sameBgSignature,
  type TerminalBufferLineLike,
  type TerminalCellLike,
  type TerminalForInputSelection,
} from './terminalInputSelectionHelpers';

export type {
  DetectedInputSelection,
  InputSelectionSource,
  TerminalBufferForInputSelection,
  TerminalBufferLineLike,
  TerminalCellLike,
  TerminalForInputSelection,
  TerminalSelectionPositionLike,
} from './terminalInputSelectionHelpers';
export { buildClearInputSequence, isSelectionMatchingDetected };

function detectOsc133Input(
  term: TerminalForInputSelection,
  anchor: PromptInputAnchor,
  cursorRow: number,
  reusableCell: TerminalCellLike | undefined,
): DetectedInputSelection | null {
  const buf = term.buffer.active;
  if (buf.type !== 'normal') return null;
  if (cursorRow < anchor.inputStartLine || cursorRow - anchor.inputStartLine > MAX_OSC_INPUT_SPAN) {
    return null;
  }

  const startRow = anchor.inputStartLine;
  const firstLine = buf.getLine(startRow);
  if (!firstLine) return null;

  let startCol = anchor.inputStartCol;
  if (startCol === null) {
    const raw = firstLine.translateToString(true);
    startCol = matchPromptColumn(raw, firstLine, term.cols, true, buf.cursorX, reusableCell);
  }
  if (startCol === null || startCol < 0 || startCol >= term.cols) return null;

  const { endScanRow, allWrapped } = collectWrappedChainEnd(buf, startRow, cursorRow);
  const rows: RowContentBounds[] = [];
  for (let r = startRow; r <= endScanRow; r += 1) {
    const line = buf.getLine(r);
    const colStart = r === startRow ? startCol : 0;
    const slice = readCellSlice(
      line,
      colStart,
      term.cols,
      cursorRow,
      r,
      buf.cursorX,
      reusableCell,
      r < endScanRow && Boolean(buf.getLine(r + 1)?.isWrapped),
    );
    rows.push({
      row: r,
      contentStartCol: colStart,
      endCol: slice.endCol,
      text: slice.text,
      hasNonDimText: slice.hasNonDimText,
    });
  }

  return buildSelection(term.cols, cursorRow, 'osc133', rows, allWrapped);
}

function detectRuledBoxInput(
  term: TerminalForInputSelection,
  cursorRow: number,
  reusableCell: TerminalCellLike | undefined,
): DetectedInputSelection | null {
  const buf = term.buffer.active;
  let topRule = -1;
  for (let r = cursorRow - 1; r >= Math.max(0, cursorRow - MAX_SCAN_ROWS); r -= 1) {
    const raw = buf.getLine(r)?.translateToString(true) ?? '';
    if (isHorizontalRuleText(raw)) {
      topRule = r;
      break;
    }
  }
  if (topRule === -1) return null;

  let bottomRule = -1;
  for (let r = cursorRow + 1; r < Math.min(buf.length, cursorRow + MAX_SCAN_ROWS + 1); r += 1) {
    const raw = buf.getLine(r)?.translateToString(true) ?? '';
    if (isHorizontalRuleText(raw)) {
      bottomRule = r;
      break;
    }
  }
  if (bottomRule === -1 || bottomRule - topRule <= 1) return null;

  const interiorStart = topRule + 1;
  const interiorEnd = bottomRule - 1;
  if (cursorRow < interiorStart || cursorRow > interiorEnd) return null;

  const cursorRaw = buf.getLine(cursorRow)?.translateToString(true) ?? '';
  if (hasInteriorTableColumnBar(cursorRaw)) return null;

  let leftFrameOffset = 0;
  let rightFrameLimit = term.cols;
  const firstInteriorLine = buf.getLine(interiorStart);
  const firstRaw = firstInteriorLine?.translateToString(true) ?? '';
  const leftLeadMatch = firstRaw.match(/^(\s{0,2}[│┃║▎▍▌]\s?)/);
  if (leftLeadMatch?.[1] && firstInteriorLine) {
    leftFrameOffset = charOffsetToCellCol(
      firstInteriorLine,
      term.cols,
      leftLeadMatch[1].length,
      reusableCell,
    );
  }

  for (let r = interiorStart; r <= interiorEnd; r += 1) {
    const line = buf.getLine(r);
    const raw = line?.translateToString(true) ?? '';
    if (hasInteriorTableColumnBar(raw)) return null;
    const trimmed = raw.trimEnd();
    const lastChar = trimmed[trimmed.length - 1];
    if (lastChar && FRAME_BORDER_CHARS.has(lastChar) && line) {
      const borderCol = charOffsetToCellCol(line, term.cols, trimmed.length - 1, reusableCell);
      if (borderCol > leftFrameOffset && borderCol < rightFrameLimit) {
        rightFrameLimit = borderCol;
      }
    }
  }

  let promptRow = -1;
  let promptStartCol = leftFrameOffset;
  for (let r = interiorStart; r <= interiorEnd; r += 1) {
    const line = buf.getLine(r);
    if (!line) continue;
    const innerRaw = line.translateToString(false, leftFrameOffset, rightFrameLimit);
    if (innerRaw.trim().length === 0) continue;
    const directMatch = innerRaw.match(DIRECT_PROMPT_PREFIX_RE);
    if (directMatch?.[1]) {
      promptRow = r;
      promptStartCol = advanceCellColFrom(
        line,
        leftFrameOffset,
        rightFrameLimit,
        directMatch[1].length,
        reusableCell,
      );
    }
    break;
  }

  if (promptRow === -1) return null;

  const indentCols = Math.max(0, promptStartCol - leftFrameOffset);
  let allWrapped = interiorEnd > promptRow;
  const rows: RowContentBounds[] = [];
  for (let r = promptRow; r <= interiorEnd; r += 1) {
    const line = buf.getLine(r);
    if (r > promptRow && !line?.isWrapped) {
      allWrapped = false;
    }
    const startCol = r === promptRow ? promptStartCol : leftFrameOffset;
    const slice = readCellSlice(
      line,
      startCol,
      rightFrameLimit,
      cursorRow,
      r,
      buf.cursorX,
      reusableCell,
    );
    rows.push({
      row: r,
      contentStartCol: startCol,
      endCol: slice.endCol,
      text: slice.text,
      hasNonDimText: slice.hasNonDimText,
    });
  }

  return buildSelection(term.cols, cursorRow, 'tui-ruled-box', rows, allWrapped, indentCols);
}

function detectShadedBoxInput(
  term: TerminalForInputSelection,
  cursorRow: number,
  reusableCell: TerminalCellLike | undefined,
): DetectedInputSelection | null {
  const buf = term.buffer.active;
  const cursorLine = buf.getLine(cursorRow);
  if (!cursorLine) return null;
  const baseBg = getRowBgSignature(cursorLine, term.cols, reusableCell);
  if (!baseBg) return null;

  let topRow = cursorRow;
  while (topRow > Math.max(0, cursorRow - MAX_SCAN_ROWS)) {
    const prev = buf.getLine(topRow - 1);
    if (!prev || !sameBgSignature(baseBg, getRowBgSignature(prev, term.cols, reusableCell))) {
      break;
    }
    topRow -= 1;
  }

  let bottomRow = cursorRow;
  while (bottomRow < Math.min(buf.length - 1, cursorRow + MAX_SCAN_ROWS)) {
    const next = buf.getLine(bottomRow + 1);
    if (!next || !sameBgSignature(baseBg, getRowBgSignature(next, term.cols, reusableCell))) {
      break;
    }
    bottomRow += 1;
  }

  let contentTop = -1;
  let promptStartCol = 0;
  for (let r = topRow; r <= bottomRow; r += 1) {
    const line = buf.getLine(r);
    if (!line) continue;
    const raw = line.translateToString(true);
    if (!raw.trim()) continue;
    const col = matchPromptColumn(raw, line, term.cols, false, null, reusableCell);
    if (col === null) return null;
    contentTop = r;
    promptStartCol = col;
    break;
  }
  if (contentTop === -1 || cursorRow < contentTop) return null;

  let allWrapped = bottomRow > contentTop;
  const rows: RowContentBounds[] = [];
  for (let r = contentTop; r <= bottomRow; r += 1) {
    const line = buf.getLine(r);
    if (r > contentTop && !line?.isWrapped) {
      allWrapped = false;
    }
    const startCol = r === contentTop ? promptStartCol : 0;
    const slice = readCellSlice(line, startCol, term.cols, cursorRow, r, buf.cursorX, reusableCell);
    rows.push({
      row: r,
      contentStartCol: startCol,
      endCol: slice.endCol,
      text: slice.text,
      hasNonDimText: slice.hasNonDimText,
    });
  }

  return buildSelection(term.cols, cursorRow, 'tui-shaded-box', rows, allWrapped, promptStartCol);
}

function matchLeftAccentBar(
  line: TerminalBufferLineLike,
  cols: number,
  reusableCell: TerminalCellLike | undefined,
): { barCol: number; textStartCol: number } | null {
  const raw = line.translateToString(true);
  const match = raw.match(/^(\s{0,2})([┃▎▌▍│])(\s?)/);
  if (!match || !LEFT_ACCENT_CHARS.has(match[2] ?? '')) return null;
  if (hasInteriorTableColumnBar(raw)) return null;
  const barCol = charOffsetToCellCol(line, cols, (match[1] ?? '').length, reusableCell);
  const textStartCol = charOffsetToCellCol(line, cols, match[0].length, reusableCell);
  return { barCol, textStartCol };
}

function detectLeftBarInput(
  term: TerminalForInputSelection,
  cursorRow: number,
  reusableCell: TerminalCellLike | undefined,
): DetectedInputSelection | null {
  const buf = term.buffer.active;
  const cursorLine = buf.getLine(cursorRow);
  if (!cursorLine) return null;
  const cursorMatch = matchLeftAccentBar(cursorLine, term.cols, reusableCell);
  if (!cursorMatch) return null;

  let topRow = cursorRow;
  while (topRow > Math.max(0, cursorRow - MAX_SCAN_ROWS)) {
    const prev = buf.getLine(topRow - 1);
    const prevMatch = prev ? matchLeftAccentBar(prev, term.cols, reusableCell) : null;
    if (!prevMatch || prevMatch.barCol !== cursorMatch.barCol) break;
    topRow -= 1;
  }

  let bottomRow = cursorRow;
  while (bottomRow < Math.min(buf.length - 1, cursorRow + MAX_SCAN_ROWS)) {
    const next = buf.getLine(bottomRow + 1);
    const nextMatch = next ? matchLeftAccentBar(next, term.cols, reusableCell) : null;
    if (!nextMatch || nextMatch.barCol !== cursorMatch.barCol) break;
    bottomRow += 1;
  }

  let contentTop = -1;
  let firstRowStartCol = cursorMatch.textStartCol;
  let firstBarTextCol = cursorMatch.textStartCol;
  for (let r = topRow; r <= bottomRow; r += 1) {
    const line = buf.getLine(r);
    if (!line) continue;
    const rowBar = matchLeftAccentBar(line, term.cols, reusableCell);
    if (!rowBar) continue;
    const innerRaw = line.translateToString(false, rowBar.textStartCol, term.cols);
    if (!innerRaw.trim()) continue;
    contentTop = r;
    firstBarTextCol = rowBar.textStartCol;
    const promptMatch = innerRaw.match(DIRECT_PROMPT_PREFIX_RE);
    firstRowStartCol = promptMatch?.[1]
      ? advanceCellColFrom(
          line,
          rowBar.textStartCol,
          term.cols,
          promptMatch[1].length,
          reusableCell,
        )
      : rowBar.textStartCol;
    break;
  }
  if (contentTop === -1) return null;

  const indentCols = Math.max(0, firstRowStartCol - firstBarTextCol);
  let allWrapped = bottomRow > contentTop;
  const rows: RowContentBounds[] = [];
  for (let r = contentTop; r <= bottomRow; r += 1) {
    const line = buf.getLine(r);
    if (!line) continue;
    if (r > contentTop && !line.isWrapped) {
      allWrapped = false;
    }
    const rowBar = matchLeftAccentBar(line, term.cols, reusableCell);
    if (!rowBar) break;
    const startCol = r === contentTop ? firstRowStartCol : rowBar.textStartCol;
    const slice = readCellSlice(line, startCol, term.cols, cursorRow, r, buf.cursorX, reusableCell);
    rows.push({
      row: r,
      contentStartCol: startCol,
      endCol: slice.endCol,
      text: slice.text,
      hasNonDimText: slice.hasNonDimText,
    });
  }

  return buildSelection(term.cols, cursorRow, 'tui-left-bar', rows, allWrapped, indentCols);
}

function detectPlainPromptInput(
  term: TerminalForInputSelection,
  cursorRow: number,
  reusableCell: TerminalCellLike | undefined,
): DetectedInputSelection | null {
  const buf = term.buffer.active;
  let startRow = cursorRow;
  while (startRow > Math.max(0, cursorRow - MAX_SCAN_ROWS)) {
    if (!buf.getLine(startRow)?.isWrapped) break;
    startRow -= 1;
  }

  const firstLine = buf.getLine(startRow);
  if (!firstLine) return null;
  const firstRaw = firstLine.translateToString(true);
  const startCol = matchPromptColumn(
    firstRaw,
    firstLine,
    term.cols,
    buf.type === 'normal',
    startRow === cursorRow ? buf.cursorX : null,
    reusableCell,
  );
  if (startCol === null) return null;

  let { endScanRow, allWrapped } = collectWrappedChainEnd(buf, startRow, cursorRow);

  if (firstRaw.match(DIRECT_PROMPT_PREFIX_RE)) {
    for (let r = endScanRow + 1; r < Math.min(buf.length, startRow + MAX_SCAN_ROWS + 1); r += 1) {
      const nextLine = buf.getLine(r);
      if (!nextLine) break;
      const nextRaw = nextLine.translateToString(true);
      if (!nextRaw.trim() || isHorizontalRuleText(nextRaw)) break;
      if (matchPromptColumn(nextRaw, nextLine, term.cols, false, null, reusableCell) !== null) {
        break;
      }
      const leadingSpaces = nextRaw.match(/^(\s*)/)?.[1]?.length ?? 0;
      if (leadingSpaces < Math.min(2, startCol)) break;
      const slice = readCellSlice(
        nextLine,
        leadingSpaces,
        term.cols,
        cursorRow,
        r,
        buf.cursorX,
        reusableCell,
      );
      if (!slice.hasNonDimText) break;
      endScanRow = r;
      allWrapped = false;
    }
  }

  const rows: RowContentBounds[] = [];
  for (let r = startRow; r <= endScanRow; r += 1) {
    const line = buf.getLine(r);
    const colStart = r === startRow ? startCol : 0;
    const slice = readCellSlice(
      line,
      colStart,
      term.cols,
      cursorRow,
      r,
      buf.cursorX,
      reusableCell,
      r < endScanRow && Boolean(buf.getLine(r + 1)?.isWrapped),
    );
    rows.push({
      row: r,
      contentStartCol: colStart,
      endCol: slice.endCol,
      text: slice.text,
      hasNonDimText: slice.hasNonDimText,
    });
  }

  return buildSelection(term.cols, cursorRow, 'prompt-line', rows, allWrapped, startCol);
}

/**
 * Detects whether the terminal cursor currently sits inside an active CLI/shell
 * input buffer and computes the exact buffer range and clean text for smart
 * Select All (excluding borders, prompts, placeholders, and ghost completions).
 */
export function detectTerminalInputSelection(
  term: TerminalForInputSelection,
  options?: DetectInputOptions,
): DetectedInputSelection | null {
  const buf = term.buffer.active;
  if (term.cols <= 0 || term.rows <= 0 || buf.length <= 0) return null;

  const cursorRow = buf.baseY + buf.cursorY;
  if (cursorRow < 0 || cursorRow >= buf.length) return null;
  if (cursorRow < buf.viewportY || cursorRow >= buf.viewportY + term.rows) {
    return null;
  }

  const reusableCell = buf.getNullCell?.();

  if (options?.promptAnchor) {
    const oscMatch = detectOsc133Input(term, options.promptAnchor, cursorRow, reusableCell);
    if (oscMatch) return oscMatch;
  }

  const ruledMatch = detectRuledBoxInput(term, cursorRow, reusableCell);
  if (ruledMatch) return ruledMatch;

  const shadedMatch = detectShadedBoxInput(term, cursorRow, reusableCell);
  if (shadedMatch) return shadedMatch;

  const leftBarMatch = detectLeftBarInput(term, cursorRow, reusableCell);
  if (leftBarMatch) return leftBarMatch;

  return detectPlainPromptInput(term, cursorRow, reusableCell);
}
