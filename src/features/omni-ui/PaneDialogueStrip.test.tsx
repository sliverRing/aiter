// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ipcMocks = vi.hoisted(() => ({
  omniDialogueReply: vi.fn(() => Promise.resolve()),
  omniReviewReply: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/core/ipc', () => ({
  normalizeIpcError: vi.fn((err: unknown) => ({
    code: 'INTERNAL_ERROR',
    message: String(err),
    params: null,
  })),
  omniDialogueReply: ipcMocks.omniDialogueReply,
  omniReviewReply: ipcMocks.omniReviewReply,
}));

import { PaneDialogueStrip } from './PaneDialogueStrip';
import { useOmniStore } from './store';

describe('PaneDialogueStrip Alt+1..4 terminal-focus interception (UX-03)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useOmniStore.getState().resetOmniUi();
  });

  it('intercepts Alt+1 when focus is inside xterm-helper-textarea and blocks bubble to xterm', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    for (const requestId of ['gate-xterm-1', 'gate-xterm-2']) {
      useOmniStore.getState().pushDialogue({
        requestId,
        paneId: 'pane-1',
        windowLabel: 'main',
        title: 'Approve command',
        body: 'Run ls?',
        kind: 'confirm',
        options: [],
        defaultOptionId: 'allow',
        allowFreeText: false,
        isL2Gate: true,
        timeoutMs: 60_000,
      });
    }
    const host = document.createElement('div');
    const xtermTextarea = document.createElement('textarea');
    xtermTextarea.className = 'xterm-helper-textarea';
    host.appendChild(xtermTextarea);
    const bubbleListener = vi.fn();
    xtermTextarea.addEventListener('keydown', bubbleListener);
    document.body.appendChild(host);

    const mountNode = document.createElement('div');
    host.appendChild(mountNode);
    const root = createRoot(mountNode);

    await act(async () => {
      root.render(<PaneDialogueStrip paneId="pane-1" isFocused={true} knownPaneIds={['pane-1']} />);
    });

    xtermTextarea.focus();
    const evt = new KeyboardEvent('keydown', {
      code: 'Digit1',
      key: '1',
      altKey: true,
      bubbles: true,
      cancelable: true,
    });

    await act(async () => {
      xtermTextarea.dispatchEvent(evt);
    });

    expect(evt.defaultPrevented).toBe(true);
    expect(bubbleListener).not.toHaveBeenCalled();
    expect(ipcMocks.omniDialogueReply).toHaveBeenCalledWith({
      requestId: 'gate-xterm-1',
      approved: true,
      selectedOptionId: 'allow',
      selectedOptionIds: ['allow'],
      text: null,
      grantForSession: false,
      grantScope: null,
    });

    const repeat = new KeyboardEvent('keydown', {
      code: 'Digit1',
      altKey: true,
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      xtermTextarea.dispatchEvent(repeat);
    });
    expect(repeat.defaultPrevented).toBe(true);
    expect(ipcMocks.omniDialogueReply).toHaveBeenCalledTimes(1);
    expect(useOmniStore.getState().pendingDialogues[0]?.requestId).toBe('gate-xterm-2');
    await act(async () => {
      xtermTextarea.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: 'Digit1',
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(ipcMocks.omniDialogueReply).toHaveBeenCalledTimes(2);
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });
});
