import { describe, expect, it, vi } from 'vitest';

vi.mock('@/core/ipc', () => ({
  clipboardSaveImage: vi.fn(() => Promise.resolve(null)),
  ptyWrite: vi.fn(() => Promise.resolve()),
}));

import {
  type LinkCellLike,
  type LinkLineLike,
  createOsc8LinkHandler,
  mapStringRangeToCellRange,
  readPaneTailSync,
  registerPaneTailReader,
  shouldInterceptTuiLinkClick,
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
});
