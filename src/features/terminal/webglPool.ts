export interface DisposableWebglLike {
  dispose(): void;
}

/** Soft floor for the WebGL pool. Visible panes can raise the cap dynamically. */
export const MAX_ACTIVE_WEBGL_CONTEXTS = 4;

function resolveWebglCap(incomingVisible: boolean): number {
  let visible = incomingVisible ? 1 : 0;
  for (const entry of activeEntries.values()) {
    if (entry.isVisible()) visible += 1;
  }
  return Math.max(MAX_ACTIVE_WEBGL_CONTEXTS, visible);
}
export const HIDDEN_WEBGL_RELEASE_MS = 10_000;
export const MAX_WEBGL_LOSS_RETRIES = 2;
export const WEBGL_LOSS_COOLDOWN_MS = 10_000;

interface PoolEntry {
  paneId: string;
  addon: DisposableWebglLike;
  onEvict: () => void;
  isVisible: () => boolean;
  lastUsedSeq: number;
}

interface LossRecord {
  count: number;
  retryAfterMs: number;
}

const activeEntries = new Map<string, PoolEntry>();
const lossRecords = new Map<string, LossRecord>();
const hiddenReleaseTimers = new Map<string, ReturnType<typeof setTimeout>>();
const patchedPrototypes = new WeakSet<object>();
let accessSeq = 0;

const GL_TEXTURE_2D = 0x0de1;
const GL_TEXTURE_MIN_FILTER = 0x2801;
const GL_TEXTURE_MAG_FILTER = 0x2800;
const GL_LINEAR = 0x2601;

/**
 * `@xterm/addon-webgl` hardcodes `precision lowp float;` in its WebGL2 fragment
 * shaders (`GlyphRenderer` and `RectangleRenderer`). On Apple Silicon WKWebView
 * (Metal ANGLE), `lowp` quantizes `v_texcoord` to <=10-bit precision, shredding
 * 1px CJK strokes once the glyph atlas merges past 1024px. Promoting fragment
 * float precision to `highp` (32-bit IEEE 754) preserves exact texel addressing
 * on 4096x4096 atlases without disabling GPU acceleration.
 */
export function upgradeWebgl2FragmentPrecision(source: string): string {
  if (!source.includes('#version 300 es') || !source.includes('precision lowp float;')) {
    return source;
  }
  return source.replace(/precision\s+lowp\s+float\s*;/g, 'precision highp float;');
}

export interface PatchableWebgl2Proto {
  shaderSource?: (shader: WebGLShader, source: string) => void;
  generateMipmap?: (target: number) => void;
  texParameteri?: (target: number, pname: number, param: number) => void;
}

export function installWebgl2PrecisionPatch(targetProto?: PatchableWebgl2Proto | null): boolean {
  const proto =
    targetProto ??
    (typeof globalThis !== 'undefined'
      ? (globalThis as { WebGL2RenderingContext?: { prototype?: PatchableWebgl2Proto } })
          .WebGL2RenderingContext?.prototype
      : undefined) ??
    null;
  if (!proto || typeof proto.shaderSource !== 'function') return false;
  if (patchedPrototypes.has(proto)) return true;

  const origShaderSource = proto.shaderSource;
  proto.shaderSource = function patchedShaderSource(
    this: WebGL2RenderingContext,
    shader: WebGLShader,
    source: string,
  ): void {
    origShaderSource.call(this, shader, upgradeWebgl2FragmentPrecision(source));
  };

  if (typeof proto.generateMipmap === 'function') {
    const origGenerateMipmap = proto.generateMipmap;
    proto.generateMipmap = function patchedGenerateMipmap(
      this: WebGL2RenderingContext,
      target: number,
    ): void {
      origGenerateMipmap.call(this, target);
      if (target === GL_TEXTURE_2D && typeof this.texParameteri === 'function') {
        this.texParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
        this.texParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
      }
    };
  }

  patchedPrototypes.add(proto);
  return true;
}

export function isWebglBlocked(paneId: string, nowMs = Date.now()): boolean {
  const record = lossRecords.get(paneId);
  return record !== undefined && nowMs < record.retryAfterMs;
}

export function cancelHiddenWebglRelease(paneId: string): void {
  const timer = hiddenReleaseTimers.get(paneId);
  if (timer !== undefined) {
    clearTimeout(timer);
    hiddenReleaseTimers.delete(paneId);
  }
}

