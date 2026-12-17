import { parseOsc133Payload } from '@/core/utils';

export interface TerminalMarkerLike {
  readonly line: number;
  dispose(): void;
}

export interface TerminalLineLike {
  translateToString(trimRight?: boolean): string;
}

export interface TerminalBufferLike {
  readonly length: number;
  readonly cursorX?: number;
  readonly cursorY?: number;
  readonly baseY?: number;
  getLine(index: number): TerminalLineLike | undefined;
}

export interface PromptInputAnchor {
  promptLine: number;
  inputStartLine: number;
  inputStartCol: number | null;
}

export interface TerminalLikeForBlocks {
  readonly buffer: { readonly active: TerminalBufferLike };
  registerMarker(cursorYOffset?: number): TerminalMarkerLike | undefined;
}

export interface CommandBlockSnapshot {
  id: number;
  command: string;
  exitCode: number | null;
  durationMs: number | null;
  promptLine: number;
  outputStartLine: number;
  endLine: number;
}

export interface VisibleCommandMarker {
  id: number;
  rowOffset: number;
  exitCode: number | null;
}

export function areVisibleMarkersEqual(
  a: readonly VisibleCommandMarker[],
  b: readonly VisibleCommandMarker[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      !left ||
      !right ||
      left.id !== right.id ||
      left.rowOffset !== right.rowOffset ||
      left.exitCode !== right.exitCode
    ) {
      return false;
    }
  }
  return true;
}

export interface PromptJumpState {
  viewportY: number;
  baseY: number;
  cursorY: number;
  lastJumpLine: number | null;
}

export interface PromptJumpResult {
  targetLine: number | null;
  nextLastJumpLine: number | null;
  scrollToBottom: boolean;
}

export function resolveNextPromptJump(
  tracker: Pick<CommandBlockTracker, 'findAdjacentPromptLine'>,
  state: PromptJumpState,
  direction: -1 | 1,
): PromptJumpResult {
  const refLine =
    state.lastJumpLine !== null
      ? state.lastJumpLine
      : state.viewportY >= state.baseY
        ? state.baseY + state.cursorY
        : state.viewportY;
  const target = tracker.findAdjacentPromptLine(refLine, direction);
  if (target !== null) {
    return {
      targetLine: target,
      nextLastJumpLine: target,
      scrollToBottom: false,
    };
  }
  if (direction === 1) {
    return {
      targetLine: null,
      nextLastJumpLine: null,
      scrollToBottom: true,
    };
  }
  return {
    targetLine: null,
    nextLastJumpLine: state.lastJumpLine,
    scrollToBottom: false,
  };
}

interface PendingBlock {
  promptMarker: TerminalMarkerLike | null;
  inputStartMarker: TerminalMarkerLike | null;
  inputStartCol: number | null;
  outputStartMarker: TerminalMarkerLike | null;
  command: string;
  startedAt: number | null;
}

interface CompletedBlock {
  id: number;
  command: string;
  exitCode: number | null;
  durationMs: number | null;
  promptMarker: TerminalMarkerLike | null;
  outputStartMarker: TerminalMarkerLike | null;
  outputStartsOnNextLine: boolean;
  endMarker: TerminalMarkerLike | null;
}

const MAX_COMMAND_BLOCKS = 200;

function disposeMarkers(markers: Array<TerminalMarkerLike | null | undefined>): void {
  for (const m of markers) {
    try {
      m?.dispose();
    } catch {
      // Ignore xterm marker double-dispose edge cases
    }
  }
}

export class CommandBlockTracker {
  private readonly term: TerminalLikeForBlocks;
  private blocks: CompletedBlock[] = [];
  private pending: PendingBlock | null = null;
  private nextBlockId = 1;

  constructor(term: TerminalLikeForBlocks) {
    this.term = term;
  }

  private safeMarker(): TerminalMarkerLike | null {
    try {
      return this.term.registerMarker(0) ?? null;
    } catch {
      return null;
    }
  }

