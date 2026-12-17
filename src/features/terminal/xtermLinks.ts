import type { IBufferLine, IBufferRange, IDisposable, ILinkHandler, Terminal } from '@xterm/xterm';

import {
  findTerminalLinksInLine,
  parseTerminalLinkTarget,
  type ResolvedTerminalLinkTarget,
  type TerminalLinkContext,
} from '@/core/utils';
import type { TerminalHoverPopup } from './terminalHoverPopup';

export interface LinkCellLike {
  getChars(): string;
  getWidth(): number;
}

export interface LinkLineLike {
  readonly length: number;
  getCell?(index: number): LinkCellLike | undefined;
}

export interface HoveredLinkState {
  resolved: ResolvedTerminalLinkTarget;
}

export interface TerminalLinkRoutingOptions {
  isMac: boolean;
  hoverHint: string;
  getContext: () => TerminalLinkContext;
  hoverPopup: TerminalHoverPopup;
  onActivateResolved: (target: ResolvedTerminalLinkTarget) => void;
  onHoverChange?: (hovered: HoveredLinkState | null) => void;
}

export function isLinkActivationModifier(
  event: Pick<MouseEvent, 'metaKey' | 'ctrlKey'>,
  isMac: boolean,
): boolean {
  return isMac ? event.metaKey || event.ctrlKey : event.ctrlKey;
}

export function shouldInterceptTuiLinkClick(
  mouseTrackingMode: 'none' | 'x10' | 'vt200' | 'drag' | 'any',
  event: Pick<MouseEvent, 'button' | 'metaKey' | 'ctrlKey'>,
  isMac: boolean,
): boolean {
  return (
    mouseTrackingMode !== 'none' && event.button === 0 && isLinkActivationModifier(event, isMac)
  );
}

export function formatLinkHoverLabel(target: ResolvedTerminalLinkTarget): string {
  if (target.kind === 'url') {
    return target.target;
  }
  const base = target.kind === 'file' ? target.relPath : target.absPath;
  if (target.line === undefined) return base;
  return target.col !== undefined
    ? `${base}:${target.line}:${target.col}`
    : `${base}:${target.line}`;
}

export function mapStringRangeToCellRange(
  line: Pick<IBufferLine, 'length'> & LinkLineLike,
  startIdx: number,
  endIdx: number,
  bufferLineNumber: number,
): IBufferRange {
  if (typeof line.getCell !== 'function' || startIdx >= endIdx) {
    return {
      start: { x: startIdx + 1, y: bufferLineNumber },
      end: { x: Math.max(startIdx + 1, endIdx), y: bufferLineNumber },
    };
  }

  let strOffset = 0;
  let startCell = startIdx + 1;
  let endCell = Math.max(startIdx + 1, endIdx);
  let foundStart = false;

  for (let col = 0; col < line.length; col += 1) {
    const cell = line.getCell(col);
    if (!cell) continue;
    const width = cell.getWidth();
    if (width <= 0) continue;
    const text = cell.getChars();
    const charLen = text.length > 0 ? text.length : 1;
    const cellNextStrOffset = strOffset + charLen;

    if (!foundStart && startIdx >= strOffset && startIdx < cellNextStrOffset) {
      startCell = col + 1;
      foundStart = true;
    }
    if (endIdx > strOffset && endIdx <= cellNextStrOffset) {
      endCell = col + width;
      break;
    }
    endCell = col + width;
    strOffset = cellNextStrOffset;
  }

  return {
    start: { x: startCell, y: bufferLineNumber },
    end: { x: Math.max(startCell, endCell), y: bufferLineNumber },
  };
}

export function createOsc8LinkHandler(opts: TerminalLinkRoutingOptions): ILinkHandler {
  return {
    allowNonHttpProtocols: true,
    activate(event, uri) {
      if (!isLinkActivationModifier(event, opts.isMac)) return;
      const resolved = parseTerminalLinkTarget(uri, opts.getContext());
      if (resolved) opts.onActivateResolved(resolved);
    },
    hover(event, uri) {
      const resolved = parseTerminalLinkTarget(uri, opts.getContext());
      if (!resolved) {
        opts.hoverPopup.hide();
        opts.onHoverChange?.(null);
        return;
      }
      opts.onHoverChange?.({ resolved });
      opts.hoverPopup.show(event, formatLinkHoverLabel(resolved), opts.hoverHint);
    },
    leave() {
      opts.hoverPopup.hide();
      opts.onHoverChange?.(null);
    },
  };
}

const MAX_WRAPPED_LINK_ROWS = 16;

export interface WrappedLineSegment {
  line: IBufferLine;
  bufferLineNumber: number;
  startOffset: number;
  endOffset: number;
}

export interface WrappedLogicalLine {
  text: string;
  segments: WrappedLineSegment[];
}

