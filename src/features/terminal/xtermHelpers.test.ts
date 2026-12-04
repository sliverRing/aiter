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

import { createXtermEditHandler } from './terminalSmartEdit';
import {
  normalizeTerminalPastePayload,
  pasteClipboardIntoTerminal,
  resolveSpawnArgsForPane,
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

  it('prefers clipboard image over fallback plain text on Ctrl+V paste (WIN-FE-12)', async () => {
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

    expect(clipboardReadTextMock).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
    expect(ptyWriteMock).toHaveBeenCalledTimes(1);
    expect(onImagePasted).toHaveBeenCalledWith('clip-1.png');
    expect(onError).not.toHaveBeenCalled();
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

  it('matches both builtin antigravity preset ID and cli-antigravity in resolveSpawnArgsForPane (REL-05)', () => {
    expect(
      resolveSpawnArgsForPane({ presetId: 'antigravity', command: 'custom-wrapper', args: [] }, 60),
    ).toEqual(['--hide-header']);
    expect(
      resolveSpawnArgsForPane({ presetId: 'cli-antigravity', command: 'agy', args: [] }, 60),
    ).toEqual(['--hide-header']);
    expect(
      resolveSpawnArgsForPane({ presetId: 'antigravity', command: 'agy', args: [] }, 100),
    ).toBeNull();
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
