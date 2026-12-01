import { describe, expect, it, vi } from 'vitest';

const ipcMocks = vi.hoisted(() => ({
  clipboardReadText: vi.fn(() => Promise.resolve('')),
  clipboardSaveImage: vi.fn(() =>
    Promise.resolve<{ absPath: string; fileName: string; width: number; height: number } | null>(
      null,
    ),
  ),
  ptyWrite: vi.fn(() => Promise.resolve()),
  ptyAck: vi.fn(() => Promise.resolve()),
  sftpUploadTempImage: vi.fn((_hostId: string, path: string) =>
    Promise.resolve(`/tmp/aiter-paste-${path.split('/').pop() ?? 'clip.png'}`),
  ),
}));

vi.mock('@/core/ipc', () => ipcMocks);

import {
  type LinkCellLike,
  type LinkLineLike,
  clipboardEventHasImage,
  createOsc8LinkHandler,
  createPtyBackpressureWriter,
  formatShellCdCommand,
  handleTerminalImagePaste,
  mapStringRangeToCellRange,
  pasteClipboardIntoTerminal,
  readPaneTailSync,
  registerPaneTailReader,
  resolveSpawnArgsForPane,
  shouldInterceptTuiLinkClick,
  shouldSuppressFailedExitBanner,
  writePreservingScrollback,
} from './xtermHelpers';

it('reuses terminal tails until their own buffer changes, including an empty buffer', () => {
  const read = vi.fn(() => ['first']);
  const registration = registerPaneTailReader('a', read);
  expect(readPaneTailSync('a')).toEqual(['first']);
  expect(readPaneTailSync('a')).toEqual(['first']);
  expect(read).toHaveBeenCalledTimes(1);
  registration.invalidate();
  read.mockReturnValue([]);
  expect(readPaneTailSync('a')).toEqual([]);
  expect(read).toHaveBeenCalledTimes(2);
  registration.dispose();
  expect(readPaneTailSync('a')).toBeNull();
});

function buildMockWideLine(tokens: Array<{ ch: string; width: number }>): LinkLineLike {
  const cells: LinkCellLike[] = [];
  for (const token of tokens) {
    cells.push({ getChars: () => token.ch, getWidth: () => token.width });
    for (let i = 1; i < token.width; i += 1) {
      cells.push({ getChars: () => '', getWidth: () => 0 });
    }
  }
  return {
    length: cells.length,
    getCell: (idx) => cells[idx],
  };
}

