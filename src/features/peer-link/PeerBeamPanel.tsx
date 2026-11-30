import { useEffect, useState } from 'react';

import type { PeerBeamItem, PeerLinkStatusSnapshot } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import {
  clipboardWriteText,
  normalizeIpcError,
  peerLinkRevealBeam,
  pickLocalUploadFiles,
} from '@/core/ipc';
import { getRevealInOsKey, getShortcutKeycaps, isMacPlatform } from '@/core/shortcuts/registry';
import { showToast } from '@/core/toast';
import { abbreviatePath } from '@/core/utils';
import { FileTypeIcon, SkinIcon } from '@/design-system/icons';
import { Badge, IconButton, Keycap, StatusDot } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { formatPeerPlatform } from './KvmDisplayStage';
import { usePeerLinkStore } from './store';

export interface PeerBeamPanelProps {
  snapshot: PeerLinkStatusSnapshot;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatBeamTime(ms: number): string {
  if (!ms || Number.isNaN(ms)) return '';
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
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
  const revealLabel = t(getRevealInOsKey());
  const sendModKeys = [isMacPlatform() ? 'Cmd' : 'Ctrl', 'Enter'];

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

  const handleCopyText = async (text: string) => {
    await clipboardWriteText(text);
    showToast(t('peerLink.beamCopiedTextToast'), 'info');
  };

  const handleCopyPath = async (path: string) => {
    await clipboardWriteText(path);
    showToast(t('peerLink.beamCopiedPathToast'), 'info');
  };

  const handleRevealFile = async (item: PeerBeamItem) => {
    try {
      await peerLinkRevealBeam(item.id);
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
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
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
          <span className="text-[11px] font-semibold text-muted">
            {t('peerLink.beamTargetLabel')}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {validPeers.map((peer) => {
              const active = peer.nodeId === targetId;
              return (
                <button
                  key={peer.nodeId}
                  type="button"
                  onClick={() => setTargetId(peer.nodeId)}
                  className={[
                    'glass-pill inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-skin-sm px-2.5 text-[11.5px] font-medium transition-colors',
                    active
                      ? 'border-strong bg-active text-primary'
                      : 'text-secondary hover:text-primary',
                  ].join(' ')}
                >
                  <StatusDot
                    status={peer.connected ? 'running' : 'idle'}
                    label={peer.displayName}
                  />
                  <span className="max-w-[160px] truncate">{peer.displayName}</span>
                  <span className="font-mono text-[10px] text-muted">
                    {formatPeerPlatform(peer.platform)}
                    {peer.connected && peer.rttMs !== null ? ` · ${peer.rttMs}ms` : ''}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <button
          type="button"
          disabled={!selectedPeer || busy}
          onClick={() => void handlePickFiles()}
          className="skin-card-section group flex cursor-pointer items-center gap-3 px-3.5 py-3 text-left transition-colors hover:border-strong hover:bg-hover/45 disabled:cursor-not-allowed disabled:opacity-45"
        >
          <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-skin-md bg-active/80 text-accent-alt">
            <SkinIcon name="folder-open" size={18} packId={packId} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[12.5px] font-semibold text-primary">
              {t('peerLink.beamPickFileCardTitle')}
            </span>
            <span className="mt-0.5 block truncate text-[11px] text-muted">
              {t('peerLink.beamPickFileCardDesc')}
            </span>
          </span>
        </button>

        <button
          type="button"
          disabled={!selectedPeer || busy}
          onClick={() => void handleSendClipboard()}
          className="skin-card-section group flex cursor-pointer items-center gap-3 px-3.5 py-3 text-left transition-colors hover:border-strong hover:bg-hover/45 disabled:cursor-not-allowed disabled:opacity-45"
        >
          <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-skin-md bg-active/80 text-accent-alt">
            <SkinIcon name="peer-beam" size={18} packId={packId} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center justify-between gap-1.5">
              <span className="truncate text-[12.5px] font-semibold text-primary">
                {t('peerLink.beamSendClipboardCardTitle')}
              </span>
              <Keycap keys={getShortcutKeycaps('workspace.peerBeam')} />
            </span>
            <span className="mt-0.5 block truncate text-[11px] text-muted">
              {t('peerLink.beamSendClipboardCardDesc')}
            </span>
          </span>
        </button>
      </div>

      <div className="skin-card-section overflow-hidden">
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
          className="w-full resize-none bg-transparent px-3.5 pt-2.5 pb-2 font-mono text-[11.5px] text-primary placeholder:text-muted outline-none"
        />
        <div className="flex items-center justify-between border-t border-subtle/60 bg-sidebar/40 px-3 py-1.5">
          <Keycap keys={sendModKeys} />
          <button
            type="button"
            disabled={!selectedPeer || !textDraft.trim() || busy}
            onClick={() => void handleSendText()}
            className="skin-btn-primary inline-flex h-[26px] cursor-pointer items-center gap-1.5 px-3 text-[11px] font-medium disabled:opacity-45"
          >
            <span>{t('peerLink.beamSendTextBtn')}</span>
          </button>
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
          <div className="skin-card-section px-4 py-4 text-center text-[11.5px] text-muted">
            {t('peerLink.beamEmpty')}
          </div>
        ) : (
          <div className="skin-card-section divide-y divide-subtle/60">
            {snapshot.recentBeams.map((item) => {
              const isTextItem = item.kind === 'text';
              const clock = formatBeamTime(item.createdAtMs);
              const textBody = item.textContent ?? item.title;
              return (
                <div key={item.id} className="px-4 py-3">
                  {isTextItem ? (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <SkinIcon
                            name="snippet"
                            size={14}
                            packId={packId}
                            className="shrink-0 text-accent-alt"
                          />
                          <span className="truncate text-[11px] font-medium text-secondary">
                            {t('peerLink.beamFromPeer', { name: item.fromName })}
                            {clock ? ` · ${clock}` : ''}
                          </span>
                          <Badge mono>{formatBytes(item.byteLen)}</Badge>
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
                            <button
                              type="button"
                              onClick={() => void handleCopyText(textBody)}
                              className="glass-pill inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-skin-sm px-2.5 text-[11px] font-medium text-secondary transition-colors hover:border-strong hover:text-primary"
                            >
                              <SkinIcon name="copy-path" size={14} packId={packId} />
                              <span>{t('winMenu.copy')}</span>
                            </button>
                          )}
                        </div>
                      </div>
                      <pre className="line-clamp-3 overflow-hidden rounded-skin-sm bg-terminal/65 px-3 py-2 font-mono text-[11.5px] whitespace-pre-wrap break-all text-primary">
                        {textBody}
                      </pre>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 flex-1 items-start gap-2.5">
                        <span className="mt-0.5 flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-skin-sm bg-surface/85">
                          <FileTypeIcon fileName={item.title} size={16} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="max-w-[260px] truncate text-[12.5px] font-medium text-primary">
                              {item.title}
                            </span>
                            <Badge mono>{formatBytes(item.byteLen)}</Badge>
                            <span className="text-[10.5px] text-muted">
                              {t('peerLink.beamFromPeer', { name: item.fromName })}
                              {clock ? ` · ${clock}` : ''}
                            </span>
                          </div>
                          {item.savedPath ? (
                            <div
                              data-tooltip={item.savedPath}
                              className="mt-0.5 truncate font-mono text-[10.5px] text-muted"
                            >
                              {abbreviatePath(item.savedPath)}
                            </div>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {item.pendingAccept ? (
                          <>
                            <button
                              type="button"
                              onClick={() => void respondBeam(item.id, true)}
                              className="glass-pill h-[26px] cursor-pointer rounded-skin-sm border-strong px-2.5 text-[11px] font-medium text-primary"
                            >
                              {t('peerLink.beamAcceptFileBtn')}
                            </button>
                            <button
                              type="button"
                              onClick={() => void respondBeam(item.id, false)}
                              className="glass-pill h-[26px] cursor-pointer rounded-skin-sm px-2 text-[11px] text-muted hover:text-primary"
                            >
                              {t('peerLink.beamDismissBtn')}
                            </button>
                          </>
                        ) : item.savedPath ? (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleRevealFile(item)}
                              className="glass-pill inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-skin-sm px-2.5 text-[11px] font-medium text-secondary transition-colors hover:border-strong hover:text-primary"
                            >
                              <SkinIcon name="reveal-os" size={14} packId={packId} />
                              <span>{revealLabel}</span>
                            </button>
                            <IconButton
                              label={t('peerLink.beamCopyPathAria')}
                              onClick={() => void handleCopyPath(item.savedPath ?? '')}
                            >
                              <SkinIcon name="copy-path" size={14} packId={packId} />
                            </IconButton>
                          </>
                        ) : null}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
