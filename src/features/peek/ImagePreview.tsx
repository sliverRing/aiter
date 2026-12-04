import { useEffect, useState } from 'react';

import type { ImagePreviewResult } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import {
  fsOpenInOs,
  fsReadExternalImagePreview,
  fsReadImagePreview,
  fsRevealInOs,
  normalizeIpcError,
} from '@/core/ipc';
import { showToast } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { useSkinStore } from '@/skins';
import { formatByteSize } from './previewHelpers';
import { isExternalFileRoot } from './tabHelpers';

export interface ImagePreviewProps {
  projectRoot: string;
  relPath: string;
  kind: 'image' | 'svg';
  isRemoteSftp?: boolean | undefined;
  svgContent?: string | undefined;
  svgByteSize?: number | undefined;
}

type ZoomLevel = 'fit' | 0.5 | 1 | 2;

export function ImagePreview({
  projectRoot,
  relPath,
  kind,
  isRemoteSftp = false,
  svgContent,
  svgByteSize = 0,
}: ImagePreviewProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const [checkerboard, setCheckerboard] = useState(true);
  const [zoom, setZoom] = useState<ZoomLevel>('fit');
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [loading, setLoading] = useState(kind === 'image');
  const [error, setError] = useState<string | null>(null);
  const [imageData, setImageData] = useState<ImagePreviewResult | null>(null);

  useEffect(() => {
    setDims(null);
    setZoom('fit');
    if (kind === 'svg') {
      setLoading(false);
      setError(null);
      setImageData(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    const loader = isExternalFileRoot(projectRoot)
      ? fsReadExternalImagePreview(relPath)
      : fsReadImagePreview(projectRoot, relPath);
    void loader.then(
      (res) => {
        if (cancelled) return;
        setImageData(res);
        setLoading(false);
      },
      (err: unknown) => {
        if (cancelled) return;
        setError(formatAppError(normalizeIpcError(err), t));
        setLoading(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [projectRoot, relPath, kind, t]);

  const srcUrl =
    kind === 'svg'
      ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgContent ?? '')}`
      : (imageData?.dataUrl ?? null);
  const byteSize = kind === 'svg' ? svgByteSize : (imageData?.byteSize ?? 0);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-subtle bg-sidebar/40 px-3 py-1.5 text-[11px] text-secondary">
        <div className="flex items-center gap-2 font-mono text-[10.5px] text-muted">
          {dims ? (
            <span>
              {dims.w} × {dims.h}
            </span>
          ) : null}
          {byteSize > 0 ? <span>{formatByteSize(byteSize)}</span> : null}
        </div>
        <div className="flex items-center gap-1">
          {(
            [
              ['fit', t('peek.imageZoomFit')],
              [0.5, '50%'],
              [1, '100%'],
              [2, '200%'],
            ] as const
          ).map(([lvl, label]) => (
            <button
              key={String(lvl)}
              type="button"
              onClick={() => setZoom(lvl)}
              className={[
                'cursor-pointer rounded-skin-sm px-1.5 py-0.5 font-mono text-[10.5px] transition-colors',
                zoom === lvl
                  ? 'bg-active text-accent-alt'
                  : 'text-muted hover:bg-hover hover:text-primary',
              ].join(' ')}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={checkerboard}
            onClick={() => setCheckerboard((v) => !v)}
            className={[
              'ml-1 cursor-pointer rounded-skin-sm px-2 py-0.5 text-[10.5px] transition-colors',
              checkerboard
                ? 'bg-active text-accent-alt'
                : 'text-muted hover:bg-hover hover:text-primary',
            ].join(' ')}
          >
            {t('peek.imageCheckerboard')}
          </button>
        </div>
      </div>

      <div
        className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6"
        style={
          checkerboard
            ? {
                backgroundImage:
                  'linear-gradient(45deg, var(--bg-hover) 25%, transparent 25%), linear-gradient(-45deg, var(--bg-hover) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, var(--bg-hover) 75%), linear-gradient(-45deg, transparent 75%, var(--bg-hover) 75%)',
                backgroundSize: '16px 16px',
                backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
              }
            : undefined
        }
      >
        {loading ? (
          <div className="text-[12px] text-muted">{t('peek.loading')}</div>
        ) : error ? (
          <div className="flex max-w-md flex-col items-center gap-3 text-center">
            <div className="text-[12px] text-status-deleted">{error}</div>
            {!isRemoteSftp ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    void fsOpenInOs(projectRoot, relPath).catch((err: unknown) =>
                      showToast(formatAppError(normalizeIpcError(err), t), 'error'),
                    )
                  }
                  className="glass-pill inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-skin-sm px-2 text-[10.5px] font-medium text-secondary hover:border-strong hover:text-primary"
                >
                  <span>{t('peek.openInOsBtn')}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void fsRevealInOs(projectRoot, relPath).catch((err: unknown) =>
                      showToast(formatAppError(normalizeIpcError(err), t), 'error'),
                    )
                  }
                  className="glass-pill inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-skin-sm px-2 text-[10.5px] font-medium text-secondary hover:border-strong hover:text-primary"
                >
                  <SkinIcon name="reveal-os" size={14} packId={packId} />
                  <span>{t('peek.revealInOsBtn')}</span>
                </button>
              </div>
            ) : null}
          </div>
        ) : srcUrl ? (
          <img
            src={srcUrl}
            alt={relPath}
            onLoad={(e) => {
              const el = e.currentTarget;
              if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                setDims({ w: el.naturalWidth, h: el.naturalHeight });
              }
            }}
            style={
              zoom === 'fit'
                ? undefined
                : dims
                  ? { width: `${Math.round(dims.w * zoom)}px`, height: 'auto', maxWidth: 'none' }
                  : { transform: `scale(${zoom})` }
            }
            className={
              zoom === 'fit'
                ? 'max-h-full max-w-full rounded-skin-sm object-contain'
                : 'rounded-skin-sm object-contain'
            }
          />
        ) : null}
      </div>
    </div>
  );
}
