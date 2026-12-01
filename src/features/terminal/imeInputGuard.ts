export const IME_FALLBACK_DELAY_MS = 16;

const BEFORE_INPUT_PAIR_WINDOW_MS = 32;
const COMPOSITION_INPUT_WINDOW_MS = 50;

export interface GuardInputEventLike {
  inputType?: string | null;
  data?: string | null;
  isComposing?: boolean;
}

export interface GuardCompositionEventLike {
  data?: string | null;
}

export interface GuardedTerminalLike {
  textarea?:
    | {
        value: string;
        addEventListener: (
          type: string,
          listener: EventListenerOrEventListenerObject,
          options?: boolean | AddEventListenerOptions,
        ) => void;
        removeEventListener: (
          type: string,
          listener: EventListenerOrEventListenerObject,
          options?: boolean | EventListenerOptions,
        ) => void;
      }
    | null
    | undefined;
}

/**
 * Guards against dropped punctuation/IME commits in macOS WKWebView + xterm.js
 * by tracking committed input events and reconciling them 1-to-1 against
 * xterm's `onData` emissions before falling back to direct commit.
 */
export class ImeInputGuard {
  private pendingText = '';
  private composing = false;
  private disposed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastBeforeInput: { data: string; time: number } | null = null;
  private lastCompositionEnd: { data: string; time: number } | null = null;

  constructor(
    private readonly onFallbackCommit: (data: string) => void,
    private readonly onDispose?: () => void,
  ) {}

  get isComposing(): boolean {
    return this.composing;
  }

  get hasPending(): boolean {
    return this.pendingText.length > 0;
  }

  onCompositionStart(): void {
    if (this.disposed) return;
    this.composing = true;
    this.lastBeforeInput = null;
    this.lastCompositionEnd = null;
  }

  onCompositionEnd(event?: GuardCompositionEventLike): void {
    if (this.disposed) return;
    this.composing = false;
    this.lastBeforeInput = null;
    const data = event?.data ?? '';
    if (data.length > 0) {
      this.lastCompositionEnd = { data, time: Date.now() };
      this.enqueuePending(data);
    } else if (this.hasPending) {
      this.scheduleFlush();
    }
  }

  onBeforeInput(event: GuardInputEventLike): void {
    if (this.disposed) return;
    if (this.composing || event.isComposing) return;

    const data = event.data ?? '';
    if (data.length === 0) return;

    const inputType = event.inputType ?? '';
    if (inputType === 'insertFromComposition') {
      if (this.lastCompositionEnd && data === this.lastCompositionEnd.data) {
        this.lastCompositionEnd = null;
        this.lastBeforeInput = { data, time: Date.now() };
        return;
      }
      // Linux WebKitGTK / IBus can emit insertFromComposition without compositionend.
      this.lastCompositionEnd = null;
      this.lastBeforeInput = { data, time: Date.now() };
      this.enqueuePending(data);
      return;
    }

    if (inputType !== '' && inputType !== 'insertText' && inputType !== 'insertReplacementText') {
      return;
    }

    this.lastCompositionEnd = null;
    this.lastBeforeInput = { data, time: Date.now() };
    this.enqueuePending(data);
  }

  onTextareaInput(event?: GuardInputEventLike): void {
    if (this.disposed) return;
    if (this.composing || event?.isComposing) return;

    const now = Date.now();
    const data = event?.data ?? null;

    if (
      this.lastBeforeInput !== null &&
      now - this.lastBeforeInput.time <= BEFORE_INPUT_PAIR_WINDOW_MS &&
      (data === null || data === '' || data === this.lastBeforeInput.data)
    ) {
      this.lastBeforeInput = null;
      return;
    }
    this.lastBeforeInput = null;

    const inputType = event?.inputType ?? '';
    if (
      inputType !== '' &&
      inputType !== 'insertText' &&
      inputType !== 'insertFromComposition' &&
      inputType !== 'insertReplacementText'
    ) {
      return;
    }

    if (!data) return;

    if (
      this.lastCompositionEnd !== null &&
      now - this.lastCompositionEnd.time <= COMPOSITION_INPUT_WINDOW_MS
    ) {
      const prev = this.lastCompositionEnd.data;
      this.lastCompositionEnd = null;
      if (data === prev) return;
      if (data.startsWith(prev)) {
        const extra = data.slice(prev.length);
        if (extra.length > 0) this.enqueuePending(extra);
        return;
      }
    }

    this.lastCompositionEnd = null;
    this.enqueuePending(data);
  }

  onTerminalData(data: string): void {
    if (this.disposed || data.length === 0 || this.pendingText.length === 0) {
      return;
    }
    if (this.pendingText.startsWith(data)) {
      this.pendingText = this.pendingText.slice(data.length);
    } else if (data.startsWith(this.pendingText)) {
      this.pendingText = '';
    }
    if (!this.hasPending && this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.composing = false;
    this.pendingText = '';
    this.lastBeforeInput = null;
    this.lastCompositionEnd = null;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.onDispose?.();
  }

  private enqueuePending(text: string): void {
    this.pendingText += text;
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.flush();
    }, IME_FALLBACK_DELAY_MS);
  }

  private flush(): void {
    this.timer = null;
    if (this.disposed || this.composing || this.pendingText.length === 0) {
      return;
    }
    const text = this.pendingText;
    this.pendingText = '';
    this.lastBeforeInput = null;
    this.lastCompositionEnd = null;
    this.onFallbackCommit(text);
  }
}

/**
 * Attaches an {@link ImeInputGuard} to a mounted xterm instance's helper textarea.
 * Clears stale helper textarea contents after a fallback commit when idle.
 */
export function attachImeInputGuard(
  term: GuardedTerminalLike,
  onFallbackCommit: (data: string) => void,
): ImeInputGuard {
  let textarea = term.textarea ?? null;
  let cleanupListeners = () => {};

  const guard = new ImeInputGuard(
    (data) => {
      onFallbackCommit(data);
      const activeTextarea = term.textarea ?? textarea;
      if (activeTextarea && !guard.isComposing && !guard.hasPending) {
        activeTextarea.value = '';
      }
    },
    () => {
      cleanupListeners();
    },
  );

  if (!textarea) {
    return guard;
  }

  const handleBeforeInput = (event: Event) => {
    guard.onBeforeInput(event as unknown as GuardInputEventLike);
  };
  const handleInput = (event: Event) => {
    guard.onTextareaInput(event as unknown as GuardInputEventLike);
  };
  const handleCompositionStart = () => {
    guard.onCompositionStart();
  };
  const handleCompositionEnd = (event: Event) => {
    guard.onCompositionEnd(event as unknown as GuardCompositionEventLike);
  };

  textarea.addEventListener('beforeinput', handleBeforeInput, true);
  textarea.addEventListener('input', handleInput, false);
  textarea.addEventListener('compositionstart', handleCompositionStart, false);
  textarea.addEventListener('compositionend', handleCompositionEnd, false);

  cleanupListeners = () => {
    textarea?.removeEventListener('beforeinput', handleBeforeInput, true);
    textarea?.removeEventListener('input', handleInput, false);
    textarea?.removeEventListener('compositionstart', handleCompositionStart, false);
    textarea?.removeEventListener('compositionend', handleCompositionEnd, false);
    textarea = null;
  };

  return guard;
}
