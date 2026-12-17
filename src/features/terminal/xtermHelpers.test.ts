import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  clipboardReadTextMock,
  clipboardSaveImageMock,
  clipboardWriteTextMock,
  ptyWriteMock,
  sftpUploadTempImageMock,
} = vi.hoisted(() => ({
  clipboardReadTextMock: vi.fn<() => Promise<string>>(),
  clipboardSaveImageMock: vi.fn<() => Promise<{ absPath: string; fileName: string } | null>>(),
  clipboardWriteTextMock: vi.fn<(text: string) => Promise<void>>(),
  ptyWriteMock: vi.fn<() => Promise<void>>(),
  sftpUploadTempImageMock: vi.fn<() => Promise<string>>(),
}));

vi.mock('@/core/ipc', () => ({
  clipboardReadText: clipboardReadTextMock,
  clipboardSaveImage: clipboardSaveImageMock,
  clipboardWriteText: clipboardWriteTextMock,
  ptyAck: vi.fn(async () => {}),
  ptyWrite: ptyWriteMock,
  sftpUploadTempImage: sftpUploadTempImageMock,
}));

import { resolveInitialSearchQuery, resolveSearchEnterDirection } from './PaneSearchBar';
import { nextDefaultWorktreeBranch } from './storeHelpers';
import { createXtermEditHandler } from './terminalSmartEdit';
import {
  attachTerminalLinkProvider,
  isLikelyImageReferenceText,
  normalizeTerminalPastePayload,
  pasteClipboardIntoTerminal,
  writePreservingScrollback,
} from './xtermHelpers';

const baseLaunchSpec = {
  imagePasteMode: 'path' as const,
  fileRefTemplate: '@{{relPath}} ',
  sshHostId: null,
};

describe('pasteClipboardIntoTerminal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ptyWriteMock.mockResolvedValue(undefined);
  });

  it('prefers clipboard image when accompanying text is only an image URL or filename (WIN-FE-12)', async () => {
    clipboardSaveImageMock.mockResolvedValue({
      absPath: 'C:\\Temp\\clip-1.png',
      fileName: 'clip-1.png',
    });
    clipboardReadTextMock.mockResolvedValue('https://example.com/image.png');
    const writeText = vi.fn();
    const onImagePasted = vi.fn();
    const onError = vi.fn();

    await pasteClipboardIntoTerminal({
      projectRoot: 'C:\\Work\\repo',
      term: null,
      getPtyId: () => 'pty-1',
      launchSpec: baseLaunchSpec as never,
      writeText,
      onImagePasted,
      onError,
    });

    expect(writeText).not.toHaveBeenCalled();
    expect(ptyWriteMock).toHaveBeenCalledTimes(1);
    expect(onImagePasted).toHaveBeenCalledWith('clip-1.png');
    expect(onError).not.toHaveBeenCalled();
  });

  it('prefers plain text over bitmap preview when pasting rich text or spreadsheet cells (TERM-UX-02)', async () => {
    clipboardSaveImageMock.mockResolvedValue({
      absPath: 'C:\\Temp\\cells.png',
      fileName: 'cells.png',
    });
    clipboardReadTextMock.mockResolvedValue('Alice\t42\r\nBob\t99');
    const writeText = vi.fn();
    const onImagePasted = vi.fn();

    await pasteClipboardIntoTerminal({
      projectRoot: 'C:\\Work\\repo',
      term: null,
      getPtyId: () => 'pty-1',
      launchSpec: baseLaunchSpec as never,
      writeText,
      onImagePasted,
      onError: vi.fn(),
    });

    expect(clipboardSaveImageMock).not.toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledWith('Alice\t42\rBob\t99');
    expect(onImagePasted).not.toHaveBeenCalled();
    expect(isLikelyImageReferenceText('Screenshot 2026-12-16.png')).toBe(true);
    expect(isLikelyImageReferenceText('echo hello world')).toBe(false);
  });

  it('falls back to clipboard text when no bitmap is present', async () => {
    clipboardSaveImageMock.mockResolvedValue(null);
    clipboardReadTextMock.mockResolvedValue('echo hello');
    const writeText = vi.fn();
    const onImagePasted = vi.fn();

    await pasteClipboardIntoTerminal({
      projectRoot: '/repo',
      term: null,
      getPtyId: () => 'pty-1',
      launchSpec: baseLaunchSpec as never,
      writeText,
      onImagePasted,
      onError: vi.fn(),
    });

    expect(writeText).toHaveBeenCalledWith('echo hello');
    expect(onImagePasted).not.toHaveBeenCalled();
  });

  it('normalizes non-bracketed CRLF/LF newlines to CR on paste (WIN-FE-11)', () => {
    expect(normalizeTerminalPastePayload('echo 1\r\necho 2\necho 3', false)).toBe(
      'echo 1\recho 2\recho 3',
    );
    expect(normalizeTerminalPastePayload('echo 1\r\necho 2', true)).toBe(
      '\x1b[200~echo 1\r\necho 2\x1b[201~',
    );
  });
});

