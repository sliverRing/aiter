import { describe, expect, it, vi } from 'vitest';

import {
  CommandBlockTracker,
  extractFullBufferText,
  resolveNextPromptJump,
  type TerminalLikeForBlocks,
} from './commandBlocks';

function createMockTerminal() {
  const lines: string[] = [];
  let cursorAbsLine = 0;
  let cursorX = 0;
  const markers: Array<{ line: number; disposed: boolean; dispose: () => void }> = [];

  const term: TerminalLikeForBlocks = {
    buffer: {
      active: {
        get length() {
          return lines.length;
        },
        get cursorX() {
          return cursorX;
        },
        getLine(index: number) {
          const val = lines[index];
          return val === undefined ? undefined : { translateToString: () => val };
        },
      },
    },
    registerMarker() {
      const m = {
        line: cursorAbsLine,
        disposed: false,
        dispose: vi.fn(() => {
          m.disposed = true;
        }),
      };
      markers.push(m);
      return m;
    },
  };

  return {
    term,
    markers,
    pushLine(text: string) {
      lines.push(text);
      cursorAbsLine = lines.length - 1;
      cursorX = text.length;
    },
    advanceToLine(line: number, text: string, nextCursorX = text.length) {
      while (lines.length <= line) lines.push('');
      lines[line] = text;
      cursorAbsLine = line;
      cursorX = nextCursorX;
    },
  };
}

