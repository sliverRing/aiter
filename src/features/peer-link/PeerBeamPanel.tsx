import { useEffect, useState } from 'react';

import type { PeerLinkStatusSnapshot } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { clipboardWriteText, pickLocalUploadFiles } from '@/core/ipc';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { SkinIcon } from '@/design-system/icons';
import { Badge, IconButton, Keycap, Select, type SelectOption } from '@/design-system/primitives';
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
  const setActiveTab = usePeerLinkStore((s) => s.setActiveTab);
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
  const peerOptions: ReadonlyArray<SelectOption<string>> = validPeers.map((p) => ({
    value: p.nodeId,
    label: `${p.displayName} (${p.connected ? (p.rttMs === null ? '—' : `${p.rttMs}ms`) : t('peerLink.statusOffline')})`,
  }));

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
    <div className="space-y-4 text-[12px]">
      {validPeers.length === 0 ? (
        <div className="skin-card-section flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <SkinIcon
              name="peer-beam"
              size={16}
              packId={packId}
              className="shrink-0 text-accent-alt"
            />
            <span className="text-[11.5px] text-secondary">{t('peerLink.beamNoPeerHint')}</span>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('devices')}
            className="skin-btn-primary h-[26px] shrink-0 cursor-pointer px-3 text-[11px] font-medium"
          >
            {t('peerLink.kvmGoPairBtn')}
          </button>
        </div>
      ) : null}

      <div className="skin-card-section space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="shrink-0 text-[11.5px] font-medium text-secondary">
            {t('peerLink.beamTargetLabel')}
          </span>
          <Select
            value={targetId}
            options={peerOptions}
            placeholder={t('peerLink.trustedEmpty')}
            disabled={validPeers.length === 0}
            ariaLabel={t('peerLink.beamTargetLabel')}
            onChange={setTargetId}
            className="min-w-[180px] flex-1"
          />
          <button
            type="button"
            disabled={!selectedPeer || busy}
            onClick={() => void handleSendClipboard()}
            className="skin-btn-primary inline-flex h-[30px] cursor-pointer items-center gap-1.5 px-3 text-[11.5px] font-medium disabled:opacity-45"
          >
            <SkinIcon name="peer-beam" size={14} packId={packId} />
            <span>{t('peerLink.beamSendClipboardBtn')}</span>
            <Keycap keys={getShortcutKeycaps('workspace.peerBeam')} />
          </button>
          <button
            type="button"
            disabled={!selectedPeer || busy}
            onClick={() => void handlePickFiles()}
            className="skin-btn-secondary inline-flex h-[30px] cursor-pointer items-center gap-1.5 px-3 text-[11.5px] font-medium disabled:opacity-45"
          >
            <SkinIcon name="file-generic" size={14} packId={packId} />
            <span>{t('peerLink.beamPickFileBtn')}</span>
          </button>
        </div>

        <div className="space-y-2 border-t border-subtle/60 pt-3">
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
          <div className="flex items-center justify-end">
            <button
              type="button"
              disabled={!selectedPeer || !textDraft.trim() || busy}
              onClick={() => void handleSendText()}
              className="skin-btn-secondary inline-flex h-[28px] cursor-pointer items-center gap-1.5 px-3.5 text-[11.5px] font-medium disabled:opacity-45"
            >
              <span>{t('peerLink.beamSendTextBtn')}</span>
            </button>
          </div>
        </div>
      </div>

      <section className="space-y-1.5">
        <div className="flex items-center justify-between px-0.5">
          <h3 className="text-[11px] font-semibold text-muted">{t('peerLink.beamRecentTitle')}</h3>
          {snapshot.recentBeams.length > 0 ? (
            <Badge mono>{snapshot.recentBeams.length}</Badge>
          ) : null}
        </div>
        {snapshot.recentBeams.length === 0 ? (
          <div className="skin-card-section px-4 py-3 text-[11.5px] text-muted">
            {t('peerLink.beamEmpty')}
          </div>
        ) : (
          <div className="skin-card-section divide-y divide-subtle/60">
            {snapshot.recentBeams.map((item) => (
              <div key={item.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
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
                    <Badge mono>{formatBytes(item.byteLen)}</Badge>
                    <span className="shrink-0 text-[10.5px] text-muted">{item.fromName}</span>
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
                        className="glass-pill h-[24px] cursor-pointer rounded-skin-sm border-strong px-2.5 text-[11px] font-medium text-primary"
                      >
                        {t('peerLink.beamAcceptBtn')}
                      </button>
                      <button
                        type="button"
                        onClick={() => void respondBeam(item.id, false)}
                        className="glass-pill h-[24px] cursor-pointer rounded-skin-sm px-2 text-[11px] text-muted hover:text-primary"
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
      </section>
    </div>
  );
}
