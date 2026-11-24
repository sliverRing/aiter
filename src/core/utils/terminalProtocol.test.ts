import type { IDisposable, Terminal } from '@xterm/xterm';
import { describe, expect, it, vi } from 'vitest';

import {
  formatColorSchemeReport,
  formatDecrpmReply,
  formatXtVersionReply,
  isTerminalProtocolReply,
  registerTerminalProtocolHandlers,
} from './terminalProtocol';

interface RegisteredCsiHandler {
  id: { prefix?: string; intermediates?: string; final: string };
  callback: (params: number[]) => boolean | Promise<boolean>;
}

interface RegisteredOscHandler {
  ident: number;
  callback: (data: string) => boolean | Promise<boolean>;
}

function createFakeTerminal() {
  const csiHandlers: RegisteredCsiHandler[] = [];
  const oscHandlers: RegisteredOscHandler[] = [];
  const noopDisposable = (): IDisposable => ({ dispose: () => undefined });

  const terminal = {
    parser: {
      registerCsiHandler(
        id: RegisteredCsiHandler['id'],
        callback: RegisteredCsiHandler['callback'],
      ): IDisposable {
        csiHandlers.push({ id, callback });
        return noopDisposable();
      },
      registerOscHandler(ident: number, callback: RegisteredOscHandler['callback']): IDisposable {
        oscHandlers.push({ ident, callback });
        return noopDisposable();
      },
    },
  } as unknown as Terminal;

  const dispatchCsi = (id: RegisteredCsiHandler['id'], params: number[]): boolean => {
    for (const h of csiHandlers) {
      if (
        (h.id.prefix ?? '') === (id.prefix ?? '') &&
        (h.id.intermediates ?? '') === (id.intermediates ?? '') &&
        h.id.final === id.final
      ) {
        if (h.callback(params) === true) return true;
      }
    }
    return false;
  };

  const dispatchOsc = (ident: number, data: string): boolean => {
    for (const h of oscHandlers) {
      if (h.ident === ident && h.callback(data) === true) return true;
    }
    return false;
  };

  return { terminal, dispatchCsi, dispatchOsc };
}

describe('terminalProtocol formatters & classifier', () => {
  it('formats Mode 2031 reports, DECRPM states, and XTVERSION strings', () => {
    expect(formatColorSchemeReport('dark')).toBe('\x1b[?997;1n');
    expect(formatColorSchemeReport('light')).toBe('\x1b[?997;2n');
    expect(formatDecrpmReply(2031, 1)).toBe('\x1b[?2031;1$y');
    expect(formatDecrpmReply(2026, 2)).toBe('\x1b[?2026;2$y');
    expect(formatXtVersionReply('0.1.0')).toBe('\x1bP>|Aiter 0.1.0\x1b\\');
  });

  it('distinguishes VT protocol responses from normal keyboard input', () => {
    expect(isTerminalProtocolReply('\x1b]11;rgb:0b0b/0e0e/1414\x1b\\')).toBe(true);
    expect(isTerminalProtocolReply('\x1b]10;rgb:ffff/ffff/ffff\x07')).toBe(true);
    expect(isTerminalProtocolReply('\x1b[?997;2n')).toBe(true);
    expect(isTerminalProtocolReply('\x1b[?2031;1$y')).toBe(true);
    expect(isTerminalProtocolReply('\x1b[24;1R')).toBe(true);
    expect(isTerminalProtocolReply('\x1b[?62;22c')).toBe(true);
    expect(isTerminalProtocolReply('\x1bP>|Aiter 0.1.0\x1b\\')).toBe(true);
    expect(isTerminalProtocolReply('\x1b[8;40;120t')).toBe(true);

    expect(isTerminalProtocolReply('hello')).toBe(false);
    expect(isTerminalProtocolReply('\x1b[A')).toBe(false);
    expect(isTerminalProtocolReply('\x1b[15~')).toBe(false);
    expect(isTerminalProtocolReply('\x1b')).toBe(false);
    expect(isTerminalProtocolReply('\x1b[I')).toBe(false);
  });
});

describe('registerTerminalProtocolHandlers', () => {
  it('handles DEC 2031 subscription, DECRQM 2026/2031, DSR ?996n, XTVERSION and OSC 10/11/12', () => {
    const { terminal, dispatchCsi, dispatchOsc } = createFakeTerminal();
    let mode: 'dark' | 'light' = 'dark';
    const replies: string[] = [];
    const onSubChange = vi.fn();

    const controller = registerTerminalProtocolHandlers({
      terminal,
      appVersion: '0.1.0',
      getColors: () => ({
        mode,
        foreground: mode === 'dark' ? '#E6EAF2' : '#111827',
        background: mode === 'dark' ? '#0B0E14' : '#F8FAFC',
        cursor: '#60A5FA',
      }),
      onWriteReply: (reply) => replies.push(reply),
      onColorSchemeModeChange: onSubChange,
    });

    expect(dispatchCsi({ prefix: '?', intermediates: '$', final: 'p' }, [2026])).toBe(true);
    expect(dispatchCsi({ prefix: '?', intermediates: '$', final: 'p' }, [2031])).toBe(true);
    expect(dispatchCsi({ prefix: '?', intermediates: '$', final: 'p' }, [25])).toBe(false);
    expect(dispatchCsi({ prefix: '?', final: 'h' }, [2031])).toBe(true);
    expect(controller.isColorSchemeSubscribed()).toBe(true);
    expect(onSubChange).toHaveBeenLastCalledWith(true);

    expect(dispatchCsi({ prefix: '?', final: 'n' }, [996])).toBe(true);
    expect(dispatchCsi({ prefix: '?', final: 'n' }, [6])).toBe(false);
    expect(dispatchCsi({ prefix: '>', final: 'q' }, [0])).toBe(true);
    expect(dispatchCsi({ prefix: '>', final: 'q' }, [])).toBe(true);
    expect(dispatchOsc(10, '?;?;?')).toBe(true);
    expect(dispatchOsc(11, '#222222')).toBe(false);

    mode = 'light';
    expect(controller.pushColorSchemeIfSubscribed('light')).toBe(true);
    expect(dispatchCsi({ prefix: '?', final: 'l' }, [2031])).toBe(true);
    expect(controller.pushColorSchemeIfSubscribed('dark')).toBe(false);

    expect(replies).toEqual([
      '\x1b[?2026;2$y',
      '\x1b[?2031;2$y',
      '\x1b[?997;1n',
      '\x1bP>|Aiter 0.1.0\x1b\\',
      '\x1bP>|Aiter 0.1.0\x1b\\',
      '\x1b]10;rgb:e6e6/eaea/f2f2\x1b\\',
      '\x1b]11;rgb:0b0b/0e0e/1414\x1b\\',
      '\x1b]12;rgb:6060/a5a5/fafa\x1b\\',
      '\x1b[?997;2n',
    ]);
    controller.dispose();
  });
});
