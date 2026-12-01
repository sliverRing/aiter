import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { IME_FALLBACK_DELAY_MS, ImeInputGuard, attachImeInputGuard } from './imeInputGuard';

function createFakeTextarea(initialValue = '') {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  return {
    value: initialValue,
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      const fn = listener as (event: unknown) => void;
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      listeners.get(type)?.delete(listener as (event: unknown) => void);
    },
    emit(type: string, event: unknown) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

describe('ImeInputGuard', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('recovers dropped Shift+symbol input when xterm emits nothing', () => {
    const commits: string[] = [];
    const guard = new ImeInputGuard((text) => commits.push(text));

    guard.onBeforeInput({ inputType: 'insertText', data: '?' });
    guard.onTextareaInput({ inputType: 'insertText', data: '?' });
    expect(guard.hasPending).toBe(true);

    vi.advanceTimersByTime(IME_FALLBACK_DELAY_MS);
    expect(commits).toEqual(['?']);
    expect(guard.hasPending).toBe(false);
  });

  it('deduplicates when xterm handles input synchronously in _inputEvent', () => {
    const commits: string[] = [];
    const guard = new ImeInputGuard((text) => commits.push(text));

    guard.onBeforeInput({ inputType: 'insertText', data: '@' });
    guard.onTerminalData('@');
    guard.onTextareaInput({ inputType: 'insertText', data: '@' });

    vi.runAllTimers();
    expect(commits).toEqual([]);
    expect(guard.hasPending).toBe(false);
  });

  it('deduplicates when xterm emits asynchronously in setTimeout(0)', () => {
    const commits: string[] = [];
    const guard = new ImeInputGuard((text) => commits.push(text));

    guard.onBeforeInput({ inputType: 'insertText', data: '#' });
    guard.onTextareaInput({ inputType: 'insertText', data: '#' });
    setTimeout(() => guard.onTerminalData('#'), 0);

    vi.runAllTimers();
    expect(commits).toEqual([]);
    expect(guard.hasPending).toBe(false);
  });

  it('recovers post-compositionend punctuation while consuming xterm commit', () => {
    const commits: string[] = [];
    const guard = new ImeInputGuard((text) => commits.push(text));

    guard.onCompositionStart();
    expect(guard.isComposing).toBe(true);
    guard.onCompositionEnd({ data: '你好' });
    expect(guard.isComposing).toBe(false);

    guard.onBeforeInput({ inputType: 'insertText', data: '？' });
    guard.onTextareaInput({ inputType: 'insertText', data: '？' });
    setTimeout(() => guard.onTerminalData('你好'), 0);

    vi.runAllTimers();
    expect(commits).toEqual(['？']);
  });

  it('does not duplicate when xterm emits combined compositionend + punctuation', () => {
    const commits: string[] = [];
    const guard = new ImeInputGuard((text) => commits.push(text));

    guard.onCompositionStart();
    guard.onCompositionEnd({ data: '你好' });
    guard.onBeforeInput({ inputType: 'insertText', data: '？' });
    guard.onTextareaInput({ inputType: 'insertText', data: '？' });
    setTimeout(() => guard.onTerminalData('你好？'), 0);

    vi.runAllTimers();
    expect(commits).toEqual([]);
  });

  it('supports multi-character Chinese punctuation commits and dedup', () => {
    const commits: string[] = [];
    const guard = new ImeInputGuard((text) => commits.push(text));

    guard.onBeforeInput({ inputType: 'insertText', data: '……' });
    guard.onTextareaInput({ inputType: 'insertText', data: '……' });
    vi.runAllTimers();

    guard.onBeforeInput({ inputType: 'insertText', data: '——' });
    guard.onTextareaInput({ inputType: 'insertText', data: '——' });
    guard.onTerminalData('——');
    vi.runAllTimers();

    expect(commits).toEqual(['……']);
  });

  it('enforces 1-to-1 FIFO conservation for rapid double punctuation', () => {
    const commits: string[] = [];
    const guard = new ImeInputGuard((text) => commits.push(text));

    guard.onBeforeInput({ inputType: 'insertText', data: '？' });
    guard.onTextareaInput({ inputType: 'insertText', data: '？' });
    guard.onBeforeInput({ inputType: 'insertText', data: '？' });
    guard.onTextareaInput({ inputType: 'insertText', data: '？' });
    guard.onTerminalData('？');

    vi.runAllTimers();
    expect(commits).toEqual(['？']);

    commits.length = 0;
    guard.onBeforeInput({ inputType: 'insertText', data: '？' });
    guard.onTextareaInput({ inputType: 'insertText', data: '？' });
    guard.onBeforeInput({ inputType: 'insertText', data: '？' });
    guard.onTextareaInput({ inputType: 'insertText', data: '？' });
    guard.onTerminalData('？？');

    vi.runAllTimers();
    expect(commits).toEqual([]);
  });

  it('deduplicates compositionend + trailing insertFromComposition/insertText input', () => {
    const commits: string[] = [];
    const guard = new ImeInputGuard((text) => commits.push(text));

    guard.onCompositionStart();
    guard.onCompositionEnd({ data: '你好' });
    guard.onTextareaInput({ inputType: 'insertFromComposition', data: '你好' });
    vi.runAllTimers();
    expect(commits).toEqual(['你好']);

    commits.length = 0;
    guard.onCompositionStart();
    guard.onCompositionEnd({ data: '世界' });
    guard.onTextareaInput({ inputType: 'insertText', data: '世界' });
    guard.onTerminalData('世界');
    vi.runAllTimers();
    expect(commits).toEqual([]);
  });

  it('ignores paste/preedit events, clears textarea on fallback, and cleans up on dispose', () => {
    const commits: string[] = [];
    const textarea = createFakeTextarea('？');
    const guard = attachImeInputGuard({ textarea }, (text) => commits.push(text));

    expect(textarea.listenerCount('beforeinput')).toBe(1);
    expect(textarea.listenerCount('input')).toBe(1);
    expect(textarea.listenerCount('compositionstart')).toBe(1);
    expect(textarea.listenerCount('compositionend')).toBe(1);

    textarea.emit('beforeinput', { inputType: 'insertFromPaste', data: 'pasted' });
    textarea.emit('beforeinput', {
      inputType: 'insertCompositionText',
      data: 'ni',
      isComposing: true,
    });
    vi.runAllTimers();
    expect(commits).toEqual([]);

    textarea.emit('beforeinput', { inputType: 'insertText', data: '？' });
    textarea.emit('input', { inputType: 'insertText', data: '？' });
    vi.runAllTimers();
    expect(commits).toEqual(['？']);
    expect(textarea.value).toBe('');

    textarea.emit('beforeinput', { inputType: 'insertText', data: '！' });
    guard.dispose();
    vi.runAllTimers();

    expect(commits).toEqual(['？']);
    expect(guard.hasPending).toBe(false);
    expect(textarea.listenerCount('beforeinput')).toBe(0);
    expect(textarea.listenerCount('input')).toBe(0);
    expect(textarea.listenerCount('compositionstart')).toBe(0);
    expect(textarea.listenerCount('compositionend')).toBe(0);
  });

  it('forwards insertReplacementText and orphaned insertFromComposition without duplication', () => {
    const commits: string[] = [];
    const guard = new ImeInputGuard((text) => commits.push(text));

    // Orphaned insertFromComposition (Linux WebKitGTK / IBus without compositionstart/end)
    guard.onBeforeInput({ inputType: 'insertFromComposition', data: '你' });
    guard.onTextareaInput({ inputType: 'insertFromComposition', data: '你' });
    vi.runAllTimers();
    expect(commits).toEqual(['你']);

    // macOS Korean / dead-key replacement commit
    commits.length = 0;
    guard.onBeforeInput({ inputType: 'insertReplacementText', data: '한' });
    guard.onTextareaInput({ inputType: 'insertReplacementText', data: '한' });
    guard.onTerminalData('한');
    vi.runAllTimers();
    expect(commits).toEqual([]);
  });
});