describe('xtermHelpers link routing and cell geometry', () => {
  it('maps string indices past double-width CJK characters to exact 1-based cell columns', () => {
    const line = buildMockWideLine([
      { ch: '查', width: 2 },
      { ch: '看', width: 2 },
      { ch: ' ', width: 1 },
      ...'src/App.tsx'.split('').map((ch) => ({ ch, width: 1 })),
    ]);
    // String: '查看 src/App.tsx' -> 'src/App.tsx' sits at string [3, 14) and cell [6, 16]
    expect(mapStringRangeToCellRange(line, 3, 14, 12)).toEqual({
      start: { x: 6, y: 12 },
      end: { x: 16, y: 12 },
    });

    const cjkLine = buildMockWideLine([
      { ch: '文', width: 2 },
      { ch: '件', width: 2 },
      { ch: '.', width: 1 },
      { ch: 'm', width: 1 },
      { ch: 'd', width: 1 },
    ]);
    expect(mapStringRangeToCellRange(cjkLine, 0, 5, 1)).toEqual({
      start: { x: 1, y: 1 },
      end: { x: 7, y: 1 },
    });
  });

  it('handles OSC 8 link hover/activate with modifier checks and scheme filtering', () => {
    const show = vi.fn();
    const hide = vi.fn();
    const onActivateResolved = vi.fn();
    const onHoverChange = vi.fn();
    const handler = createOsc8LinkHandler({
      isMac: true,
      hoverHint: 'Cmd+Click to open',
      getContext: () => ({ projectRoot: '/Volumes/梵想/项目/aiter', liveCwd: null }),
      hoverPopup: { show, hide, dispose: vi.fn() },
      onActivateResolved,
      onHoverChange,
    });

    expect(handler.allowNonHttpProtocols).toBe(true);

    const mouseEventNoMod = {
      metaKey: false,
      ctrlKey: false,
      clientX: 20,
      clientY: 30,
    } as MouseEvent;
    const mouseEventCmd = { metaKey: true, ctrlKey: false, clientX: 20, clientY: 30 } as MouseEvent;
    const dummyRange = { start: { x: 1, y: 1 }, end: { x: 10, y: 1 } };
    const cjkUri = 'file:///Volumes/%E6%A2%B5%E6%83%B3/%E9%A1%B9%E7%9B%AE/aiter/src/App.tsx#L9';

    handler.hover?.(mouseEventNoMod, cjkUri, dummyRange);
    expect(onHoverChange).toHaveBeenCalledWith({
      resolved: {
        kind: 'file',
        relPath: 'src/App.tsx',
        absPath: '/Volumes/梵想/项目/aiter/src/App.tsx',
        line: 9,
        col: undefined,
      },
    });
    expect(show).toHaveBeenCalledWith(mouseEventNoMod, 'src/App.tsx:9', 'Cmd+Click to open');

    handler.activate(mouseEventNoMod, 'https://tauri.app', dummyRange);
    expect(onActivateResolved).not.toHaveBeenCalled();

    handler.activate(mouseEventCmd, 'javascript:alert(1)', dummyRange);
    expect(onActivateResolved).not.toHaveBeenCalled();

    handler.hover?.(mouseEventCmd, 'javascript:alert(1)', dummyRange);
    expect(hide).toHaveBeenCalled();

    handler.activate(mouseEventCmd, cjkUri, dummyRange);
    expect(onActivateResolved).toHaveBeenCalledWith({
      kind: 'file',
      relPath: 'src/App.tsx',
      absPath: '/Volumes/梵想/项目/aiter/src/App.tsx',
      line: 9,
      col: undefined,
    });

    handler.leave?.(mouseEventNoMod, 'https://tauri.app', dummyRange);
    expect(onHoverChange).toHaveBeenLastCalledWith(null);
  });

  it('intercepts TUI mouse-tracking clicks only for left button with platform modifier', () => {
    expect(
      shouldInterceptTuiLinkClick('none', { button: 0, metaKey: true, ctrlKey: false }, true),
    ).toBe(false);
    expect(
      shouldInterceptTuiLinkClick('vt200', { button: 0, metaKey: false, ctrlKey: false }, true),
    ).toBe(false);
    expect(
      shouldInterceptTuiLinkClick('vt200', { button: 2, metaKey: true, ctrlKey: false }, true),
    ).toBe(false);
    expect(
      shouldInterceptTuiLinkClick('any', { button: 0, metaKey: true, ctrlKey: false }, true),
    ).toBe(true);
    expect(
      shouldInterceptTuiLinkClick('any', { button: 0, metaKey: true, ctrlKey: false }, false),
    ).toBe(false);
    expect(
      shouldInterceptTuiLinkClick('vt200', { button: 0, metaKey: false, ctrlKey: true }, false),
    ).toBe(true);
  });

  it('suppresses noisy non-error exit codes while keeping real failures', () => {
    expect(shouldSuppressFailedExitBanner('rg foo src', 1)).toBe(true);
    expect(shouldSuppressFailedExitBanner('grep -rn bar .', 1)).toBe(true);
    expect(shouldSuppressFailedExitBanner('git -C /repo diff --quiet', 1)).toBe(true);
    expect(shouldSuppressFailedExitBanner('cat a | rg missing', 1)).toBe(true);
    expect(shouldSuppressFailedExitBanner('npm test', 130)).toBe(true);
    expect(shouldSuppressFailedExitBanner('yes | head -n 1', 141)).toBe(true);
    expect(shouldSuppressFailedExitBanner('sleep 10', 143)).toBe(true);

    expect(shouldSuppressFailedExitBanner('npm test', 1)).toBe(false);
    expect(shouldSuppressFailedExitBanner('git commit -m test', 1)).toBe(false);
    expect(shouldSuppressFailedExitBanner('cargo build', 101)).toBe(false);
  });

  it('handles mixed image+text paste, scrollback preservation, and cross-shell cd commands', async () => {
    const clipboardData = {
      items: [{ kind: 'file', type: 'image/png' }],
      files: [{ type: 'image/png' }],
      getData: () => 'screenshot.png',
    } as unknown as DataTransfer;
    expect(clipboardEventHasImage(clipboardData)).toBe(true);

    ipcMocks.clipboardSaveImage.mockResolvedValueOnce({
      absPath: '/tmp/clip.png',
      fileName: 'clip.png',
      width: 100,
      height: 100,
    });
    const preventDefault = vi.fn();
    const onPasted = vi.fn();
    const onFallback = vi.fn();
    handleTerminalImagePaste(
      { clipboardData, preventDefault } as unknown as ClipboardEvent,
      '/repo',
      () => 'pty-1',
      {
        presetId: 'aider',
        title: 'Aider',
        command: 'aider',
        args: [],
        env: null,
        newlineSequence: '\x1b\r',
        fileRefTemplate: '/add {{relPath}}\n',
        lineRefTemplate: '{{relPath}}',
        imagePasteMode: 'template',
        triggers: [],
      },
      onPasted,
      vi.fn(),
      onFallback,
    );
    expect(preventDefault).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    await Promise.resolve();
    expect(onPasted).toHaveBeenCalledWith('clip.png');
    expect(onFallback).not.toHaveBeenCalled();

    const scrollToLine = vi.fn();
    const mockTerm = {
      buffer: { active: { type: 'normal', viewportY: 12, baseY: 80 } },
      write: (_chunk: Uint8Array | string, cb?: () => void) => {
        mockTerm.buffer.active.viewportY = 80;
        cb?.();
      },
      scrollToLine,
    };
    writePreservingScrollback(
      mockTerm as unknown as Parameters<typeof writePreservingScrollback>[0],
      'ok',
    );
    expect(scrollToLine).toHaveBeenCalledWith(12);

    expect(formatShellCdCommand('/repo/app', 'zsh')).toBe("cd '/repo/app'\r");
    expect(formatShellCdCommand('D:\\work\\demo', 'powershell.exe')).toBe(
      "Set-Location -LiteralPath 'D:\\work\\demo'\r",
    );
    expect(formatShellCdCommand('D:\\work\\demo', 'cmd.exe')).toBe('cd /d "D:\\work\\demo"\r');
    expect(formatShellCdCommand('D:\\work\\demo', 'bash.exe')).toBe("cd 'D:/work/demo'\r");
    expect(formatShellCdCommand('/d/work/demo', 'bash.exe')).toBe("cd '/d/work/demo'\r");
  });

  it('adds --hide-header for narrow Antigravity CLI panes', () => {
    expect(
      resolveSpawnArgsForPane(
        { presetId: 'cli-antigravity', command: 'agy', args: ['--chat'] },
        79,
      ),
    ).toEqual(['--chat', '--hide-header']);
    expect(
      resolveSpawnArgsForPane({ presetId: 'cli-antigravity', command: 'agy.exe', args: [] }, 80),
    ).toBeNull();
    expect(
      resolveSpawnArgsForPane(
        { presetId: 'custom', command: 'C:\\bin\\agy.cmd', args: ['--hide-header'] },
        60,
      ),
    ).toEqual(['--hide-header']);
  });

  it('batches ptyAck backpressure credits at 64 KiB and flushes small tails on timer', () => {
    vi.useFakeTimers();
    ipcMocks.ptyAck.mockClear();
    const mockTerm = {
      buffer: { active: { type: 'normal', viewportY: 0, baseY: 0 } },
      write: (_chunk: Uint8Array | string, cb?: () => void) => {
        cb?.();
      },
      scrollToLine: vi.fn(),
    } as unknown as Parameters<typeof createPtyBackpressureWriter>[0];

    const writer = createPtyBackpressureWriter(mockTerm, () => 'pty-bp');
    writer.write(new Uint8Array(64 * 1024));
    expect(ipcMocks.ptyAck).toHaveBeenCalledTimes(1);
    expect(ipcMocks.ptyAck).toHaveBeenCalledWith('pty-bp', 64 * 1024);

    writer.write('hi');
    expect(ipcMocks.ptyAck).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(40);
    expect(ipcMocks.ptyAck).toHaveBeenCalledTimes(2);
    expect(ipcMocks.ptyAck).toHaveBeenLastCalledWith('pty-bp', 2);
    writer.dispose();
    vi.useRealTimers();
  });

  it('uploads pasted images via SFTP before injecting remote paths into SSH panes', async () => {
    ipcMocks.clipboardReadText.mockResolvedValueOnce('');
    ipcMocks.clipboardSaveImage.mockResolvedValueOnce({
      absPath: '/Users/dev/.aiter/clip-99.png',
      fileName: 'clip-99.png',
      width: 120,
      height: 80,
    });
    ipcMocks.ptyWrite.mockClear();
    ipcMocks.sftpUploadTempImage.mockClear();

    const onImagePasted = vi.fn();
    await pasteClipboardIntoTerminal({
      projectRoot: '/repo',
      term: null,
      getPtyId: () => 'pty-ssh',
      launchSpec: {
        presetId: 'ssh',
        title: 'prod',
        command: 'ssh',
        args: [],
        env: null,
        newlineSequence: '\r',
        fileRefTemplate: '{{relPath}} ',
        lineRefTemplate: '{{relPath}}',
        imagePasteMode: 'path',
        triggers: [],
        remoteKind: 'ssh',
        sshHostId: 'host-prod',
      },
      writeText: vi.fn(),
      onImagePasted,
      onError: vi.fn(),
    });

    expect(ipcMocks.sftpUploadTempImage).toHaveBeenCalledWith(
      'host-prod',
      '/Users/dev/.aiter/clip-99.png',
    );
    expect(ipcMocks.ptyWrite).toHaveBeenCalledTimes(1);
    const firstCall = ipcMocks.ptyWrite.mock.calls[0] as unknown[] | undefined;
    const payload = new TextDecoder().decode(firstCall?.[1] as Uint8Array);
    expect(payload).toContain('/tmp/aiter-paste-clip-99.png');
    expect(payload).not.toContain('/Users/dev');
    expect(onImagePasted).toHaveBeenCalledWith('clip-99.png');
  });
});