export function collectWrappedLogicalLine(
  buffer: { getLine: (index: number) => IBufferLine | undefined },
  bufferLineNumber: number,
): WrappedLogicalLine | null {
  const targetIdx = bufferLineNumber - 1;
  const targetLine = buffer.getLine(targetIdx);
  if (!targetLine) return null;

  let startIdx = targetIdx;
  let walkedBack = 0;
  while (startIdx > 0 && walkedBack < MAX_WRAPPED_LINK_ROWS - 1) {
    const cur = buffer.getLine(startIdx);
    if (!cur?.isWrapped) break;
    startIdx -= 1;
    walkedBack += 1;
  }

  const rows: Array<{ line: IBufferLine; bufferLineNumber: number }> = [];
  for (let idx = startIdx; rows.length < MAX_WRAPPED_LINK_ROWS; idx += 1) {
    const row = buffer.getLine(idx);
    if (!row) break;
    if (idx > startIdx && !row.isWrapped) break;
    rows.push({ line: row, bufferLineNumber: idx + 1 });
  }
  if (rows.length === 0) return null;

  const segments: WrappedLineSegment[] = [];
  let text = '';
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row) continue;
    const chunk = row.line.translateToString(i === rows.length - 1);
    const startOffset = text.length;
    text += chunk;
    segments.push({
      line: row.line,
      bufferLineNumber: row.bufferLineNumber,
      startOffset,
      endOffset: text.length,
    });
  }
  return { text, segments };
}

export function mapLogicalRangeToBufferRange(
  segments: readonly WrappedLineSegment[],
  startIdx: number,
  endIdx: number,
): IBufferRange {
  const firstSeg = segments[0];
  if (!firstSeg) {
    return {
      start: { x: startIdx + 1, y: 1 },
      end: { x: Math.max(startIdx + 1, endIdx), y: 1 },
    };
  }
  let startSeg = firstSeg;
  let endSeg = segments[segments.length - 1] ?? firstSeg;
  for (const seg of segments) {
    if (startIdx >= seg.startOffset && startIdx < seg.endOffset) {
      startSeg = seg;
      break;
    }
  }
  const inclusiveEnd = Math.max(startIdx, endIdx - 1);
  for (const seg of segments) {
    if (inclusiveEnd >= seg.startOffset && inclusiveEnd < seg.endOffset) {
      endSeg = seg;
      break;
    }
  }
  if (startSeg.bufferLineNumber === endSeg.bufferLineNumber) {
    return mapStringRangeToCellRange(
      startSeg.line,
      startIdx - startSeg.startOffset,
      endIdx - startSeg.startOffset,
      startSeg.bufferLineNumber,
    );
  }
  const startCellRange = mapStringRangeToCellRange(
    startSeg.line,
    startIdx - startSeg.startOffset,
    startSeg.endOffset - startSeg.startOffset,
    startSeg.bufferLineNumber,
  );
  const endCellRange = mapStringRangeToCellRange(
    endSeg.line,
    0,
    endIdx - endSeg.startOffset,
    endSeg.bufferLineNumber,
  );
  return {
    start: startCellRange.start,
    end: endCellRange.end,
  };
}

export function attachTerminalLinkProvider(
  term: Terminal,
  opts: TerminalLinkRoutingOptions,
): IDisposable {
  return term.registerLinkProvider({
    provideLinks(bufferLineNumber, callback) {
      const logical = collectWrappedLogicalLine(term.buffer.active, bufferLineNumber);
      if (!logical) {
        callback(undefined);
        return;
      }
      const queriedSeg = logical.segments.find((s) => s.bufferLineNumber === bufferLineNumber);
      const parsed = findTerminalLinksInLine(logical.text).filter((item) =>
        queriedSeg
          ? item.endCol > queriedSeg.startOffset && item.startCol < queriedSeg.endOffset
          : true,
      );
      if (parsed.length === 0) {
        callback(undefined);
        return;
      }
      callback(
        parsed.map((item) => {
          const resolveCurrent = () => parseTerminalLinkTarget(item.raw, opts.getContext());
          return {
            range: mapLogicalRangeToBufferRange(logical.segments, item.startCol, item.endCol),
            text: item.raw,
            activate(event) {
              if (!isLinkActivationModifier(event, opts.isMac)) return;
              const resolved = resolveCurrent();
              if (resolved) opts.onActivateResolved(resolved);
            },
            hover(event) {
              const resolved = resolveCurrent();
              if (!resolved) {
                opts.hoverPopup.hide();
                opts.onHoverChange?.(null);
                return;
              }
              opts.onHoverChange?.({ resolved });
              opts.hoverPopup.show(event, formatLinkHoverLabel(resolved), opts.hoverHint);
            },
            leave() {
              opts.hoverPopup.hide();
              opts.onHoverChange?.(null);
            },
          };
        }),
      );
    },
  });
}
