import { renderToString } from 'react-dom/server';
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

vi.mock('zustand', async () => {
  const React = await import('react');
  const actual = await vi.importActual<typeof import('zustand')>('zustand');
  const { createStore } =
    await vi.importActual<typeof import('zustand/vanilla')>('zustand/vanilla');
  const buildStore = <T,>(initializer: import('zustand/vanilla').StateCreator<T>) => {
    const api = createStore<T>(initializer);
    const useBound = <U = T>(selector: (state: T) => U = (s) => s as unknown as U) => {
      const readSnapshot = () => {
        const state = api.getState();
        const first = selector(state);
        const second = selector(state);
        if (!Object.is(first, second)) {
          throw new Error('Unstable Zustand selector returned a new reference on identical state');
        }
        return first;
      };
      return React.useSyncExternalStore(api.subscribe, readSnapshot, readSnapshot);
    };
    return Object.assign(useBound, api);
  };
  return {
    ...actual,
    create: <T,>(initializer?: import('zustand/vanilla').StateCreator<T>) =>
      initializer ? buildStore(initializer) : buildStore,
  };
});

import { GlassReviewBar } from './GlassReviewBar';
import { PaneDialogueStrip } from './PaneDialogueStrip';
import { useOmniStore } from './store';

describe('omni-ui store and components', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useOmniStore.setState({
      pendingDialogues: [],
      pendingReviews: [],
    });
  });

  it('deduplicates and submits pending dialogues and reviews', async () => {
    const store = useOmniStore.getState();
    store.pushDialogue({
      requestId: 'req-1',
      paneId: 'pane-1',
      windowLabel: 'main',
      title: 'Confirm cross-window call',
      body: 'Allow writing to other window?',
      kind: 'confirm',
      options: [],
      defaultOptionId: 'allow',
      allowFreeText: false,
      isL2Gate: true,
      timeoutMs: 60_000,
    });
    store.pushDialogue({
      requestId: 'req-1',
      paneId: 'pane-1',
      windowLabel: 'main',
      title: 'Duplicate',
      body: '',
      kind: 'confirm',
      options: [],
      defaultOptionId: null,
      allowFreeText: false,
      isL2Gate: false,
      timeoutMs: 60_000,
    });
    expect(useOmniStore.getState().pendingDialogues).toHaveLength(1);

    await useOmniStore.getState().submitDialogue({
      requestId: 'req-1',
      approved: true,
      selectedOptionId: 'allow',
      text: null,
      grantForSession: true,
      grantScope: null,
    });
    expect(ipcMocks.omniDialogueReply).toHaveBeenCalledTimes(1);
    expect(useOmniStore.getState().pendingDialogues).toHaveLength(0);

    useOmniStore.getState().pushReview({
      requestId: 'rev-1',
      windowLabel: 'main',
      path: 'src/App.tsx',
      baseRef: 'HEAD',
      summary: 'Review routing change',
      diffMode: true,
      timeoutMs: 120_000,
    });
    expect(useOmniStore.getState().pendingReviews).toHaveLength(1);

    await useOmniStore.getState().submitReview({
      requestId: 'rev-1',
      approved: true,
      summaryComment: 'Looks good',
      lineComments: [],
    });
    expect(ipcMocks.omniReviewReply).toHaveBeenCalledTimes(1);
    expect(useOmniStore.getState().pendingReviews).toHaveLength(0);
  });

  it('renders PaneDialogueStrip for confirm L2, choice, text_input, and window fallback', () => {
    useOmniStore.getState().pushDialogue({
      requestId: 'l2-1',
      paneId: null,
      windowLabel: 'main',
      title: 'Open new window?',
      body: 'Approve new window spawn',
      kind: 'confirm',
      options: [],
      defaultOptionId: 'allow',
      allowFreeText: false,
      isL2Gate: true,
      timeoutMs: 60_000,
    });

    const unfocusedHtml = renderToString(
      <PaneDialogueStrip paneId="pane-1" isFocused={false} knownPaneIds={['pane-1']} />,
    );
    expect(unfocusedHtml).toBe('');

    const focusedL2Html = renderToString(
      <PaneDialogueStrip paneId="pane-1" isFocused knownPaneIds={['pane-1']} />,
    );
    expect(focusedL2Html).toContain('Open new window?');
    expect(focusedL2Html).toContain('data-omni-dialogue="l2-1"');
    expect(focusedL2Html).toContain('glass-surface');
    expect(focusedL2Html).toContain('bottom-3');

    useOmniStore.setState({
      pendingDialogues: [
        {
          requestId: 'choice-1',
          paneId: 'pane-2',
          windowLabel: 'main',
          title: 'Pick deploy target',
          body: '',
          kind: 'choice',
          options: [
            { id: 'staging', label: 'Staging', description: null, destructive: false },
            { id: 'prod', label: 'Production', description: 'Live', destructive: true },
          ],
          defaultOptionId: 'staging',
          allowFreeText: false,
          isL2Gate: false,
          timeoutMs: 60_000,
          receivedAtMs: Date.now(),
        },
      ],
    });
    const choiceHtml = renderToString(
      <PaneDialogueStrip paneId="pane-2" isFocused={false} knownPaneIds={['pane-1', 'pane-2']} />,
    );
    expect(choiceHtml).toContain('Pick deploy target');
    expect(choiceHtml).toContain('Staging');
    expect(choiceHtml).toContain('Production');
    expect(choiceHtml).toContain('<input');

    useOmniStore.setState({
      pendingDialogues: [
        {
          requestId: 'confirm-1',
          paneId: 'pane-2',
          windowLabel: 'main',
          title: 'Run migration?',
          body: '',
          kind: 'confirm',
          options: [],
          defaultOptionId: 'allow',
          allowFreeText: true,
          isL2Gate: false,
          timeoutMs: 60_000,
          receivedAtMs: Date.now(),
        },
      ],
    });
    const confirmHtml = renderToString(
      <PaneDialogueStrip paneId="pane-2" isFocused={false} knownPaneIds={['pane-1', 'pane-2']} />,
    );
    expect(confirmHtml).toContain('Run migration?');
    expect(confirmHtml).toContain('<input');

    useOmniStore.setState({
      pendingDialogues: [
        {
          requestId: 'txt-1',
          paneId: 'pane-2',
          windowLabel: 'main',
          title: 'Enter API token label',
          body: '',
          kind: 'text_input',
          options: [],
          defaultOptionId: null,
          allowFreeText: true,
          isL2Gate: false,
          timeoutMs: 60_000,
          receivedAtMs: Date.now(),
        },
      ],
    });
    const textHtml = renderToString(
      <PaneDialogueStrip paneId="pane-2" isFocused={false} knownPaneIds={['pane-1', 'pane-2']} />,
    );
    expect(textHtml).toContain('Enter API token label');
    expect(textHtml).toContain('<input');
  });

  it('renders GlassReviewBar when a pending review matches or falls back', () => {
    expect(renderToString(<GlassReviewBar activeRelPath="src/App.tsx" />)).toBe('');

    useOmniStore.setState({
      pendingReviews: [
        {
          requestId: 'rev-42',
          windowLabel: 'main',
          path: 'src/App.tsx',
          baseRef: 'main',
          summary: 'Check state transitions',
          diffMode: true,
          timeoutMs: 90_000,
          receivedAtMs: Date.now(),
        },
      ],
    });

    const reviewHtml = renderToString(<GlassReviewBar activeRelPath="src/App.tsx" />);
    expect(reviewHtml).toContain('data-omni-review="rev-42"');
    expect(reviewHtml).toContain('glass-surface');
    expect(reviewHtml).toContain('Check state transitions');
  });
});