describe('createXtermEditHandler smart select-all lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clipboardWriteTextMock.mockResolvedValue(undefined);
    clipboardSaveImageMock.mockResolvedValue(null);
  });

  function createMockXtermForEdit(rawLine: string) {
    let selectionPos:
      | { start: { x: number; y: number }; end: { x: number; y: number } }
      | undefined;
    let selectionText = '';
    const selectMock = vi.fn((col: number, row: number, len: number) => {
      selectionPos = {
        start: { x: col, y: row },
        end: { x: col + len, y: row },
      };
      selectionText = rawLine.slice(col, col + len);
    });
    const selectAllMock = vi.fn(() => {
      selectionPos = { start: { x: 0, y: 0 }, end: { x: 80, y: 0 } };
      selectionText = rawLine;
    });
    const clearSelectionMock = vi.fn(() => {
      selectionPos = undefined;
      selectionText = '';
    });
    const focusMock = vi.fn();

    const term = {
      cols: 80,
      rows: 24,
      modes: { bracketedPasteMode: true, applicationCursorKeysMode: false },
      buffer: {
        active: {
          type: 'normal' as const,
          cursorX: rawLine.length,
          cursorY: 0,
          viewportY: 0,
          baseY: 0,
          length: 1,
          getLine: (idx: number) =>
            idx === 0
              ? {
                  isWrapped: false,
                  translateToString: (trimRight = false, s = 0, e = 80) => {
                    const out = rawLine.slice(s, e);
                    return trimRight ? out.replace(/\s+$/, '') : out;
                  },
                }
              : undefined,
        },
      },
      select: selectMock,
      selectAll: selectAllMock,
      clearSelection: clearSelectionMock,
      hasSelection: () => selectionPos !== undefined,
      getSelection: () => selectionText,
      getSelectionPosition: () => selectionPos,
      focus: focusMock,
    };
    return { term, selectMock, selectAllMock, clearSelectionMock, focusMock };
  }

  it('selects only prompt input on first selectAll and expands to full buffer on second selectAll', () => {
    const { term, selectMock, selectAllMock } = createMockXtermForEdit('> fix bug');
    const handler = createXtermEditHandler({
      term: term as never,
      getProjectRoot: () => '/repo',
      getPtyId: () => 'pty-1',
      launchSpec: baseLaunchSpec as never,
      writeText: vi.fn(),
      onCopied: vi.fn(),
      onImagePasted: vi.fn(),
      onError: vi.fn(),
      onCopyFailed: vi.fn(),
    });

    handler.selectAll();
    expect(selectMock).toHaveBeenCalledWith(2, 0, 7);
    expect(selectAllMock).not.toHaveBeenCalled();
    expect(handler.hasActiveInputSelection()).toBe(true);

    // Second selectAll expands to the full terminal buffer.
    handler.selectAll();
    expect(selectAllMock).toHaveBeenCalledTimes(1);
    expect(handler.hasActiveInputSelection()).toBe(false);
  });

  it('copies clean text, cuts via clear sequence, and replaces selection on paste', async () => {
    const { term, clearSelectionMock } = createMockXtermForEdit('> old prompt');
    const writeText = vi.fn();
    const onCopied = vi.fn();
    const handler = createXtermEditHandler({
      term: term as never,
      getProjectRoot: () => '/repo',
      getPtyId: () => 'pty-1',
      launchSpec: baseLaunchSpec as never,
      writeText,
      onCopied,
      onImagePasted: vi.fn(),
      onError: vi.fn(),
      onCopyFailed: vi.fn(),
    });

    handler.selectAll();
    expect(handler.cutSelection()).toBe(true);
    await Promise.resolve();
    expect(clipboardWriteTextMock).toHaveBeenCalledWith('old prompt');
    expect(onCopied).toHaveBeenCalledWith(10);
    expect(writeText).toHaveBeenCalledWith('\x05\x15');
    expect(clearSelectionMock).toHaveBeenCalled();
    expect(handler.hasActiveInputSelection()).toBe(false);

    writeText.mockClear();
    clipboardReadTextMock.mockResolvedValue('new prompt');
    handler.selectAll();
    handler.pasteClipboard();
    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('\x05\x15\x1b[200~new prompt\x1b[201~');
    });
  });
});

