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
      selectedOptionIds: ['allow'],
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
      paths: [],
      scopeLabel: null,
      worktreeRoot: null,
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
    expect(focusedL2Html).toContain('data-l2="true"');
    expect(focusedL2Html).toContain('glass-surface');
    expect(focusedL2Html).toContain('omni-floating-card');
    expect(focusedL2Html).toContain('role="checkbox"');
    expect(focusedL2Html).not.toContain('type="checkbox"');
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
    expect(choiceHtml).toContain('Live');
    expect(choiceHtml).toContain('flex min-w-0 flex-1 flex-col gap-1');
    expect(choiceHtml).toContain('break-words text-[11.5px]');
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

    useOmniStore.setState({
      pendingDialogues: [
        {
          requestId: 'multi-1',
          paneId: 'pane-2',
          windowLabel: 'main',
          title: 'Select crates',
          body: '',
          kind: 'multi',
          options: [
            { id: 'core', label: 'Core', description: null, destructive: false },
            { id: 'ui', label: 'UI', description: null, destructive: false },
          ],
          defaultOptionId: 'core',
          allowFreeText: true,
          isL2Gate: false,
          timeoutMs: 8_000,
          receivedAtMs: Date.now(),
        },
      ],
    });
    const multiHtml = renderToString(
      <PaneDialogueStrip paneId="pane-2" isFocused={false} knownPaneIds={['pane-1', 'pane-2']} />,
    );
    expect(multiHtml).toContain('Select crates');
    expect(multiHtml).toContain('aria-pressed="true"');
    expect(multiHtml).toContain('aria-pressed="false"');
    expect(multiHtml).toContain('text-status-deleted');
    expect(multiHtml).toContain('(1)');

    useOmniStore.getState().setPaneStep('pane-2', { current: 2, total: 4, label: 'Verify' });
    expect(useOmniStore.getState().paneSteps['pane-2']).toEqual({
      current: 2,
      total: 4,
      label: 'Verify',
    });
    useOmniStore.getState().clearPaneStep('pane-2');
    expect(useOmniStore.getState().paneSteps['pane-2']).toBeUndefined();
  });

  it('renders GlassReviewBar when a pending review matches or falls back', () => {
    expect(renderToString(<GlassReviewBar activeRelPath="src/App.tsx" />)).toBe('');

    useOmniStore.setState({
      pendingReviews: [
        {
          requestId: 'rev-42',
          windowLabel: 'main',
          path: 'src/App.tsx',
          paths: ['src/App.tsx', 'src/features/peek/lspClient.ts'],
          scopeLabel: 'worktree:feat/omni',
          worktreeRoot: '/repo/.aiter-worktrees/feat-omni',
          baseRef: 'main',
          summary: 'Check state transitions',
          diffMode: true,
          timeoutMs: 90_000,
          receivedAtMs: Date.now(),
        },
        {
          requestId: 'rev-43',
          windowLabel: 'main',
          path: 'src/Other.tsx',
          paths: [],
          scopeLabel: null,
          worktreeRoot: null,
          baseRef: 'main',
          summary: 'Queued item',
          diffMode: true,
          timeoutMs: 90_000,
          receivedAtMs: Date.now(),
        },
      ],
    });

    const reviewHtml = renderToString(<GlassReviewBar activeRelPath="src/App.tsx" />);
    expect(reviewHtml).toContain('data-omni-review="rev-42"');
    expect(reviewHtml).toContain('glass-surface');
    expect(reviewHtml).toContain('omni-floating-card');
    expect(reviewHtml).toContain('skin-btn-danger');
    expect(reviewHtml).toContain('+1');
    expect(reviewHtml).toContain('Check state transitions');
    expect(reviewHtml).toContain('data-review-file="src/features/peek/lspClient.ts"');
    expect(reviewHtml).toContain('worktree:feat/omni');
    expect(reviewHtml).toContain('2 个文件');
    expect(reviewHtml).not.toContain('bg-elevated');
  });

  it('clears pane role, step, and targeted dialogues via clearPaneState and resetOmniUi', () => {
    useOmniStore.setState({
      paneRoles: { 'pane-1': 'lead', 'pane-2': 'worker' },
      paneSteps: {
        'pane-1': { current: 1, total: 2, label: 'Init' },
        'pane-2': { current: 2, total: 2, label: 'Run' },
      },
      pendingDialogues: [
        {
          requestId: 'd-1',
          paneId: 'pane-1',
          windowLabel: 'main',
          title: 'P1',
          body: '',
          kind: 'confirm',
          options: [],
          defaultOptionId: null,
          allowFreeText: false,
          isL2Gate: false,
          timeoutMs: 60_000,
          receivedAtMs: Date.now(),
        },
        {
          requestId: 'd-2',
          paneId: 'pane-2',
          windowLabel: 'main',
          title: 'P2',
          body: '',
          kind: 'confirm',
          options: [],
          defaultOptionId: null,
          allowFreeText: false,
          isL2Gate: false,
          timeoutMs: 60_000,
          receivedAtMs: Date.now(),
        },
      ],
    });

    useOmniStore.getState().clearPaneState('pane-2');
    const afterPane = useOmniStore.getState();
    expect(afterPane.paneRoles).toEqual({ 'pane-1': 'lead' });
    expect(afterPane.paneSteps['pane-2']).toBeUndefined();
    expect(afterPane.pendingDialogues.map((d) => d.requestId)).toEqual(['d-1']);

    useOmniStore.getState().resetOmniUi();
    expect(useOmniStore.getState().pendingDialogues).toEqual([]);
    expect(useOmniStore.getState().paneRoles).toEqual({});
  });
});
