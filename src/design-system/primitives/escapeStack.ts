export type EscapeLayerKind = 'modal' | 'popover' | 'capture';

interface EscapeLayerEntry {
  id: string;
  kind: EscapeLayerKind;
  onEscape: () => void;
}

const escapeStack: EscapeLayerEntry[] = [];
let listenerAttached = false;

function handleEscapeKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  const top = escapeStack[escapeStack.length - 1];
  if (!top) return;

  if (
    top.kind === 'modal' &&
    typeof document !== 'undefined' &&
    document.querySelector('.cm-tooltip-autocomplete')
  ) {
    return;
  }

  event.preventDefault();
  event.stopImmediatePropagation();
  top.onEscape();
}

function syncEscapeListener(): void {
  if (typeof window === 'undefined') return;
  if (escapeStack.length > 0 && !listenerAttached) {
    window.addEventListener('keydown', handleEscapeKeyDown, true);
    listenerAttached = true;
  } else if (escapeStack.length === 0 && listenerAttached) {
    window.removeEventListener('keydown', handleEscapeKeyDown, true);
    listenerAttached = false;
  }
}

export function pushEscapeLayer(
  id: string,
  onEscape: () => void,
  kind: EscapeLayerKind = 'popover',
): () => void {
  const existingIdx = escapeStack.findIndex((item) => item.id === id);
  if (existingIdx >= 0) {
    escapeStack.splice(existingIdx, 1);
  }
  escapeStack.push({ id, kind, onEscape });
  syncEscapeListener();

  return () => {
    const idx = escapeStack.findIndex((item) => item.id === id);
    if (idx >= 0) {
      escapeStack.splice(idx, 1);
    }
    syncEscapeListener();
  };
}

export function hasEscapeLayer(): boolean {
  return escapeStack.length > 0;
}

export function hasOpenModalInStack(): boolean {
  return escapeStack.some((entry) => entry.kind === 'modal');
}

export function resetEscapeStackForTests(): void {
  escapeStack.length = 0;
  syncEscapeListener();
}
