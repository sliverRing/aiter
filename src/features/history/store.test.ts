import { expect, it, vi } from 'vitest';
import { useHistoryStore } from './store';

const scan = vi.hoisted(() => vi.fn());
vi.mock('@/core/ipc', () => ({
  historyAiSessionsScan: scan,
  historyAiSessionsActive: async () => [],
  historyAiSessionDelete: async (id: string) => ({ id, outcome: 'trashedSource' }),
  historyAiSessionRead: async (id: string) => ({ summary: { id } }),
}));

it('refreshes stale results when a deletion finishes during a search', async () => {
  let finish = () => {};
  scan
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve([{ id: 'old' }]);
        }),
    )
    .mockResolvedValueOnce([{ id: 'kept' }]);
  const state = useHistoryStore.getState;
  const pending = state().loadSessions(null, 'query');
  await state().deleteSession('old');
  finish();
  await pending;
  expect(state().aiSessions.map((s) => s.id)).toEqual(['kept']);
  expect(state().selectedSessionId).toBe('kept');
  expect(state().loading).toBe(false);
});
