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
    document.body.dataset.resizing = 'true';

    const finish = () => {
      listeners.abort();
      delete root.dataset.cursorLock;
      delete document.body.dataset.resizing;
      finishDrag.current = null;
      window.dispatchEvent(new Event('aiter:resize-settled'));
      onEnd?.();
    };
    finishDrag.current = finish;
    window.addEventListener('mousemove', onMove, options);
    window.addEventListener('mouseup', finish, options);
    window.addEventListener('blur', finish, options);
  };
}
