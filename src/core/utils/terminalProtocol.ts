import type { IDisposable, Terminal } from '@xterm/xterm';

import {
  type OscDynamicColorCode,
  formatOsc4ColorReplies,
  formatOscColorReplies,
  formatXtgettcapReplies,
} from './oscColor';

export type DecrpmState = 0 | 1 | 2 | 3 | 4;

export interface TerminalProtocolThemeColors {
  mode: 'dark' | 'light';
  foreground: string;
  background: string;
  cursor?: string | undefined;
}

export const OSC_7501_CAPABILITY_REPLY =
  '\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\';

export interface TerminalProtocolOptions {
  terminal: Terminal;
  appVersion: string;
  getColors: () => TerminalProtocolThemeColors;
  getAnsiColor?: ((index: number) => string | null) | undefined;
  onWriteReply: (reply: string) => void;
  onColorSchemeModeChange?: ((enabled: boolean) => void) | undefined;
  allowScrollbackClear?: (() => boolean) | undefined;
}

export interface TerminalProtocolController extends IDisposable {
  isColorSchemeSubscribed: () => boolean;
  pushColorSchemeIfSubscribed: (mode: 'dark' | 'light') => boolean;
  getKittyKeyboardFlags: () => number;
  getModifyOtherKeysLevel: () => number;
}

export function formatColorSchemeReport(mode: 'dark' | 'light'): string {
  return `\x1b[?997;${mode === 'dark' ? 1 : 2}n`;
}

export function formatDecrpmReply(mode: number, state: DecrpmState): string {
  return `\x1b[?${mode};${state}$y`;
}

export function formatXtVersionReply(appVersion: string): string {
  const version = appVersion.trim() || '0.0.1';
  return `\x1bP>|Aiter ${version}\x1b\\`;
}

/**
 * Distinguishes automated VT query responses emitted by xterm.js / protocol
 * handlers from human keystrokes so background queries never unlock scroll-lock
 * or mutate user input timestamps.
 */
export function isTerminalProtocolReply(data: string): boolean {
  if (!data.startsWith('\x1b')) return false;
  const body = data.slice(1);
  if (body.startsWith(']')) {
    const oscBody = body.endsWith('\x07')
      ? body.slice(1, -1)
      : body.endsWith('\x1b\\')
        ? body.slice(1, -2)
        : null;
    return (
      oscBody !== null &&
      (/^(?:10|11|12);rgb:[0-9a-f]+\/[0-9a-f]+\/[0-9a-f]+$/i.test(oscBody) ||
        /^4;\d+;rgb:[0-9a-f]+\/[0-9a-f]+\/[0-9a-f]+$/i.test(oscBody) ||
        /^7501;\?:/.test(oscBody))
    );
  }
  if (body.startsWith('P')) {
    return body.endsWith('\x1b\\') && /^P(?:>\||[01]\+r)/.test(body);
  }
  if (!body.startsWith('[')) return false;
  const csi = body.slice(1);
  return (
    /^\??\d+(?:;\d+)*n$/.test(csi) ||
    /^\?\d+(?:;\d+)*\$y$/.test(csi) ||
    /^\?\d+u$/.test(csi) ||
    /^>4;\d+m$/.test(csi) ||
    /^\??\d+;\d+R$/.test(csi) ||
    /^[?>=][\d;]*c$/.test(csi) ||
    /^[12468](?:;\d+)*t$/.test(csi)
  );
}

/**
 * Registers DEC Mode 2026, DEC Mode 2031, DECRQM (?2026$p / ?2031$p), XTVERSION,
 * XTGETTCAP, OSC 4/10/11/12, OSC 7501, modifyOtherKeys, and Kitty keyboard stacks.
 */
