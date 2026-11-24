import { useEffect, useRef, useState } from 'react';

export type PresencePhase = 'entering' | 'entered' | 'exiting';

export interface PresenceSnapshot {
  mounted: boolean;
  phase: PresencePhase;
}

export interface PresenceControllerOptions {
  exitMs: number;
  reducedMotion: boolean;
  onChange: (snapshot: PresenceSnapshot) => void;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
  requestFrameFn?: (cb: () => void) => number;
  cancelFrameFn?: (id: number) => void;
}

export function resolvePresenceSnapshot(
  visible: boolean,
  internal: PresenceSnapshot,
): PresenceSnapshot {
  if (visible) {
    return {
      mounted: true,
      phase: internal.phase === 'entered' ? 'entered' : 'entering',
    };
  }
  return internal;
}

export function createPresenceController(options: PresenceControllerOptions) {
  const setTimer = options.setTimeoutFn ?? globalThis.setTimeout;
  const clearTimer = options.clearTimeoutFn ?? globalThis.clearTimeout;
  const reqFrame = options.requestFrameFn ?? ((cb) => globalThis.requestAnimationFrame(cb));
  const cancelFrame = options.cancelFrameFn ?? ((id) => globalThis.cancelAnimationFrame(id));

  let exitTimer: ReturnType<typeof setTimeout> | null = null;
  let raf1: number | null = null;
  let raf2: number | null = null;
  let mounted = false;

  const cancelPending = () => {
    if (exitTimer !== null) {
      clearTimer(exitTimer);
      exitTimer = null;
    }
    if (raf1 !== null) {
      cancelFrame(raf1);
      raf1 = null;
    }
    if (raf2 !== null) {
      cancelFrame(raf2);
      raf2 = null;
    }
  };

  return {
    sync(visible: boolean) {
      cancelPending();
      if (visible) {
        mounted = true;
        if (options.reducedMotion) {
          options.onChange({ mounted: true, phase: 'entered' });
          return;
        }
        options.onChange({ mounted: true, phase: 'entering' });
        raf1 = reqFrame(() => {
          raf1 = null;
          raf2 = reqFrame(() => {
            raf2 = null;
            options.onChange({ mounted: true, phase: 'entered' });
          });
        });
        return;
      }

      if (!mounted) {
        options.onChange({ mounted: false, phase: 'exiting' });
        return;
      }
      if (options.reducedMotion || options.exitMs <= 0) {
        mounted = false;
        options.onChange({ mounted: false, phase: 'exiting' });
        return;
      }
      options.onChange({ mounted: true, phase: 'exiting' });
      exitTimer = setTimer(() => {
        exitTimer = null;
        mounted = false;
        options.onChange({ mounted: false, phase: 'exiting' });
      }, options.exitMs);
    },
    dispose() {
      cancelPending();
    },
  };
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Coordinates mount lifecycle and CSS enter/exit phases so overlays, drawers,
 * and floating panels animate cleanly out before unmounting.
 */
export function usePresence(visible: boolean, exitMs = 160): PresenceSnapshot {
  const [internal, setInternal] = useState<PresenceSnapshot>(() => ({
    mounted: visible,
    phase: visible ? 'entering' : 'exiting',
  }));
  const controllerRef = useRef<ReturnType<typeof createPresenceController> | null>(null);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  useEffect(() => {
    const controller = createPresenceController({
      exitMs,
      reducedMotion: prefersReducedMotion(),
      onChange: setInternal,
    });
    controllerRef.current = controller;
    controller.sync(visibleRef.current);
    return () => {
      controller.dispose();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [exitMs]);

  useEffect(() => {
    controllerRef.current?.sync(visible);
  }, [visible]);

  return resolvePresenceSnapshot(visible, internal);
}
