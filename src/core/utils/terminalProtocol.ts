import type { IDisposable, Terminal } from '@xterm/xterm';

import { type OscDynamicColorCode, formatOscColorReplies } from './oscColor';

export type DecrpmState = 0 | 1 | 2 | 3 | 4;

export interface TerminalProtocolThemeColors {
  mode: 'dark' | 'light';
  foreground: string;
  background: string;
  cursor?: string | undefined;
}

export interface TerminalProtocolOptions {
  terminal: Terminal;
  appVersion: string;
  getColors: () => TerminalProtocolThemeColors;
  onWriteReply: (reply: string) => void;
  onColorSchemeModeChange?: ((enabled: boolean) => void) | undefined;
}

export interface TerminalProtocolController extends IDisposable {
  isColorSchemeSubscribed: () => boolean;
  pushColorSchemeIfSubscribed: (mode: 'dark' | 'light') => boolean;
}

export function formatColorSchemeReport(mode: 'dark' | 'light'): string {
  return `\x1b[?997;${mode === 'dark' ? 1 : 2}n`;
}

export function formatDecrpmReply(mode: number, state: DecrpmState): string {
  return `\x1b[?${mode};${state}$y`;
}

export function formatXtVersionReply(appVersion: string): string {
  const version = appVersion.trim() || '0.1.0';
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
    return oscBody !== null && /^(?:10|11|12);rgb:[0-9a-f]+\/[0-9a-f]+\/[0-9a-f]+$/i.test(oscBody);
  }
  if (body.startsWith('P')) {
    return body.endsWith('\x1b\\') && /^P(?:>\||[01]\+r)/.test(body);
  }
  if (!body.startsWith('[')) return false;
  const csi = body.slice(1);
  return (
    /^\??\d+(?:;\d+)*n$/.test(csi) ||
    /^\?\d+(?:;\d+)*\$y$/.test(csi) ||
    /^\??\d+;\d+R$/.test(csi) ||
    /^[?>=][\d;]*c$/.test(csi) ||
    /^[12468](?:;\d+)*t$/.test(csi)
  );
}

/**
 * Registers DEC Mode 2026 (Synchronized Output), DEC Mode 2031 (Color Scheme
 * Preferences + DSR ?996n/?997n), DECRQM (?2026$p / ?2031$p), XTVERSION
 * (CSI > 0 q), and live OSC 10/11/12 (single & chained) query handlers.
 */
export function registerTerminalProtocolHandlers({
  terminal,
  appVersion,
  getColors,
  onWriteReply,
  onColorSchemeModeChange,
}: TerminalProtocolOptions): TerminalProtocolController {
  let syncUpdateEnabled = false;
  let colorSchemeEnabled = false;
  const disposables: IDisposable[] = [];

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

  return {
    isColorSchemeSubscribed: () => colorSchemeEnabled,
    pushColorSchemeIfSubscribed: (mode) => {
      if (!colorSchemeEnabled) return false;
      onWriteReply(formatColorSchemeReport(mode));
      return true;
    },
    dispose: () => {
      for (const disp of disposables) {
        disp.dispose();
      }
    },
  };
}