describe('attachTerminalLinkProvider wrapped rows (TERM-UX-01)', () => {
  function makeMockBufferLine(text: string, isWrapped: boolean) {
    return {
      isWrapped,
      length: text.length,
      translateToString: (trimRight = false) => (trimRight ? text.replace(/\s+$/, '') : text),
      getCell: (col: number) => {
        const ch = text[col];
        return ch === undefined
          ? undefined
          : {
              getWidth: () => 1,
              getChars: () => ch,
            };
      },
    };
  }

  it('coalesces wrapped URLs and deep file paths across continuation rows', () => {
    const rows = [
      makeMockBufferLine('Visit https://auth.example.com/oauth/authorize?client_id=123', false),
      makeMockBufferLine('456&redirect_uri=http://localhost:8080/cb and check src/feat', true),
      makeMockBufferLine('ures/terminal/xtermHelpers.ts:275   ', true),
    ];
    type MockProvider = {
      provideLinks: (
        line: number,
        cb: (links: Array<{ text: string; range: unknown }> | undefined) => void,
      ) => void;
    };
    const captured: { provider: MockProvider | null } = { provider: null };
    const term = {
      buffer: {
        active: {
          getLine: (idx: number) => rows[idx],
        },
      },
      registerLinkProvider: (p: MockProvider) => {
        captured.provider = p;
        return { dispose: vi.fn() };
      },
    };

    attachTerminalLinkProvider(term as never, {
      isMac: true,
      getContext: () => ({ projectRoot: '/repo', liveCwd: '/repo', sshHostId: null }),
      hoverPopup: { show: vi.fn(), hide: vi.fn() } as never,
      hoverHint: 'Cmd+Click',
      onActivateResolved: vi.fn(),
    });

    let foundRow1: Array<{ text: string; range: unknown }> | undefined;
    captured.provider?.provideLinks(1, (links) => {
      foundRow1 = links;
    });
    expect(foundRow1).toHaveLength(1);
    expect(foundRow1?.[0]?.text).toBe(
      'https://auth.example.com/oauth/authorize?client_id=123456&redirect_uri=http://localhost:8080/cb',
    );
    expect(foundRow1?.[0]?.range).toEqual({
      start: { x: 7, y: 1 },
      end: { x: 41, y: 2 },
    });

    let foundRow3: Array<{ text: string; range: unknown }> | undefined;
    captured.provider?.provideLinks(3, (links) => {
      foundRow3 = links;
    });
    expect(foundRow3).toHaveLength(1);
    expect(foundRow3?.[0]?.text).toBe('src/features/terminal/xtermHelpers.ts:275');
    expect(foundRow3?.[0]?.range).toEqual({
      start: { x: 53, y: 2 },
      end: { x: 33, y: 3 },
    });
  });
});

describe('PaneSearchBar and QuickLauncher helpers (TERM-UX-04 / CLI-UX-05)', () => {
  it('steps upward on Enter, downward on Shift+Enter, and seeds single-line selection only', () => {
    expect(resolveSearchEnterDirection(false)).toBe(-1);
    expect(resolveSearchEnterDirection(true)).toBe(1);
    expect(resolveInitialSearchQuery('  TypeError  ')).toBe('TypeError');
    expect(resolveInitialSearchQuery('line1\nline2')).toBe('');
    expect(resolveInitialSearchQuery('   ')).toBe('');
  });

  it('picks the next unused worktree branch name', () => {
    expect(nextDefaultWorktreeBranch([])).toBe('feat/agent-1');
    expect(nextDefaultWorktreeBranch(['feat/agent-1', 'feat/agent-2'])).toBe('feat/agent-3');
    expect(nextDefaultWorktreeBranch(['feat/agent-1', 'feat/agent-3'])).toBe('feat/agent-2');
  });
});

describe('writePreservingScrollback (TERM-UX-05)', () => {
  it('restores the locked distance from bottom after scrollback advances', () => {
    const scrollToLine = vi.fn();
    let viewportY = 10;
    let baseY = 40;
    const term = {
      buffer: {
        active: {
          type: 'normal' as const,
          get viewportY() {
            return viewportY;
          },
          get baseY() {
            return baseY;
          },
        },
      },
      write: (_chunk: Uint8Array | string, cb?: () => void) => {
        // Simulate new output pushing the ring: baseY grows and viewport follows bottom.
        baseY += 5;
        viewportY = baseY;
        cb?.();
      },
      scrollToLine: (line: number) => {
        viewportY = line;
        scrollToLine(line);
      },
    };
    writePreservingScrollback(term as never, 'more-output');
    // Locked offset was 40-10=30; after baseY=45 target is 15.
    expect(scrollToLine).toHaveBeenCalledWith(15);
    expect(viewportY).toBe(15);
  });
});
