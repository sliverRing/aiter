import type { FitAddon } from '@xterm/addon-fit';
import type { Terminal } from '@xterm/xterm';
import { afterEach, expect, test, vi } from 'vitest';

import { createResizeSettleController } from './xtermResizeSettle';

afterEach(() => vi.unstubAllGlobals());

function setup() {
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), {
      devicePixelRatio: 1,
      matchMedia: () => new EventTarget(),
    }),
  );
  vi.stubGlobal('document', { fonts: new EventTarget(), body: { dataset: {} } });
  const host = { clientWidth: 800, clientHeight: 480 };
  const term = { cols: 80, rows: 24 };
  const fitAddon = {
    proposeDimensions: () => ({ cols: host.clientWidth / 10, rows: term.rows }),
    fit: () => {
      term.cols = host.clientWidth / 10;
    },
  };
  const sent: number[][] = [];
  const failures: unknown[] = [];
  const replies: { resolve: () => void; reject: (error: Error) => void }[] = [];
  const controller = createResizeSettleController({
    host: host as HTMLElement,
    term: term as Terminal,
    fitAddon: fitAddon as FitAddon,
    onCommitPtySize: (...size) => {
      sent.push(size);
      return new Promise<void>((resolve, reject) => replies.push({ resolve, reject }));
    },
    onResizeError: (error: unknown) => failures.push(error),
  });
  controller.recordSpawnSize(80, 24, 800, 480);
  const fitWidth = (width: number) => {
    host.clientWidth = width;
    controller.flushNow();
  };
  return { controller, fitWidth, term, sent, replies, failures };
}

test('fits locally while a native resize is busy and sends only the final geometry', async () => {
  const { controller, fitWidth, term, sent, replies } = setup();
  fitWidth(900);
  fitWidth(1000);
  fitWidth(1100);
  expect(term.cols).toBe(110);
  expect(sent).toEqual([[90, 24, 900, 480]]);
  replies[0]?.resolve();
  await Promise.resolve();
  expect(sent).toEqual([
    [90, 24, 900, 480],
    [110, 24, 1100, 480],
  ]);
  replies[1]?.resolve();
  await Promise.resolve();
  fitWidth(1100);
  expect(sent).toHaveLength(2);
  controller.dispose();
});

test('a failed resize cannot discard newer geometry, and a final failure is bounded and visible', async () => {
  const { controller, fitWidth, sent, replies, failures } = setup();
  const error = new Error('resize failed');
  fitWidth(900);
  fitWidth(800);
  replies[0]?.reject(error);
  await Promise.resolve();
  expect(sent[1]).toEqual([80, 24, 800, 480]);
  replies[1]?.reject(error);
  await Promise.resolve();
  expect(sent[2]).toEqual(sent[1]);
  replies[2]?.reject(error);
  await Promise.resolve();
  expect(failures).toEqual([error]);
  expect(sent).toHaveLength(3);
  fitWidth(800);
  expect(sent).toHaveLength(4);
  controller.dispose();
});

test('reconnect and disposal discard stale queued sizes and failures', async () => {
  const { controller, fitWidth, sent, replies, failures } = setup();
  fitWidth(900);
  fitWidth(1000);
  controller.recordSpawnSize(100, 24, 1000, 480);
  fitWidth(1100);
  replies[0]?.reject(new Error('previous session'));
  await Promise.resolve();
  fitWidth(1200);
  controller.dispose();
  replies[1]?.reject(new Error('disposed'));
  await Promise.resolve();
  expect(sent).toEqual([
    [90, 24, 900, 480],
    [110, 24, 1100, 480],
  ]);
  expect(failures).toEqual([]);
});
