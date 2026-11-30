import { type IDisposable, Terminal } from '@xterm/xterm';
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
    buffer: { active: { type: 'normal' } },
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
    expect(
      isTerminalProtocolReply(
        '\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\',
      ),
    ).toBe(true);
    expect(isTerminalProtocolReply('\x1b[?3u')).toBe(true);

    expect(isTerminalProtocolReply('hello')).toBe(false);
    expect(isTerminalProtocolReply('\x1b[A')).toBe(false);
    expect(isTerminalProtocolReply('\x1b[15~')).toBe(false);
    expect(isTerminalProtocolReply('\x1b')).toBe(false);
    expect(isTerminalProtocolReply('\x1b[I')).toBe(false);
  });
});

describe('registerTerminalProtocolHandlers', () => {
  it('keeps xterm synchronized across writes and reports the native mode exactly once', async () => {
    const term = new Terminal({ allowProposedApi: true });
    const replies: string[] = [];
    const reply = (data: string) => replies.push(data);
    term.onData(reply);
    const handlers = registerTerminalProtocolHandlers({
      terminal: term,
      appVersion: 'test',
      getColors: () => ({ mode: 'dark', foreground: '', background: '', cursor: '' }),
      onWriteReply: reply,
    });
    const write = (data: string) => new Promise<void>((resolve) => term.write(data, resolve));
    try {
      await write('\x1b[?2026$p\x1b[?202');
      await write('6h\x1b[2J');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(term.modes.synchronizedOutputMode).toBe(true);
      await write('\x1b[?2026$pNEW\x1b[?2026l\x1b[?2026$p');
      expect(term.modes.synchronizedOutputMode).toBe(false);
      expect(replies).toEqual(['\x1b[?2026;2$y', '\x1b[?2026;1$y', '\x1b[?2026;2$y']);
    } finally {
      handlers.dispose();
      term.dispose();
    }
  });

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

    expect(dispatchCsi({ prefix: '?', intermediates: '$', final: 'p' }, [2026])).toBe(false);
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

  it('handles OSC 7501 capability queries and shields CSI 3 J scrollback clear on normal buffer', () => {
    const { terminal, dispatchCsi, dispatchOsc } = createFakeTerminal();
    let allowClear = false;
    const replies: string[] = [];

    const controller = registerTerminalProtocolHandlers({
      terminal,
      appVersion: '0.1.0',
      getColors: () => ({
        mode: 'dark',
        foreground: '#E6EAF2',
        background: '#0B0E14',
      }),
      onWriteReply: (reply) => replies.push(reply),
      allowScrollbackClear: () => allowClear,
    });

    expect(dispatchOsc(7501, '?')).toBe(true);
    expect(dispatchOsc(7501, 'state=working')).toBe(false);
    expect(replies).toEqual([
      '\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\',
    ]);

    expect(dispatchCsi({ final: 'J' }, [2])).toBe(false);
    expect(dispatchCsi({ final: 'J' }, [3])).toBe(true);

    allowClear = true;
    expect(dispatchCsi({ final: 'J' }, [3])).toBe(false);
    controller.dispose();
  });

  it('maintains separate normal/alternate Kitty keyboard stacks and answers CSI ? u', () => {
    const { terminal, dispatchCsi } = createFakeTerminal();
    const replies: string[] = [];

    const controller = registerTerminalProtocolHandlers({
      terminal,
      appVersion: '0.1.0',
      getColors: () => ({
        mode: 'dark',
        foreground: '#E6EAF2',
        background: '#0B0E14',
      }),
      onWriteReply: (reply) => replies.push(reply),
    });

    expect(controller.getKittyKeyboardFlags()).toBe(0);
    expect(dispatchCsi({ prefix: '>', final: 'u' }, [1])).toBe(true);
    expect(controller.getKittyKeyboardFlags()).toBe(1);
    expect(dispatchCsi({ prefix: '=', final: 'u' }, [8, 2])).toBe(true);
    expect(controller.getKittyKeyboardFlags()).toBe(9);
    expect(dispatchCsi({ prefix: '?', final: 'u' }, [])).toBe(true);

    // Switch to alternate screen; stack must start clean at 0
    (terminal.buffer.active as { type: string }).type = 'alternate';
    expect(controller.getKittyKeyboardFlags()).toBe(0);
    expect(dispatchCsi({ prefix: '>', final: 'u' }, [3])).toBe(true);
    expect(controller.getKittyKeyboardFlags()).toBe(3);

    // Pop alt stack & verify normal stack remains 9
    expect(dispatchCsi({ prefix: '<', final: 'u' }, [1])).toBe(true);
    expect(controller.getKittyKeyboardFlags()).toBe(0);
    (terminal.buffer.active as { type: string }).type = 'normal';
    expect(controller.getKittyKeyboardFlags()).toBe(9);
    expect(dispatchCsi({ prefix: '<', final: 'u' }, [1])).toBe(true);
    expect(controller.getKittyKeyboardFlags()).toBe(0);

    expect(replies).toEqual(['\x1b[?9u']);
    controller.dispose();
  });

  it('answers OSC 4 palette queries, modifyOtherKeys, and clears alt input stacks on 1049l / DECSTR', () => {
    const { terminal, dispatchCsi, dispatchOsc } = createFakeTerminal();
    const replies: string[] = [];

    const controller = registerTerminalProtocolHandlers({
      terminal,
      appVersion: '0.1.0',
      getColors: () => ({
        mode: 'dark',
        foreground: '#E6ECF5',
        background: '#0B0E14',
      }),
      getAnsiColor: (idx) => (idx === 1 ? '#F07178' : idx === 4 ? '#7AA2F7' : null),
      onWriteReply: (reply) => replies.push(reply),
    });

    expect(dispatchOsc(4, '1;?;4;?')).toBe(true);
    expect(isTerminalProtocolReply(replies[0] ?? '')).toBe(true);

    (terminal.buffer.active as { type: string }).type = 'alternate';
    expect(dispatchCsi({ prefix: '>', final: 'u' }, [5])).toBe(true);
    expect(dispatchCsi({ prefix: '>', final: 'm' }, [4, 2])).toBe(true);
    expect(controller.getKittyKeyboardFlags()).toBe(5);
    expect(controller.getModifyOtherKeysLevel()).toBe(2);
    expect(dispatchCsi({ prefix: '?', final: 'm' }, [4])).toBe(true);

    // Leaving alternate screen must clear alt-screen input state while letting xterm handle 1049l
    expect(dispatchCsi({ prefix: '?', final: 'l' }, [1049])).toBe(false);
    expect(controller.getKittyKeyboardFlags()).toBe(0);
    expect(controller.getModifyOtherKeysLevel()).toBe(0);

    // DECSTR soft reset clears normal input state too
    (terminal.buffer.active as { type: string }).type = 'normal';
    expect(dispatchCsi({ prefix: '>', final: 'u' }, [1])).toBe(true);
    expect(dispatchCsi({ intermediates: '!', final: 'p' }, [])).toBe(false);
    expect(controller.getKittyKeyboardFlags()).toBe(0);

    expect(replies).toEqual([
      '\x1b]4;1;rgb:f0f0/7171/7878\x1b\\',
      '\x1b]4;4;rgb:7a7a/a2a2/f7f7\x1b\\',
      '\x1b[>4;2m',
    ]);
    controller.dispose();
  });
});
