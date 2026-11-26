import { useEffect, useRef } from 'react';

export function useResizeDrag() {
  const finishDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => finishDrag.current?.(), []);

  return (
    cursor: 'col-resize' | 'row-resize' | 'nwse-resize' | 'nesw-resize',
    onMove: (event: MouseEvent) => void,
    onEnd?: () => void,
  ) => {
    finishDrag.current?.();
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    const root = document.documentElement;
    root.dataset.cursorLock = cursor;

    const finish = () => {
      listeners.abort();
      delete root.dataset.cursorLock;
      finishDrag.current = null;
      onEnd?.();
    };
    finishDrag.current = finish;
    window.addEventListener('mousemove', onMove, options);
    window.addEventListener('mouseup', finish, options);
    window.addEventListener('blur', finish, options);
  };
}
