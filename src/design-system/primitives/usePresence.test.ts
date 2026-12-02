import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import {
  createPresenceController,
  type PresenceSnapshot,
  resolvePresenceSnapshot,
  usePresence,
} from './usePresence';

function PresenceProbe({ visible }: { visible: boolean }) {
  const snap = usePresence(visible, 150);
  return createElement('span', {
    'data-mounted': String(snap.mounted),
    'data-phase': snap.phase,
  });
}

describe('usePresence lifecycle', () => {
  it('transitions entering -> entered across frames and delays unmount until exitMs', () => {
    vi.useFakeTimers();
    const snapshots: PresenceSnapshot[] = [];
    const frames = new Map<number, () => void>();
    let nextId = 1;

    const ctrl = createPresenceController({
      exitMs: 160,
      reducedMotion: false,
      onChange: (s) => snapshots.push(s),
      requestFrameFn: (cb) => {
        const id = nextId++;
        frames.set(id, cb);
        return id;
      },
      cancelFrameFn: (id) => {
        frames.delete(id);
      },
    });

    const flushFrame = () => {
      const first = frames.entries().next();
      if (!first.done) {
        const [id, cb] = first.value;
        frames.delete(id);
        cb();
      }
    };

    ctrl.sync(true);
    expect(snapshots.at(-1)).toEqual({ mounted: true, phase: 'entering' });
    flushFrame();
    flushFrame();
    expect(snapshots.at(-1)).toEqual({ mounted: true, phase: 'entered' });

    ctrl.sync(false);
    expect(snapshots.at(-1)).toEqual({ mounted: true, phase: 'exiting' });
    vi.advanceTimersByTime(159);
    expect(snapshots.at(-1)).toEqual({ mounted: true, phase: 'exiting' });
    vi.advanceTimersByTime(1);
    expect(snapshots.at(-1)).toEqual({ mounted: false, phase: 'exiting' });

    ctrl.dispose();
    vi.useRealTimers();
  });

  it('cancels exit timeout when reopened mid-exit and respects reduced motion', () => {
    vi.useFakeTimers();
    let latest: PresenceSnapshot = { mounted: false, phase: 'exiting' };
    const frames: Array<() => void> = [];

    const ctrl = createPresenceController({
      exitMs: 180,
      reducedMotion: false,
      onChange: (s) => {
        latest = s;
      },
      requestFrameFn: (cb) => {
        frames.push(cb);
        return frames.length;
      },
      cancelFrameFn: () => {},
    });

    ctrl.sync(true);
    frames.shift()?.();
    frames.shift()?.();
    expect(latest.phase).toBe('entered');

    ctrl.sync(false);
    vi.advanceTimersByTime(80);
    expect(latest).toEqual({ mounted: true, phase: 'exiting' });

    ctrl.sync(true);
    vi.advanceTimersByTime(200);
    expect(latest.mounted).toBe(true);
    expect(resolvePresenceSnapshot(true, latest).mounted).toBe(true);

    const instant: PresenceSnapshot[] = [];
    const reducedCtrl = createPresenceController({
      exitMs: 180,
      reducedMotion: true,
      onChange: (s) => instant.push(s),
    });
    reducedCtrl.sync(true);
    reducedCtrl.sync(false);
    expect(instant).toEqual([
      { mounted: true, phase: 'entered' },
      { mounted: false, phase: 'exiting' },
    ]);

    ctrl.dispose();
    reducedCtrl.dispose();
    vi.useRealTimers();
  });

  it('renders entering snapshot when visible and unmounted exiting snapshot when hidden', () => {
    const shown = renderToString(createElement(PresenceProbe, { visible: true }));
    expect(shown).toContain('data-mounted="true"');
    expect(shown).toContain('data-phase="entering"');

    const hidden = renderToString(createElement(PresenceProbe, { visible: false }));
    expect(hidden).toContain('data-mounted="false"');
    expect(hidden).toContain('data-phase="exiting"');
  });
});