  private readLines(startLine: number, endExclusive: number): string {
    if (startLine < 0 || endExclusive <= startLine) return '';
    const buf = this.term.buffer.active;
    const upper = Math.min(buf.length, endExclusive);
    const out: string[] = [];
    for (let i = startLine; i < upper; i += 1) {
      out.push(buf.getLine(i)?.translateToString(true) ?? '');
    }
    while (out.length > 0 && out[out.length - 1] === '') {
      out.pop();
    }
    return out.join('\n');
  }

  private ensurePending(): PendingBlock {
    if (!this.pending) {
      this.pending = {
        promptMarker: this.safeMarker(),
        inputStartMarker: null,
        inputStartCol: null,
        outputStartMarker: null,
        command: '',
        startedAt: null,
      };
    }
    return this.pending;
  }

  handleOsc133(payload: string): CommandBlockSnapshot | null {
    const signal = parseOsc133Payload(payload);
    if (!signal) return null;

    if (signal.kind === 'A') {
      if (this.pending) {
        disposeMarkers([
          this.pending.promptMarker,
          this.pending.inputStartMarker,
          this.pending.outputStartMarker,
        ]);
      }
      this.pending = {
        promptMarker: this.safeMarker(),
        inputStartMarker: null,
        inputStartCol: null,
        outputStartMarker: null,
        command: '',
        startedAt: null,
      };
      return null;
    }

    if (signal.kind === 'B') {
      const current = this.ensurePending();
      disposeMarkers([current.inputStartMarker]);
      current.inputStartMarker = this.safeMarker();
      current.inputStartCol =
        typeof this.term.buffer.active.cursorX === 'number'
          ? this.term.buffer.active.cursorX
          : null;
      return null;
    }

    if (signal.kind === 'C') {
      const current = this.ensurePending();
      current.command = signal.cmdline ?? current.command;
      if (!current.outputStartMarker) {
        current.outputStartMarker = this.safeMarker();
      }
      current.startedAt = Date.now();
      return null;
    }

    const current = this.pending;
    if (!current) return null;

    let inferredCommand = '';
    if (current.startedAt === null) {
      const inputLine = current.inputStartMarker?.line ?? -1;
      if (inputLine >= 0) {
        const rawInputRow =
          this.term.buffer.active.getLine(inputLine)?.translateToString(true) ?? '';
        const startCol = Math.max(0, current.inputStartCol ?? 0);
        inferredCommand = rawInputRow.slice(startCol).trim();
      }
      if (!inferredCommand) {
        disposeMarkers([current.promptMarker, current.inputStartMarker, current.outputStartMarker]);
        this.pending = null;
        return null;
      }
    }

    const endMarker = this.safeMarker();
    const promptLine = current.promptMarker?.line ?? -1;
    const inputLine = current.inputStartMarker?.line ?? promptLine;
    let outputStartMarker = current.outputStartMarker;
    if (!outputStartMarker && current.startedAt === null && current.inputStartMarker) {
      outputStartMarker = current.inputStartMarker;
    } else {
      disposeMarkers([current.inputStartMarker]);
    }
    const outputStartLine =
      current.outputStartMarker?.line ??
      (current.startedAt === null
        ? Math.min(inputLine + 1, endMarker?.line ?? inputLine)
        : promptLine);
    const endLine = endMarker?.line ?? outputStartLine;
    const fallbackPrompt =
      promptLine >= 0
        ? (this.term.buffer.active.getLine(promptLine)?.translateToString(true) ?? '').trim()
        : '';
    const block: CompletedBlock = {
      id: this.nextBlockId,
      command: current.command.trim() || inferredCommand || fallbackPrompt,
      exitCode: signal.exitCode,
      durationMs: current.startedAt === null ? 0 : Math.max(0, Date.now() - current.startedAt),
      promptMarker: current.promptMarker,
      outputStartMarker,
      outputStartsOnNextLine: current.startedAt === null && current.outputStartMarker === null,
      endMarker,
    };
    this.nextBlockId += 1;
    this.pending = null;
    this.blocks.push(block);

    while (this.blocks.length > MAX_COMMAND_BLOCKS) {
      const evicted = this.blocks.shift();
      if (evicted) {
        disposeMarkers([evicted.promptMarker, evicted.outputStartMarker, evicted.endMarker]);
      }
    }

    return {
      id: block.id,
      command: block.command,
      exitCode: block.exitCode,
      durationMs: block.durationMs,
      promptLine,
      outputStartLine,
      endLine,
    };
  }

