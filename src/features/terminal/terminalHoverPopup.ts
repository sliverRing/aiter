export interface TerminalHoverPopup {
  show(event: MouseEvent, targetLabel: string, hintLabel: string): void;
  hide(): void;
  dispose(): void;
}

export function createTerminalHoverPopup(host: HTMLElement): TerminalHoverPopup {
  if (typeof document === 'undefined') {
    return { show: () => {}, hide: () => {}, dispose: () => {} };
  }

  const el = document.createElement('div');
  el.className = 'xterm-hover skin-xterm-hover hidden';
  const targetEl = document.createElement('div');
  targetEl.className = 'truncate font-mono text-primary';
  const hintEl = document.createElement('div');
  hintEl.className = 'mt-0.5 text-[10px] text-muted';
  el.append(targetEl, hintEl);
  host.appendChild(el);

  return {
    show(event, targetLabel, hintLabel) {
      targetEl.textContent = targetLabel;
      hintEl.textContent = hintLabel;
      el.classList.remove('hidden');

      const hostRect = host.getBoundingClientRect();
      const rawLeft = event.clientX - hostRect.left + 8;
      const rawTop = event.clientY - hostRect.top - 42;
      const maxLeft = Math.max(8, hostRect.width - el.offsetWidth - 8);
      const left = Math.min(Math.max(8, rawLeft), maxLeft);
      const top =
        rawTop >= 8
          ? rawTop
          : Math.min(
              Math.max(8, hostRect.height - el.offsetHeight - 8),
              event.clientY - hostRect.top + 18,
            );
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
    },
    hide() {
      el.classList.add('hidden');
    },
    dispose() {
      el.remove();
    },
  };
}
