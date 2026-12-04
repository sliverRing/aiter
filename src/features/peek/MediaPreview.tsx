import { useEffect, useState } from 'react';

import type { MediaPreviewResult } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { fsOpenInOs, fsPrepareMediaPreview, fsRevealInOs, normalizeIpcError } from '@/core/ipc';
import { showToast } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { useSkinStore } from '@/skins';
import { formatByteSize } from './previewHelpers';
import { basenameOfPath } from './tabHelpers';

export interface MediaPreviewProps {
  projectRoot: string;
  relPath: string;
  kind: 'video' | 'audio';
  isRemoteSftp?: boolean | undefined;
}

function formatMediaDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function MediaPreview({
  projectRoot,
  relPath,
  kind,
  isRemoteSftp = false,
}: MediaPreviewProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const [loading, setLoading] = useState(!isRemoteSftp);
  const [error, setError] = useState<string | null>(null);
  const [codecFailed, setCodecFailed] = useState(false);
  const [media, setMedia] = useState<MediaPreviewResult | null>(null);
  const [duration, setDuration] = useState<number>(0);
  const [videoDims, setVideoDims] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    setCodecFailed(false);
    setDuration(0);
    setVideoDims(null);
    if (isRemoteSftp) {
      setLoading(false);
      setError(t('peek.mediaRemoteUnsupported'));
      setMedia(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setMedia(null);
    void fsPrepareMediaPreview(projectRoot, relPath).then(
      (res) => {
        if (cancelled) return;
        setMedia(res);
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
  }, [projectRoot, relPath, isRemoteSftp, t]);

  const handleOpenExternal = () => {
    void fsOpenInOs(projectRoot, relPath).catch((err: unknown) =>
      showToast(formatAppError(normalizeIpcError(err), t), 'error'),
    );
  };

  const handleReveal = () => {
    void fsRevealInOs(projectRoot, relPath).catch((err: unknown) =>
      showToast(formatAppError(normalizeIpcError(err), t), 'error'),
    );
  };

  const durationLabel = formatMediaDuration(duration);
  const actionButtons = !isRemoteSftp ? (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        onClick={handleOpenExternal}
        className="glass-pill inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-skin-sm px-2 text-[10.5px] font-medium text-secondary hover:border-strong hover:text-primary"
      >
        <span>{t('peek.openInOsBtn')}</span>
      </button>
      <button
        type="button"
        onClick={handleReveal}
        className="glass-pill inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-skin-sm px-2 text-[10.5px] font-medium text-secondary hover:border-strong hover:text-primary"
      >
        <SkinIcon name="reveal-os" size={14} packId={packId} />
        <span>{t('peek.revealInOsBtn')}</span>
      </button>
    </div>
  ) : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-subtle bg-sidebar/40 px-3 py-1.5 text-[11px] text-secondary">
        <div className="flex items-center gap-2 font-mono text-[10.5px] text-muted">
          <span className="uppercase">{kind}</span>
          {media?.mimeType ? <span>{media.mimeType}</span> : null}
          {videoDims ? (
            <span>
              {videoDims.w} × {videoDims.h}
            </span>
          ) : null}
          {durationLabel ? <span>{durationLabel}</span> : null}
          {media && media.byteSize > 0 ? <span>{formatByteSize(media.byteSize)}</span> : null}
        </div>
        {actionButtons}
      </div>

      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
        {loading ? (
          <div className="text-[12px] text-muted">{t('peek.loading')}</div>
        ) : error ? (
          <div className="flex max-w-md flex-col items-center gap-3 text-center">
            <div className="text-[12px] text-status-deleted">{error}</div>
            {actionButtons}
          </div>
        ) : media?.tooLarge ? (
          <div className="flex max-w-md flex-col items-center gap-3 rounded-skin-md border border-subtle bg-sidebar/40 p-5 text-center">
            <div className="text-[12px] text-secondary">
              {t('peek.mediaTooLarge', {
                size: formatByteSize(media.byteSize),
                limit: formatByteSize(media.maxBytes),
              })}
            </div>
            {actionButtons}
          </div>
        ) : codecFailed ? (
          <div className="flex max-w-md flex-col items-center gap-3 rounded-skin-md border border-subtle bg-sidebar/40 p-5 text-center">
            <div className="text-[12px] text-secondary">{t('peek.mediaCodecUnsupported')}</div>
            {actionButtons}
          </div>
        ) : media?.streamUrl ? (
          kind === 'video' ? (
            <video
              key={media.streamUrl}
              src={media.streamUrl}
              controls
              preload="metadata"
              playsInline
              onLoadedMetadata={(e) => {
                const el = e.currentTarget;
                setDuration(el.duration);
                if (el.videoWidth > 0 && el.videoHeight > 0) {
                  setVideoDims({ w: el.videoWidth, h: el.videoHeight });
                }
              }}
              onError={() => setCodecFailed(true)}
              className="max-h-full max-w-full rounded-skin-sm border border-subtle bg-surface"
            >
              <track kind="captions" />
            </video>
          ) : (
            <div className="flex w-full max-w-md flex-col items-center gap-3 rounded-skin-md border border-subtle bg-sidebar/40 p-5">
              <div className="truncate w-full text-center font-mono text-[12px] font-medium text-primary">
                {basenameOfPath(relPath)}
              </div>
              <audio
                key={media.streamUrl}
                src={media.streamUrl}
                controls
                preload="metadata"
                onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
                onError={() => setCodecFailed(true)}
                className="w-full"
              >
                <track kind="captions" />
              </audio>
            </div>
          )
        ) : null}
      </div>
    </div>
  );
}
