import { type CSSProperties, useEffect, useRef, useState } from 'react';

import type { BackgroundFit } from '@/core/contracts/generated';
import { settingsInspectBackgroundMedia, settingsReadBackgroundBytes } from '@/core/ipc';
import { useSkinStore } from './store';

interface CachedMediaEntry {
  path: string;
  objectUrl: string;
}

let cachedMedia: CachedMediaEntry | null = null;
let inflightPath: string | null = null;
let inflightPromise: Promise<string | null> | null = null;

async function resolveBackgroundObjectUrl(path: string): Promise<string | null> {
  if (cachedMedia && cachedMedia.path === path) {
    return cachedMedia.objectUrl;
  }
  if (inflightPath === path && inflightPromise) {
    return inflightPromise;
  }
  inflightPath = path;
  const task = (async () => {
    try {
      const [meta, bytes] = await Promise.all([
        settingsInspectBackgroundMedia(path),
        settingsReadBackgroundBytes(path),
      ]);
      const blob = new Blob([bytes], { type: meta.mimeType });
      const nextUrl = URL.createObjectURL(blob);
      if (cachedMedia && cachedMedia.path !== path) {
        URL.revokeObjectURL(cachedMedia.objectUrl);
      }
      cachedMedia = { path, objectUrl: nextUrl };
      return nextUrl;
    } catch {
      return null;
    } finally {
      if (inflightPath === path) {
        inflightPath = null;
        inflightPromise = null;
      }
    }
  })();
  inflightPromise = task;
  return task;
}

export function releaseCachedBackgroundUrlIfUnused(activePath: string | null): void {
  if (cachedMedia && cachedMedia.path !== activePath) {
    URL.revokeObjectURL(cachedMedia.objectUrl);
    cachedMedia = null;
  }
}

function buildImageFitStyle(url: string, fit: BackgroundFit): CSSProperties {
  const base: CSSProperties = { backgroundImage: `url("${url}")` };
  switch (fit) {
    case 'contain':
      return {
        ...base,
        backgroundSize: 'contain',
        backgroundPosition: 'center',
        backgroundRepeat: 'no-repeat',
      };
    case 'fill':
      return {
        ...base,
        backgroundSize: '100% 100%',
        backgroundPosition: 'center',
        backgroundRepeat: 'no-repeat',
      };
    case 'center':
      return {
        ...base,
        backgroundSize: 'auto',
        backgroundPosition: 'center',
        backgroundRepeat: 'no-repeat',
      };
    case 'tile':
      return {
        ...base,
        backgroundSize: 'auto',
        backgroundPosition: 'top left',
        backgroundRepeat: 'repeat',
      };
    default:
      return {
        ...base,
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        backgroundRepeat: 'no-repeat',
      };
  }
}

export interface CustomBackgroundStageProps {
  slot: 'shell' | 'workspace' | 'welcome';
}

export function CustomBackgroundStage({ slot }: CustomBackgroundStageProps) {
  const enabled = useSkinStore((s) => s.backgroundEnabled);
  const path = useSkinStore((s) => s.backgroundPath);
  const kind = useSkinStore((s) => s.backgroundKind);
  const coverage = useSkinStore((s) => s.backgroundCoverage);
  const fit = useSkinStore((s) => s.backgroundFit);
  const blurPx = useSkinStore((s) => s.backgroundBlurPx);
  const opacity = useSkinStore((s) => s.backgroundOpacity);

  const [mediaUrl, setMediaUrl] = useState<string | null>(() =>
    path && cachedMedia?.path === path ? cachedMedia.objectUrl : null,
  );
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const shouldRenderSlot =
    enabled &&
    Boolean(path) &&
    (slot === 'workspace'
      ? coverage === 'workspace'
      : coverage === 'full' || coverage === 'except-workspace');

  useEffect(() => {
    if (!enabled || !path) {
      setMediaUrl(null);
      releaseCachedBackgroundUrlIfUnused(enabled ? path : null);
      return;
    }
    let cancelled = false;
    void resolveBackgroundObjectUrl(path).then((url) => {
      if (!cancelled) setMediaUrl(url);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, path]);

  useEffect(() => {
    if (!shouldRenderSlot || kind !== 'video' || !mediaUrl) return;
    const vid = videoRef.current;
    if (!vid) return;
    const syncPlayback = () => {
      if (document.visibilityState === 'hidden') {
        vid.pause();
      } else {
        void vid.play().catch(() => {});
      }
    };
    syncPlayback();
    document.addEventListener('visibilitychange', syncPlayback);
    return () => document.removeEventListener('visibilitychange', syncPlayback);
  }, [kind, mediaUrl, shouldRenderSlot]);

  if (!shouldRenderSlot || !mediaUrl) return null;

  const edgeScale = blurPx > 0 ? 1 + Math.min(0.12, blurPx * 0.003) : 1;
  const stageStyle: CSSProperties = {
    opacity,
    filter: blurPx > 0 ? `blur(${blurPx}px)` : undefined,
    transform: edgeScale > 1 ? `scale(${edgeScale.toFixed(3)})` : undefined,
  };

  return (
    <div
      aria-hidden="true"
      data-custom-bg-slot={slot}
      className={[
        'pointer-events-none absolute inset-0 z-0 overflow-hidden select-none',
        slot === 'workspace' ? 'rounded-skin-md' : '',
      ].join(' ')}
    >
      {kind === 'video' ? (
        <div
          style={stageStyle}
          className="flex h-full w-full items-center justify-center transition-[opacity,filter] duration-150"
        >
          <video
            ref={videoRef}
            src={mediaUrl}
            autoPlay
            muted
            loop
            playsInline
            disablePictureInPicture
            className={
              fit === 'contain'
                ? 'h-full w-full object-contain'
                : fit === 'fill'
                  ? 'h-full w-full object-fill'
                  : fit === 'center'
                    ? 'max-h-none max-w-none object-none'
                    : 'h-full w-full object-cover'
            }
          />
        </div>
      ) : (
        <div
          style={{ ...buildImageFitStyle(mediaUrl, fit), ...stageStyle }}
          className="h-full w-full transition-[opacity,filter] duration-150"
        />
      )}
    </div>
  );
}
