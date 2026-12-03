import { useEffect, useState } from 'react';

export function useCountdownSeconds(
  receivedAtMs: number,
  timeoutMs: number,
  onExpire: () => void,
): number {
  const [remainingSec, setRemainingSec] = useState(() =>
    Math.max(0, Math.ceil((receivedAtMs + timeoutMs - Date.now()) / 1000)),
  );

  useEffect(() => {
    const compute = () => Math.max(0, Math.ceil((receivedAtMs + timeoutMs - Date.now()) / 1000));
    const initial = compute();
    setRemainingSec(initial);
    if (initial <= 0) {
      onExpire();
      return undefined;
    }
    const timer = setInterval(() => {
      const next = compute();
      setRemainingSec(next);
      if (next <= 0) {
        clearInterval(timer);
        onExpire();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [receivedAtMs, timeoutMs, onExpire]);

  return remainingSec;
}

export function countdownToneClass(remainingSec: number): string {
  if (remainingSec <= 10) {
    return 'border-status-deleted/40 bg-status-deleted/10 text-status-deleted';
  }
  if (remainingSec <= 30) {
    return 'border-status-modified/40 bg-status-modified/10 text-status-modified';
  }
  return 'border-subtle/70 bg-surface/65 text-muted';
}
