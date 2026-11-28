import { useEffect, useState } from 'react';

import type { PeerLinkStatusSnapshot } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { clipboardWriteText, pickLocalUploadFiles } from '@/core/ipc';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { SkinIcon } from '@/design-system/icons';
import { IconButton, Keycap } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { usePeerLinkStore } from './store';

export interface PeerBeamPanelProps {
  snapshot: PeerLinkStatusSnapshot;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function PeerBeamPanel({ snapshot }: PeerBeamPanelProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const busy = usePeerLinkStore((s) => s.busy);
  const sendBeam = usePeerLinkStore((s) => s.sendBeam);
  const respondBeam = usePeerLinkStore((s) => s.respondBeam);

  const validPeers = snapshot.trustedPeers.filter((p) => p.signatureValid);
  const [targetId, setTargetId] = useState<string>(validPeers[0]?.nodeId ?? '');
  const [textDraft, setTextDraft] = useState('');

  useEffect(() => {
    if (!targetId || !validPeers.some((p) => p.nodeId === targetId)) {
      const preferred = validPeers.find((p) => p.connected) ?? validPeers[0];
      setTargetId(preferred?.nodeId ?? '');
    }
  }, [targetId, validPeers]);

  const selectedPeer = validPeers.find((p) => p.nodeId === targetId);

  const handleSendClipboard = async () => {
    if (!selectedPeer) return;
    await sendBeam(
      {
        targetNodeId: selectedPeer.nodeId,
        text: null,
        filePath: null,
        fromClipboard: true,
      },
      selectedPeer.displayName,
    );
  };

  const handlePickFiles = async () => {
    if (!selectedPeer) return;
    const files = await pickLocalUploadFiles(t('peerLink.beamPickFileBtn'));
    for (const filePath of files) {
      await sendBeam(
        {
          targetNodeId: selectedPeer.nodeId,
          text: null,
          filePath,
          fromClipboard: false,
        },
        selectedPeer.displayName,
      );
    }
  };

  const handleSendText = async () => {
    if (!selectedPeer || !textDraft.trim()) return;
    const ok = await sendBeam(
      {
        targetNodeId: selectedPeer.nodeId,
        text: textDraft,
        filePath: null,
        fromClipboard: false,
      },
      selectedPeer.displayName,
    );
    if (ok) setTextDraft('');
  };

  return (
    <div className="space-y-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-[11.5px] text-secondary" htmlFor="peer-beam-target">
          {t('peerLink.beamTargetLabel')}
        </label>
        <select
          id="peer-beam-target"
          value={targetId}
          disabled={validPeers.length === 0}
          onChange={(e) => setTargetId(e.target.value)}
          className="skin-input h-[28px] min-w-[180px] flex-1 rounded-skin-sm px-2.5 text-[12px] text-primary disabled:opacity-45"
        >
          {validPeers.length === 0 ? (
            <option value="">{t('peerLink.trustedEmpty')}</option>
          ) : (
            validPeers.map((p) => (
              <option key={p.nodeId} value={p.nodeId}>
                {p.displayName} ({p.connected ? `${p.rttMs ?? 1}ms` : t('peerLink.statusOffline')})
              </option>
            ))
          )}
        </select>

        <button
          type="button"
          disabled={!selectedPeer || busy}
          onClick={() => void handleSendClipboard()}
          className="glass-pill inline-flex h-[28px] cursor-pointer items-center gap-1.5 rounded-skin-sm border-strong px-2.5 text-[11.5px] font-medium text-primary hover:bg-active disabled:opacity-45"
        >
          <SkinIcon name="peer-beam" size={14} packId={packId} className="text-accent-alt" />
          <span>{t('peerLink.beamSendClipboardBtn')}</span>
          <Keycap keys={getShortcutKeycaps('workspace.peerBeam')} />
        </button>

        <button
          type="button"
          disabled={!selectedPeer || busy}
          onClick={() => void handlePickFiles()}
          className="glass-pill inline-flex h-[28px] cursor-pointer items-center gap-1.5 rounded-skin-sm px-2.5 text-[11.5px] text-secondary hover:text-primary disabled:opacity-45"
        >
          <SkinIcon name="file-generic" size={14} packId={packId} />
          <span>{t('peerLink.beamPickFileBtn')}</span>
        </button>
      </div>

      <div className="space-y-1.5">
        <textarea
          rows={3}
          value={textDraft}
          onChange={(e) => setTextDraft(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              void handleSendText();
            }
          }}
          placeholder={t('peerLink.beamTextPlaceholder')}
          className="skin-input w-full resize-none rounded-skin-sm px-3 py-2 font-mono text-[11.5px] text-primary"
        />
        <div className="flex justify-end">
          <button
            type="button"
            disabled={!selectedPeer || !textDraft.trim() || busy}
            onClick={() => void handleSendText()}
            className="glass-pill inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-skin-sm px-3 text-[11.5px] font-medium text-primary hover:border-strong disabled:opacity-45"
          >
            <span>{t('peerLink.beamSendTextBtn')}</span>
          </button>
        </div>
      </div>

      <div className="space-y-1.5 border-t border-subtle pt-3">
        <div className="text-[11px] font-medium text-muted">{t('peerLink.beamRecentTitle')}</div>
        {snapshot.recentBeams.length === 0 ? (
          <div className="py-4 text-center text-[11.5px] text-muted">{t('peerLink.beamEmpty')}</div>
        ) : (
          <div className="max-h-[180px] space-y-1.5 overflow-y-auto">
            {snapshot.recentBeams.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 rounded-skin-sm border border-subtle bg-hover px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <SkinIcon
                      name={
                        item.kind === 'image-png'
                          ? 'file-image'
                          : item.kind === 'file'
                            ? 'file-generic'
                            : 'snippet'
                      }
                      size={14}
                      packId={packId}
                      className="shrink-0 text-accent-alt"
                    />
                    <span className="truncate text-[12px] font-medium text-primary">
                      {item.title}
                    </span>
                    <span className="shrink-0 text-[10px] text-muted">
                      {item.fromName} · {formatBytes(item.byteLen)}
                    </span>
                  </div>
                  {item.savedPath ? (
                    <div className="mt-0.5 truncate font-mono text-[10px] text-muted">
                      {t('peerLink.beamSavedAt', { path: item.savedPath })}
                    </div>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {item.pendingAccept ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void respondBeam(item.id, true)}
                        className="glass-pill cursor-pointer rounded-skin-sm border-strong px-2 py-0.5 text-[11px] font-medium text-primary"
                      >
                        {t('peerLink.beamAcceptBtn')}
                      </button>
                      <button
                        type="button"
                        onClick={() => void respondBeam(item.id, false)}
                        className="glass-pill cursor-pointer rounded-skin-sm px-2 py-0.5 text-[11px] text-muted hover:text-primary"
                      >
                        {t('peerLink.beamDismissBtn')}
                      </button>
                    </>
                  ) : (
                    <>
                      {item.textContent ? (
                        <IconButton
                          label={t('common.copy')}
                          onClick={() => void clipboardWriteText(item.textContent ?? '')}
                        >
                          <SkinIcon name="copy-path" size={14} packId={packId} />
                        </IconButton>
                      ) : null}
                      {item.savedPath ? (
                        <IconButton
                          label={t('common.copy')}
                          onClick={() => void clipboardWriteText(item.savedPath ?? '')}
                        >
                          <SkinIcon name="copy-path" size={14} packId={packId} />
                        </IconButton>
                      ) : null}
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