  getVisibleMarkers(viewportY: number, rows: number): VisibleCommandMarker[] {
    const visible: VisibleCommandMarker[] = [];
    const maxLine = viewportY + Math.max(1, rows);
    for (const block of this.blocks) {
      const line = block.promptMarker?.line ?? block.outputStartMarker?.line ?? -1;
      if (line >= viewportY && line < maxLine) {
        visible.push({
          id: block.id,
          rowOffset: line - viewportY,
          exitCode: block.exitCode,
        });
      }
    }
    return visible;
  }

  findAdjacentPromptLine(currentLine: number, direction: -1 | 1): number | null {
    const lines = this.blocks.map((b) => b.promptMarker?.line ?? -1).filter((line) => line >= 0);
    if (lines.length === 0) return null;
    if (direction === -1) {
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const line = lines[i];
        if (line !== undefined && line < currentLine) return line;
      }
      return null;
    }
    for (const line of lines) {
      if (line > currentLine) return line;
    }
    return null;
  }

  extractBlockOutput(
    blockId?: number,
  ): { command: string; exitCode: number | null; output: string } | null {
    const target =
      blockId !== undefined
        ? this.blocks.find((b) => b.id === blockId)
        : this.blocks[this.blocks.length - 1];
    if (!target) return null;

    const promptLine = target.promptMarker?.line ?? -1;
    const outputLine = target.outputStartMarker?.line ?? -1;
    const endLine = target.endMarker?.line ?? -1;
    const startLine =
      outputLine >= 0
        ? target.outputStartsOnNextLine || (promptLine >= 0 && outputLine === promptLine)
          ? outputLine + 1
          : outputLine
        : promptLine >= 0
          ? promptLine + 1
          : -1;
    const output = startLine >= 0 && endLine > startLine ? this.readLines(startLine, endLine) : '';

    return {
      command: target.command,
      exitCode: target.exitCode,
      output,
    };
  }

  getActivePromptInputAnchor(): PromptInputAnchor | null {
    if (!this.pending || this.pending.startedAt !== null) return null;
    const promptLine = this.pending.promptMarker?.line ?? -1;
    const inputStartLine = this.pending.inputStartMarker?.line ?? promptLine;
    if (inputStartLine < 0) return null;
    return {
      promptLine: promptLine >= 0 ? promptLine : inputStartLine,
      inputStartLine,
      inputStartCol:
        this.pending.inputStartMarker && this.pending.inputStartMarker.line >= 0
          ? this.pending.inputStartCol
          : null,
    };
  }

  clear(): void {
    if (this.pending) {
      disposeMarkers([
        this.pending.promptMarker,
        this.pending.inputStartMarker,
        this.pending.outputStartMarker,
      ]);
      this.pending = null;
    }
    for (const block of this.blocks) {
      disposeMarkers([block.promptMarker, block.outputStartMarker, block.endMarker]);
    }
    this.blocks = [];
  }

  dispose(): void {
    this.clear();
  }
}

export function extractFullBufferText(term: TerminalLikeForBlocks): string {
  const buf = term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < buf.length; i += 1) {
    lines.push(buf.getLine(i)?.translateToString(true) ?? '');
  }
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines.join('\n');
}
