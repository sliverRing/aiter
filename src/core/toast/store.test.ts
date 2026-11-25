import { describe, expect, it } from 'vitest';

import { clearToast, showToast, useToastStore } from './store';

describe('useToastStore', () => {
  it('assigns monotonic IDs, preserves tones, and clears active toast', () => {
    clearToast();
    expect(useToastStore.getState().toast).toBeNull();

    showToast('first');
    const first = useToastStore.getState().toast;
    expect(first?.text).toBe('first');
    expect(first?.tone).toBe('info');

    showToast('second', 'error');
    const second = useToastStore.getState().toast;
    expect(second?.text).toBe('second');
    expect(second?.tone).toBe('error');
    expect((second?.id ?? 0) > (first?.id ?? 0)).toBe(true);

    useToastStore.getState().clearToast();
    expect(useToastStore.getState().toast).toBeNull();
  });
});
