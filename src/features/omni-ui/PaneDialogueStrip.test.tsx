// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ipcMocks = vi.hoisted(() => ({
  clipboardDialogueAttachments: vi.fn(),
  pickLocalUploadFiles: vi.fn(),
  omniDialogueReply: vi.fn(() => Promise.resolve()),
  omniReviewReply: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/core/ipc', () => ({
  normalizeIpcError: vi.fn((err: unknown) => ({
    code: 'INTERNAL_ERROR',
    message: String(err),
    params: null,
  })),
  clipboardDialogueAttachments: ipcMocks.clipboardDialogueAttachments,
  pickLocalUploadFiles: ipcMocks.pickLocalUploadFiles,
  omniDialogueReply: ipcMocks.omniDialogueReply,
  omniReviewReply: ipcMocks.omniReviewReply,
}));

import { addDialogueFiles, attachDialogueFiles, routeDialogueDrop } from './dialogueAttachments';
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
      cancelled: false,
      attachments: [],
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

describe('dialogue reply semantics', () => {
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    useOmniStore.getState().resetOmniUi();
  });
  const prompt = {
    requestId: 'ask-1',
    paneId: 'source',
    windowLabel: 'main',
    title: 'Proceed?',
    body: '',
    kind: 'confirm' as const,
    options: [
      { id: 'go', label: 'Proceed', description: null, destructive: false },
      { id: 'stop', label: 'Stop', description: null, destructive: true },
    ],
    defaultOptionId: null,
    allowFreeText: true,
    isL2Gate: false,
    timeoutMs: 60_000,
  };
  const mount = async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const render = (paneId: string) =>
      act(async () =>
        root.render(
          <PaneDialogueStrip
            key={paneId}
            paneId={paneId}
            isFocused
            knownPaneIds={[paneId]}
            getAttachmentRoot={() => '/demo'}
          />,
        ),
      );
    await render('source');
    const press = async (key: string, modifiers: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        key,
        ...modifiers,
      });
      await act(async () => {
        host.querySelector('textarea')?.dispatchEvent(event);
      });
      return event;
    };
    const dispose = async () => {
      await act(async () => root.unmount());
      host.remove();
    };
    return { host, render, press, dispose };
  };
  it.each(['confirm', 'choice', 'multi', 'text_input'] as const)(
    'keeps multiline %s text through remount and submits only an explicit reply',
    async (kind) => {
      const store = useOmniStore.getState();
      store.pushDialogue({ ...prompt, kind });
      const { host, render, press, dispose } = await mount();
      const text = '  先别执行\n  等我检查\n';
      try {
        await act(async () => {
          store.editDialogue(prompt.requestId, { text });
        });
        await render('other');
        expect(host.querySelector('textarea')?.value).toBe(text);
        expect((await press('Enter', { shiftKey: true })).defaultPrevented).toBe(false);
        await press('Enter', { isComposing: true });
        expect(ipcMocks.omniDialogueReply).not.toHaveBeenCalled();
        await press('Enter');
        expect(ipcMocks.omniDialogueReply).toHaveBeenCalledWith(
          expect.objectContaining({
            text,
            approved: kind !== 'confirm',
            cancelled: false,
            selectedOptionId: null,
          }),
        );
      } finally {
        await dispose();
      }
    },
  );
  it('keeps attachments and choices on error, suppresses double sends, and discards on cancel', async () => {
    const store = useOmniStore.getState();
    store.pushDialogue({ ...prompt, kind: 'multi' });
    store.editDialogue(prompt.requestId, { text: 'private', selectedIds: ['stop'] });
    ipcMocks.pickLocalUploadFiles.mockResolvedValueOnce(['/demo/README.md', '/tmp/a.pdf']);
    ipcMocks.clipboardDialogueAttachments.mockResolvedValueOnce([
      { scope: 'temporary', path: '/tmp/clip.png' },
    ]);
    await attachDialogueFiles(prompt.requestId, '/demo', false);
    addDialogueFiles(prompt.requestId, '/demo', ['/demo/README.md']);
    const { host, press, dispose } = await mount();
    try {
      await act(async () => {
        const event = new Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'clipboardData', {
          value: {
            files: [new File(['data'], 'clip.png', { type: 'image/png' })],
            types: ['Files'],
          },
        });
        host.querySelector('textarea')?.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
      });
      expect(host.textContent).toContain('clip.png');
      ipcMocks.omniDialogueReply.mockRejectedValueOnce(new Error('transport'));
      await act(async () => {
        const field = host.querySelector('textarea');
        for (const key of ['Enter', 'Enter'])
          field?.dispatchEvent(
            new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
          );
      });
      expect(ipcMocks.omniDialogueReply).toHaveBeenCalledTimes(1);
      expect(ipcMocks.omniDialogueReply).toHaveBeenCalledWith(
        expect.objectContaining({
          text: 'private',
          selectedOptionIds: ['stop'],
          attachments: [
            expect.objectContaining({ scope: 'project', path: 'README.md' }),
            expect.objectContaining({ scope: 'local', path: '/tmp/a.pdf' }),
            expect.objectContaining({ scope: 'temporary', path: '/tmp/clip.png' }),
          ],
        }),
      );
      expect(useOmniStore.getState().pendingDialogues[0]?.draft?.attachments).toHaveLength(3);
      await press('Escape');
      expect(ipcMocks.omniDialogueReply).toHaveBeenLastCalledWith(
        expect.objectContaining({
          text: null,
          approved: false,
          cancelled: true,
          selectedOptionId: null,
          selectedOptionIds: [],
          attachments: [],
        }),
      );
      expect(useOmniStore.getState().pendingDialogues).toHaveLength(0);
    } finally {
      await dispose();
    }
  });
  it('captures file tree and system drops and preserves custom deny identity', async () => {
    useOmniStore.getState().pushDialogue(prompt);
    const { host, dispose } = await mount();
    const bubble = vi.fn();
    document.addEventListener('drop', bubble);
    const hit = vi
      .spyOn(document, 'elementFromPoint')
      .mockReturnValue(host.querySelector('textarea'));
    try {
      const dataTransfer = new DataTransfer();
      dataTransfer.setData(
        'application/x-aiter-path',
        JSON.stringify({ absPath: '/demo/file.ts', relPath: 'file.ts' }),
      );
      await act(async () => {
        const event = new Event('drop', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
        host.querySelector('textarea')?.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
        expect(routeDialogueDrop(['/tmp/image.png'], { x: 2, y: 3 })).toBe(true);
      });
      expect(bubble).not.toHaveBeenCalled();
      for (const [index, value] of ['12', '24'].entries()) {
        await act(async () => {
          const field = host.querySelectorAll<HTMLInputElement>('input[type=number]').item(index);
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
            field,
            value,
          );
          field.dispatchEvent(new Event('input', { bubbles: true }));
        });
      }
      await act(async () => {
        Array.from(host.querySelectorAll('button'))
          .find((button) => button.textContent === 'Stop')
          ?.click();
      });
      expect(ipcMocks.omniDialogueReply).toHaveBeenCalledWith(
        expect.objectContaining({
          approved: false,
          cancelled: false,
          selectedOptionId: 'stop',
          attachments: [
            expect.objectContaining({
              scope: 'project',
              path: 'file.ts',
              startLine: 12,
              endLine: 24,
            }),
            expect.objectContaining({ scope: 'local', path: '/tmp/image.png' }),
          ],
        }),
      );
    } finally {
      hit.mockRestore();
      document.removeEventListener('drop', bubble);
      await dispose();
    }
  });
});