export function registerTerminalProtocolHandlers({
  terminal,
  appVersion,
  getColors,
  getAnsiColor,
  onWriteReply,
  onColorSchemeModeChange,
  allowScrollbackClear,
}: TerminalProtocolOptions): TerminalProtocolController {
  let syncUpdateEnabled = false;
  let colorSchemeEnabled = false;
  const normalKittyStack: number[] = [];
  const altKittyStack: number[] = [];
  let normalModifyOtherKeys = 0;
  let altModifyOtherKeys = 0;
  const isAltScreen = (): boolean => terminal.buffer?.active?.type === 'alternate';
  const getActiveKittyStack = (): number[] => (isAltScreen() ? altKittyStack : normalKittyStack);
  const getKittyKeyboardFlags = (): number => {
    const stack = getActiveKittyStack();
    return stack[stack.length - 1] ?? 0;
  };
  const getModifyOtherKeysLevel = (): number =>
    isAltScreen() ? altModifyOtherKeys : normalModifyOtherKeys;
  const resetInputModes = () => {
    normalKittyStack.length = 0;
    altKittyStack.length = 0;
    normalModifyOtherKeys = 0;
    altModifyOtherKeys = 0;
  };
  const disposables: IDisposable[] = [];
  const csiInt = (raw: number | number[] | undefined, fallback = 0): number =>
    typeof raw === 'number' ? raw : Array.isArray(raw) ? (raw[0] ?? fallback) : fallback;

  disposables.push(
    terminal.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => {
      if (params.length !== 1) return false;
      if (params[0] === 2026) {
        syncUpdateEnabled = true;
        return true;
      }
      if (params[0] === 2031) {
        colorSchemeEnabled = true;
        onColorSchemeModeChange?.(true);
        return true;
      }
      return false;
    }),
  );

  disposables.push(
    terminal.parser.registerCsiHandler({ prefix: '?', final: 'l' }, (params) => {
      if (params.includes(1049) || params.includes(1047) || params.includes(47)) {
        altKittyStack.length = 0;
        altModifyOtherKeys = 0;
      }
      if (params.length !== 1) return false;
      if (params[0] === 2026) {
        syncUpdateEnabled = false;
        return true;
      }
      if (params[0] === 2031) {
        colorSchemeEnabled = false;
        onColorSchemeModeChange?.(false);
        return true;
      }
      return false;
    }),
  );

  disposables.push(
    terminal.parser.registerCsiHandler({ intermediates: '!', final: 'p' }, () => {
      resetInputModes();
      return false;
    }),
  );

  const parserExt = terminal.parser as unknown as {
    registerEscHandler?: (
      id: { intermediates?: string; final: string },
      cb: () => boolean,
    ) => IDisposable;
    registerDcsHandler?: (
      id: { prefix?: string; intermediates?: string; final: string },
      cb: (data: string, params: number[]) => boolean,
    ) => IDisposable;
  };
  if (typeof parserExt.registerEscHandler === 'function') {
    disposables.push(
      parserExt.registerEscHandler({ final: 'c' }, () => {
        resetInputModes();
        return false;
      }),
    );
  }
  if (typeof parserExt.registerDcsHandler === 'function') {
    disposables.push(
      parserExt.registerDcsHandler({ intermediates: '+', final: 'q' }, (data) => {
        const replies = formatXtgettcapReplies(data);
        if (replies.length === 0) return false;
        for (const reply of replies) {
          onWriteReply(reply);
        }
        return true;
      }),
    );
  }

  disposables.push(
    terminal.parser.registerCsiHandler(
      { prefix: '?', intermediates: '$', final: 'p' },
      (params) => {
        if (params.length !== 1) return false;
        if (params[0] === 2026) {
          onWriteReply(formatDecrpmReply(2026, syncUpdateEnabled ? 1 : 2));
          return true;
        }
        if (params[0] === 2031) {
          onWriteReply(formatDecrpmReply(2031, colorSchemeEnabled ? 1 : 2));
          return true;
        }
        return false;
      },
    ),
  );

  disposables.push(
    terminal.parser.registerCsiHandler({ prefix: '?', final: 'n' }, (params) => {
      if (params.length === 1 && params[0] === 996) {
        onWriteReply(formatColorSchemeReport(getColors().mode));
        return true;
      }
      return false;
    }),
  );

  disposables.push(
    terminal.parser.registerCsiHandler({ prefix: '>', final: 'q' }, (params) => {
      if (params.length === 0 || (params.length === 1 && params[0] === 0)) {
        onWriteReply(formatXtVersionReply(appVersion));
        return true;
      }
      return false;
    }),
  );

  disposables.push(
    terminal.parser.registerOscHandler(7501, (data) => {
      if (data.trim() === '?') {
        onWriteReply(OSC_7501_CAPABILITY_REPLY);
        return true;
      }
      return false;
    }),
  );

  disposables.push(
    terminal.parser.registerCsiHandler({ final: 'J' }, (params) => {
      if (!params.includes(3)) return false;
      if (terminal.buffer?.active?.type !== 'normal') return false;
      if (allowScrollbackClear?.()) return false;
      // Swallow CSI 3 J scrollback wipe on normal screen unless explicitly enabled.
      return true;
    }),
  );

  if (getAnsiColor) {
    disposables.push(
      terminal.parser.registerOscHandler(4, (data) => {
        const replies = formatOsc4ColorReplies(data, getAnsiColor);
        if (replies.length === 0) return false;
        for (const reply of replies) {
          onWriteReply(reply);
        }
        return true;
      }),
    );
  }

  const oscCodes: readonly OscDynamicColorCode[] = [10, 11, 12];
  for (const code of oscCodes) {
    disposables.push(
      terminal.parser.registerOscHandler(code, (data) => {
        const replies = formatOscColorReplies(code, data, getColors());
        if (replies.length === 0) return false;
        for (const reply of replies) {
          onWriteReply(reply);
        }
        return true;
      }),
    );
  }

  disposables.push(
    terminal.parser.registerCsiHandler({ prefix: '>', final: 'm' }, (params) => {
      if (csiInt(params[0], -1) !== 4) return false;
      const level = Math.max(0, Math.min(2, csiInt(params[1], 0)));
      if (isAltScreen()) altModifyOtherKeys = level;
      else normalModifyOtherKeys = level;
      return true;
    }),
  );

  disposables.push(
    terminal.parser.registerCsiHandler({ prefix: '?', final: 'm' }, (params) => {
      if (params.length !== 1 || params[0] !== 4) return false;
      onWriteReply(`\x1b[>4;${getModifyOtherKeysLevel()}m`);
      return true;
    }),
  );

  disposables.push(
    terminal.parser.registerCsiHandler({ prefix: '>', final: 'u' }, (params) => {
      const flags = csiInt(params[0], 0);
      const stack = getActiveKittyStack();
      stack.push(flags);
      if (stack.length > 16) stack.shift();
      return true;
    }),
  );

  disposables.push(
    terminal.parser.registerCsiHandler({ prefix: '<', final: 'u' }, (params) => {
      const count = Math.max(1, csiInt(params[0], 1));
      const stack = getActiveKittyStack();
      for (let i = 0; i < count; i += 1) {
        stack.pop();
      }
      return true;
    }),
  );

  disposables.push(
    terminal.parser.registerCsiHandler({ prefix: '=', final: 'u' }, (params) => {
      const flags = csiInt(params[0], 0);
      const mode = csiInt(params[1], 1);
      const stack = getActiveKittyStack();
      const cur = stack[stack.length - 1] ?? 0;
      let next = cur;
      if (mode === 1) next = flags;
      else if (mode === 2) next = cur | flags;
      else if (mode === 3) next = cur & ~flags;
      if (stack.length === 0) stack.push(next);
      else stack[stack.length - 1] = next;
      return true;
    }),
  );

  disposables.push(
    terminal.parser.registerCsiHandler({ prefix: '?', final: 'u' }, () => {
      onWriteReply(`\x1b[?${getKittyKeyboardFlags()}u`);
      return true;
    }),
  );

  return {
    isColorSchemeSubscribed: () => colorSchemeEnabled,
    pushColorSchemeIfSubscribed: (mode) => {
      if (!colorSchemeEnabled) return false;
      onWriteReply(formatColorSchemeReport(mode));
      return true;
    },
    getKittyKeyboardFlags,
    getModifyOtherKeysLevel,
    dispose: () => {
      for (const disp of disposables) {
        disp.dispose();
      }
    },
  };
}