describe('CommandBlockTracker', () => {
  it('tracks OSC 133 command blocks, extracts output, navigates prompts, and cleans up markers', () => {
    const mock = createMockTerminal();
    const tracker = new CommandBlockTracker(mock.term);

    mock.advanceToLine(0, '$ ls -la');
    expect(tracker.handleOsc133('A')).toBeNull();
    expect(tracker.handleOsc133('C;cmdline_url=ls%20-la')).toBeNull();
    mock.advanceToLine(1, 'README.md');
    mock.advanceToLine(2, 'package.json');
    mock.advanceToLine(3, '$ cargo test');
    const first = tracker.handleOsc133('D;0');

    expect(first?.command).toBe('ls -la');
    expect(first?.exitCode).toBe(0);
    expect(tracker.extractBlockOutput(first?.id)?.output).toBe('README.md\npackage.json');

    expect(tracker.handleOsc133('A')).toBeNull();
    expect(tracker.handleOsc133('C;cmdline_url=cargo%20test')).toBeNull();
    mock.advanceToLine(4, 'error[E0425]: cannot find value');
    mock.advanceToLine(5, '$ ');
    const second = tracker.handleOsc133('D;101');

    expect(second?.command).toBe('cargo test');
    expect(second?.exitCode).toBe(101);
    expect(tracker.extractBlockOutput()?.output).toBe('error[E0425]: cannot find value');

    expect(tracker.getVisibleMarkers(0, 10)).toEqual([
      { id: 1, rowOffset: 0, exitCode: 0 },
      { id: 2, rowOffset: 3, exitCode: 101 },
    ]);

    expect(tracker.findAdjacentPromptLine(5, -1)).toBe(3);
    expect(tracker.findAdjacentPromptLine(3, -1)).toBe(0);
    expect(tracker.findAdjacentPromptLine(0, -1)).toBeNull();
    expect(tracker.findAdjacentPromptLine(0, 1)).toBe(3);
    expect(tracker.findAdjacentPromptLine(3, 1)).toBeNull();

    expect(extractFullBufferText(mock.term)).toContain('cargo test');
    expect(extractFullBufferText(mock.term)).toContain('error[E0425]');

    tracker.dispose();
    expect(mock.markers.every((m) => m.disposed)).toBe(true);
  });

  it('bounds retained blocks at 200 and disposes evicted markers', () => {
    const mock = createMockTerminal();
    const tracker = new CommandBlockTracker(mock.term);

    for (let i = 0; i < 205; i += 1) {
      mock.advanceToLine(i * 2, `$ cmd-${i}`);
      tracker.handleOsc133('A');
      tracker.handleOsc133(`C;cmdline=cmd-${i}`);
      mock.advanceToLine(i * 2 + 1, '$ ');
      tracker.handleOsc133('D;0');
    }

    // Oldest 5 blocks (3 markers each) should have been disposed
    const disposedCount = mock.markers.filter((m) => m.disposed).length;
    expect(disposedCount).toBe(15);
    expect(tracker.extractBlockOutput()?.command).toBe('cmd-204');
  });

  it('preserves first output line when OSC 133;C arrives after prompt newline and handles empty output', () => {
    const mock = createMockTerminal();
    const tracker = new CommandBlockTracker(mock.term);

    mock.advanceToLine(0, '$ false-cmd');
    tracker.handleOsc133('A');
    // Standard zsh/bash preexec runs after user's Enter newline moves cursor to line 1.
    mock.advanceToLine(1, '');
    tracker.handleOsc133('C;cmdline_url=false-cmd');
    mock.advanceToLine(1, 'fatal: single line error');
    mock.advanceToLine(2, '');
    const singleErr = tracker.handleOsc133('D;1');

    expect(singleErr?.outputStartLine).toBe(1);
    expect(tracker.extractBlockOutput(singleErr?.id)?.output).toBe('fatal: single line error');

    mock.advanceToLine(2, '$ printf "line1\\nline2\\n"');
    tracker.handleOsc133('A');
    mock.advanceToLine(3, '');
    tracker.handleOsc133('C;cmdline_url=printf');
    mock.advanceToLine(3, 'line1');
    mock.advanceToLine(4, 'line2');
    mock.advanceToLine(5, '');
    const multi = tracker.handleOsc133('D;0');
    expect(tracker.extractBlockOutput(multi?.id)?.output).toBe('line1\nline2');

    mock.advanceToLine(5, '$ true');
    tracker.handleOsc133('A');
    mock.advanceToLine(6, '');
    tracker.handleOsc133('C;cmdline_url=true');
    const empty = tracker.handleOsc133('D;0');
    expect(tracker.extractBlockOutput(empty?.id)?.output).toBe('');
  });

  it('steps through all prompts in a short buffer without viewport scroll pinning to cursor', () => {
    const mock = createMockTerminal();
    const tracker = new CommandBlockTracker(mock.term);

    mock.advanceToLine(0, '$ cmd1');
    tracker.handleOsc133('A');
    tracker.handleOsc133('C;cmdline=cmd1');
    mock.advanceToLine(1, 'ok1');
    tracker.handleOsc133('D;0');

    mock.advanceToLine(2, '$ cmd2');
    tracker.handleOsc133('A');
    tracker.handleOsc133('C;cmdline=cmd2');
    mock.advanceToLine(3, 'ok2');
    tracker.handleOsc133('D;0');

    mock.advanceToLine(4, '$ cmd3');
    tracker.handleOsc133('A');
    tracker.handleOsc133('C;cmdline=cmd3');
    mock.advanceToLine(5, 'ok3');
    tracker.handleOsc133('D;0');

    // Short buffer: baseY is 0 and viewportY stays 0 regardless of scrollToLine calls
    const step1 = resolveNextPromptJump(
      tracker,
      { viewportY: 0, baseY: 0, cursorY: 6, lastJumpLine: null },
      -1,
    );
    expect(step1).toEqual({ targetLine: 4, nextLastJumpLine: 4, scrollToBottom: false });

    const step2 = resolveNextPromptJump(
      tracker,
      { viewportY: 0, baseY: 0, cursorY: 6, lastJumpLine: step1.nextLastJumpLine },
      -1,
    );
    expect(step2).toEqual({ targetLine: 2, nextLastJumpLine: 2, scrollToBottom: false });

    const step3 = resolveNextPromptJump(
      tracker,
      { viewportY: 0, baseY: 0, cursorY: 6, lastJumpLine: step2.nextLastJumpLine },
      -1,
    );
    expect(step3).toEqual({ targetLine: 0, nextLastJumpLine: 0, scrollToBottom: false });

    const step4 = resolveNextPromptJump(
      tracker,
      { viewportY: 0, baseY: 0, cursorY: 6, lastJumpLine: step3.nextLastJumpLine },
      -1,
    );
    expect(step4).toEqual({ targetLine: null, nextLastJumpLine: 0, scrollToBottom: false });

    const down1 = resolveNextPromptJump(
      tracker,
      { viewportY: 0, baseY: 0, cursorY: 6, lastJumpLine: 2 },
      1,
    );
    expect(down1).toEqual({ targetLine: 4, nextLastJumpLine: 4, scrollToBottom: false });

    const downEnd = resolveNextPromptJump(
      tracker,
      { viewportY: 0, baseY: 0, cursorY: 6, lastJumpLine: 4 },
      1,
    );
    expect(downEnd).toEqual({ targetLine: null, nextLastJumpLine: null, scrollToBottom: true });
  });

  it('tracks active OSC 133;B prompt input anchor across A -> B -> C -> D -> A lifecycle', () => {
    const mock = createMockTerminal();
    const tracker = new CommandBlockTracker(mock.term);

    expect(tracker.getActivePromptInputAnchor()).toBeNull();

    mock.advanceToLine(0, '╭─ ~/repo (main)', 16);
    tracker.handleOsc133('A');
    expect(tracker.getActivePromptInputAnchor()).toEqual({
      promptLine: 0,
      inputStartLine: 0,
      inputStartCol: null,
    });

    mock.advanceToLine(1, '╰─❯ ', 4);
    tracker.handleOsc133('B');
    expect(tracker.getActivePromptInputAnchor()).toEqual({
      promptLine: 0,
      inputStartLine: 1,
      inputStartCol: 4,
    });

    mock.advanceToLine(1, '╰─❯ git status', 14);
    expect(tracker.getActivePromptInputAnchor()).toEqual({
      promptLine: 0,
      inputStartLine: 1,
      inputStartCol: 4,
    });

    mock.advanceToLine(2, '');
    tracker.handleOsc133('C;cmdline_url=git%20status');
    expect(tracker.getActivePromptInputAnchor()).toBeNull();

    mock.advanceToLine(3, '');
    tracker.handleOsc133('D;0');
    expect(tracker.getActivePromptInputAnchor()).toBeNull();

    mock.advanceToLine(4, '$ ', 2);
    tracker.handleOsc133('A');
    tracker.handleOsc133('B');
    expect(tracker.getActivePromptInputAnchor()).toEqual({
      promptLine: 4,
      inputStartLine: 4,
      inputStartCol: 2,
    });
  });

  it('completes PowerShell-style A -> B -> D blocks without 133;C while ignoring empty prompts', () => {
    const mock = createMockTerminal();
    const tracker = new CommandBlockTracker(mock.term);

    // Empty Enter: A -> B -> D with no text typed after prompt cursor
    mock.advanceToLine(0, 'PS C:\\repo> ', 12);
    tracker.handleOsc133('A');
    tracker.handleOsc133('B');
    mock.advanceToLine(1, 'PS C:\\repo> ', 12);
    expect(tracker.handleOsc133('D;0')).toBeNull();

    // Real command without 133;C
    tracker.handleOsc133('A');
    tracker.handleOsc133('B');
    mock.advanceToLine(1, 'PS C:\\repo> git status', 22);
    mock.advanceToLine(2, 'On branch 0.0.4');
    mock.advanceToLine(3, 'PS C:\\repo> ', 12);
    const block = tracker.handleOsc133('D;0');
    expect(block?.command).toBe('git status');
    expect(block?.exitCode).toBe(0);
    expect(tracker.extractBlockOutput(block?.id)?.output).toBe('On branch 0.0.4');
  });
});
