import { beforeEach, describe, expect, it, vi } from 'vitest';

const { clipboardReadTextMock, clipboardSaveImageMock, ptyWriteMock, sftpUploadTempImageMock } =
  vi.hoisted(() => ({
    clipboardReadTextMock: vi.fn<() => Promise<string>>(),
    clipboardSaveImageMock: vi.fn<() => Promise<{ absPath: string; fileName: string } | null>>(),
    ptyWriteMock: vi.fn<() => Promise<void>>(),
    sftpUploadTempImageMock: vi.fn<() => Promise<string>>(),
  }));

vi.mock('@/core/ipc', () => ({
  clipboardReadText: clipboardReadTextMock,
  clipboardSaveImage: clipboardSaveImageMock,
  ptyAck: vi.fn(async () => {}),
  ptyWrite: ptyWriteMock,
  sftpUploadTempImage: sftpUploadTempImageMock,
}));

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