export function scheduleHiddenWebglRelease(
  paneId: string,
  onReleased: () => void,
  delayMs = HIDDEN_WEBGL_RELEASE_MS,
): () => void {
  cancelHiddenWebglRelease(paneId);
  if (!activeEntries.has(paneId)) {
    return () => cancelHiddenWebglRelease(paneId);
  }
  const timer = setTimeout(() => {
    hiddenReleaseTimers.delete(paneId);
    if (!activeEntries.has(paneId)) return;
    releaseWebgl(paneId, false);
    onReleased();
  }, delayMs);
  hiddenReleaseTimers.set(paneId, timer);
  return () => cancelHiddenWebglRelease(paneId);
}

export function syncPaneWebglVisibility(
  paneId: string,
  isTabVisible: boolean,
  onVisible: () => void,
  onReleased: () => void,
): (() => void) | undefined {
  if (!isTabVisible) {
    return scheduleHiddenWebglRelease(paneId, onReleased);
  }
  cancelHiddenWebglRelease(paneId);
  onVisible();
  return undefined;
}

export function touchWebgl(paneId: string): void {
  cancelHiddenWebglRelease(paneId);
  const entry = activeEntries.get(paneId);
  if (!entry) return;
  accessSeq += 1;
  entry.lastUsedSeq = accessSeq;
}

export function acquireWebgl<T extends DisposableWebglLike>(
  paneId: string,
  factory: () => T | null,
  onEvict: () => void,
  isVisible: () => boolean = () => true,
  nowMs = Date.now(),
): T | null {
  cancelHiddenWebglRelease(paneId);
  if (isWebglBlocked(paneId, nowMs)) return null;
  const existing = activeEntries.get(paneId);
  if (existing) {
    touchWebgl(paneId);
    return existing.addon as T;
  }

  const incomingVisible = isVisible();
  while (activeEntries.size >= resolveWebglCap(incomingVisible)) {
    let oldest: PoolEntry | null = null;
    for (const candidate of activeEntries.values()) {
      if (candidate.paneId === paneId) continue;
      if (
        !oldest ||
        (oldest.isVisible() && !candidate.isVisible()) ||
        (oldest.isVisible() === candidate.isVisible() && candidate.lastUsedSeq < oldest.lastUsedSeq)
      ) {
        oldest = candidate;
      }
    }
    // Never steal a visible context just to mount a hidden pane.
    if (!oldest || (oldest.isVisible() && !incomingVisible)) {
      if (!incomingVisible) return null;
      break;
    }
    activeEntries.delete(oldest.paneId);
    try {
      oldest.addon.dispose();
    } catch {
      // Ignore already-disposed WebGL context errors during eviction
    }
    oldest.onEvict();
  }

  installWebgl2PrecisionPatch();
  const addon = factory();
  if (!addon) return null;
  accessSeq += 1;
  activeEntries.set(paneId, {
    paneId,
    addon,
    onEvict,
    isVisible,
    lastUsedSeq: accessSeq,
  });
  return addon;
}

export function releaseWebgl(paneId: string, clearLoss = true): void {
  cancelHiddenWebglRelease(paneId);
  if (clearLoss) {
    lossRecords.delete(paneId);
  }
  const entry = activeEntries.get(paneId);
  if (!entry) return;
  activeEntries.delete(paneId);
  try {
    entry.addon.dispose();
  } catch {
    // Ignore dispose errors on torn-down canvases
  }
}

export function markWebglContextLost(paneId: string, nowMs = Date.now()): void {
  cancelHiddenWebglRelease(paneId);
  const count = (lossRecords.get(paneId)?.count ?? 0) + 1;
  const retryAfterMs =
    count > MAX_WEBGL_LOSS_RETRIES ? Number.POSITIVE_INFINITY : nowMs + WEBGL_LOSS_COOLDOWN_MS;
  lossRecords.set(paneId, { count, retryAfterMs });
  const entry = activeEntries.get(paneId);
  if (!entry) return;
  activeEntries.delete(paneId);
  try {
    entry.addon.dispose();
  } catch {
    // Ignore context loss teardown errors
  }
  entry.onEvict();
}

export function getActiveWebglPaneIds(): string[] {
  return Array.from(activeEntries.keys());
}

export function resetWebglPoolForTests(): void {
  for (const timer of hiddenReleaseTimers.values()) {
    clearTimeout(timer);
  }
  hiddenReleaseTimers.clear();
  activeEntries.clear();
  lossRecords.clear();
  accessSeq = 0;
}
