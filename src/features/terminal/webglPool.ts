export interface DisposableWebglLike {
  dispose(): void;
}

export const MAX_ACTIVE_WEBGL_CONTEXTS = 6;

interface PoolEntry {
  paneId: string;
  addon: DisposableWebglLike;
  onEvict: () => void;
  lastUsedSeq: number;
}

const activeEntries = new Map<string, PoolEntry>();
const lostPanes = new Set<string>();
let accessSeq = 0;

/**
 * `@xterm/addon-webgl@0.18.0` uses `precision lowp float` in its WebGL2 fragment
 * shader and dynamic glyph atlas uploads, which shreds CJK/dim glyphs on macOS
 * WKWebView (Metal ANGLE). Fall back to xterm's native CoreText DOM renderer there.
 */
export function isWebkitWebglAtlasUnsafe(userAgent?: string): boolean {
  const ua = userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  return /AppleWebKit/i.test(ua) && !/Chrome|Chromium|Edg|OPR|Firefox/i.test(ua);
}

export function isWebglBlocked(paneId: string): boolean {
  return lostPanes.has(paneId);
}

export function touchWebgl(paneId: string): void {
  const entry = activeEntries.get(paneId);
  if (!entry) return;
  accessSeq += 1;
  entry.lastUsedSeq = accessSeq;
}

export function acquireWebgl<T extends DisposableWebglLike>(
  paneId: string,
  factory: () => T | null,
  onEvict: () => void,
): T | null {
  if (lostPanes.has(paneId)) return null;
  const existing = activeEntries.get(paneId);
  if (existing) {
    touchWebgl(paneId);
    return existing.addon as T;
  }

  while (activeEntries.size >= MAX_ACTIVE_WEBGL_CONTEXTS) {
    let oldest: PoolEntry | null = null;
    for (const candidate of activeEntries.values()) {
      if (candidate.paneId === paneId) continue;
      if (!oldest || candidate.lastUsedSeq < oldest.lastUsedSeq) {
        oldest = candidate;
      }
    }
    if (!oldest) break;
    activeEntries.delete(oldest.paneId);
    try {
      oldest.addon.dispose();
    } catch {
      // Ignore already-disposed WebGL context errors during eviction
    }
    oldest.onEvict();
  }

  const addon = factory();
  if (!addon) return null;
  accessSeq += 1;
  activeEntries.set(paneId, {
    paneId,
    addon,
    onEvict,
    lastUsedSeq: accessSeq,
  });
  return addon;
}

export function releaseWebgl(paneId: string): void {
  const entry = activeEntries.get(paneId);
  if (!entry) return;
  activeEntries.delete(paneId);
  try {
    entry.addon.dispose();
  } catch {
    // Ignore dispose errors on torn-down canvases
  }
}

export function markWebglContextLost(paneId: string): void {
  lostPanes.add(paneId);
  const entry = activeEntries.get(paneId);
  if (!entry) return;
  activeEntries.delete(paneId);
  try {
    entry.addon.dispose();
  } catch {
    // Ignore context loss teardown errors
  }
}

export function getActiveWebglPaneIds(): string[] {
  return Array.from(activeEntries.keys());
}

export function resetWebglPoolForTests(): void {
  activeEntries.clear();
  lostPanes.clear();
  accessSeq = 0;
}
