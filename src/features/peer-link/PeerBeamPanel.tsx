import { useEffect, useRef, useState } from 'react';

import type {
  PeerBeamItem,
  PeerBeamSendRequest,
  PeerLinkStatusSnapshot,
  TrustedPeerInfo,
} from '@/core/contracts/generated';
import { formatPeerError, peerReasonMessage, useI18n } from '@/core/i18n';
import {
  clipboardWriteText,
  normalizeIpcError,
  peerLinkGetBeamText,
  peerLinkRevealBeam,
  pickLocalUploadFiles,
} from '@/core/ipc';
import {
  getPeerInlineKeycaps,
  getRevealInOsKey,
  getShortcutKeycaps,
  isPeerBeamSendTextKey,
} from '@/core/shortcuts/registry';
import { showToast } from '@/core/toast';
import { abbreviatePath } from '@/core/utils';
import { FileTypeIcon, SkinIcon } from '@/design-system/icons';
import { Badge, IconButton, Keycap, StatusDot } from '@/design-system/primitives';
import { useSkinStore } from '@/skins';
import { formatPeerPlatform } from './KvmDisplayStage';
import { formatRtt, isPeerReachable, peerDotStatus } from './peerHealth';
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

export function resolveBeamTargetSelection(
  currentTargetId: string,
  validPeers: readonly TrustedPeerInfo[],
  hasDraft: boolean,
): string {
  if (currentTargetId) {
    if (validPeers.some((peer) => peer.nodeId === currentTargetId)) {
      return currentTargetId;
    }
    if (hasDraft) {
      return '';
    }
  } else if (hasDraft) {
    return '';
  }
  const preferred = validPeers.find((peer) => isPeerReachable(peer)) ?? validPeers[0];
  return preferred?.nodeId ?? '';
}

export async function submitTextBeamDraft(params: {
  selectedPeer: Pick<TrustedPeerInfo, 'nodeId' | 'displayName'> | undefined;
  draft: string;
  draftVersion: number;
  getCurrentVersion: () => number;
  sendingRef: { current: boolean };
  setSending: (busy: boolean) => void;
  sendBeam: (req: PeerBeamSendRequest, targetName?: string) => Promise<boolean>;
  clearDraft: () => void;
}): Promise<boolean> {
  if (!params.selectedPeer || !params.draft.trim() || params.sendingRef.current) {
    return false;
  }
  params.sendingRef.current = true;
  params.setSending(true);
  try {
    const ok = await params.sendBeam(
      {
        targetNodeId: params.selectedPeer.nodeId,
        text: params.draft,
        filePath: null,
        fromClipboard: false,
        clientBeamId: null,
      },
      params.selectedPeer.displayName,
    );
    if (ok && params.getCurrentVersion() === params.draftVersion) {
      params.clearDraft();
    }
    return ok;
  } finally {
    params.sendingRef.current = false;
    params.setSending(false);
  }
}

export function PeerBeamPanel({ snapshot }: PeerBeamPanelProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const transfers = usePeerLinkStore((s) => s.transfers);
  const dropTargetNodeId = usePeerLinkStore((s) => s.dropTargetNodeId);
  const setActiveTab = usePeerLinkStore((s) => s.setActiveTab);
  const sendBeam = usePeerLinkStore((s) => s.sendBeam);
  const sendFiles = usePeerLinkStore((s) => s.sendFiles);
  const cancelBeam = usePeerLinkStore((s) => s.cancelBeam);
  const respondBeam = usePeerLinkStore((s) => s.respondBeam);

  const validPeers = snapshot.trustedPeers.filter((p) => p.signatureValid);
  const [targetId, setTargetId] = useState<string>(
    (validPeers.find((p) => isPeerReachable(p)) ?? validPeers[0])?.nodeId ?? '',
  );
  const [pickingFiles, setPickingFiles] = useState(false);
  const [textDraft, setTextDraft] = useState('');
  const [sendingText, setSendingText] = useState(false);
  const textDraftRef = useRef('');
  const draftVersionRef = useRef(0);
  const sendingTextRef = useRef(false);
  const [fullTexts, setFullTexts] = useState<Record<string, string>>({});
  const [expandedTexts, setExpandedTexts] = useState<Record<string, boolean>>({});
  const [loadingTexts, setLoadingTexts] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const hasDraft = textDraftRef.current.trim().length > 0;
    const next = resolveBeamTargetSelection(targetId, validPeers, hasDraft);
    if (next !== targetId) {
      setTargetId(next);
    }
  }, [targetId, validPeers]);

  const selectedPeer = validPeers.find((p) => p.nodeId === targetId);
  const revealLabel = t(getRevealInOsKey());
  const sendModKeys = getPeerInlineKeycaps('beamSendText');
  const transferList = Object.values(transfers);
  const isDropOver = Boolean(selectedPeer && dropTargetNodeId === selectedPeer.nodeId);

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
    if (!selectedPeer || pickingFiles) return;
    setPickingFiles(true);
    try {
      const files = await pickLocalUploadFiles(t('peerLink.beamPickFileBtn'));
      if (files.length > 0) {
        await sendFiles(selectedPeer.nodeId, files, selectedPeer.displayName);
      }
    } catch (err: unknown) {
      showToast(formatPeerError(normalizeIpcError(err), t), 'error');
    } finally {
      setPickingFiles(false);
    }
  };

  const handleSendText = async () => {
    await submitTextBeamDraft({
      selectedPeer,
      draft: textDraft,
      draftVersion: draftVersionRef.current,
      getCurrentVersion: () => draftVersionRef.current,
      sendingRef: sendingTextRef,
      setSending: setSendingText,
      sendBeam,
      clearDraft: () => {
        textDraftRef.current = '';
        setTextDraft('');
      },
    });
  };

  const handleToggleFullText = async (item: PeerBeamItem) => {
    if (expandedTexts[item.id]) {
      setExpandedTexts((prev) => ({ ...prev, [item.id]: false }));
      return;
    }
    if (item.id in fullTexts) {
      setExpandedTexts((prev) => ({ ...prev, [item.id]: true }));
      return;
    }
    setLoadingTexts((prev) => ({ ...prev, [item.id]: true }));
    try {
      const full = await peerLinkGetBeamText(item.id);
      setFullTexts((prev) => ({ ...prev, [item.id]: full }));
      setExpandedTexts((prev) => ({ ...prev, [item.id]: true }));
    } catch (err: unknown) {
      showToast(formatPeerError(normalizeIpcError(err), t), 'error');
    } finally {
      setLoadingTexts((prev) => ({ ...prev, [item.id]: false }));
    }
  };

  const handleCopyText = async (item: PeerBeamItem, fallbackText: string) => {
    try {
      let text = fullTexts[item.id] ?? fallbackText;
      if (item.textTruncated && !(item.id in fullTexts)) {
        text = await peerLinkGetBeamText(item.id);
        setFullTexts((prev) => ({ ...prev, [item.id]: text }));
      }
      await clipboardWriteText(text);
      showToast(t('peerLink.beamCopiedTextToast'), 'info');
    } catch (err: unknown) {
      showToast(formatPeerError(normalizeIpcError(err), t), 'error');
    }
  };

  const handleCopyPath = async (path: string) => {
    try {
      await clipboardWriteText(path);
      showToast(t('peerLink.beamCopiedPathToast'), 'info');
    } catch (err: unknown) {
      showToast(formatPeerError(normalizeIpcError(err), t), 'error');
    }
  };

  const handleRevealFile = async (item: PeerBeamItem) => {
    try {
      await peerLinkRevealBeam(item.id);
    } catch (err: unknown) {
      showToast(formatPeerError(normalizeIpcError(err), t), 'error');
    }
  };

  return (
    <div data-peer-drop-node={selectedPeer?.nodeId} className="space-y-4 text-[12px]">
      {isDropOver && selectedPeer ? (
        <div className="skin-card-section flex items-center justify-center border-strong bg-active/35 px-4 py-2.5 text-[12px] font-medium text-accent-alt">
          {t('peerLink.beamDropHint', { name: selectedPeer.displayName })}
        </div>
      ) : null}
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
        <fieldset
          aria-label={t('peerLink.beamTargetLabel')}
          className="flex min-w-0 flex-wrap items-center gap-1.5"
        >
          {validPeers.map((peer) => {
            const active = peer.nodeId === targetId;
            return (
              <button
                key={peer.nodeId}
                type="button"
                aria-pressed={active}
                onClick={() => setTargetId(peer.nodeId)}
                className={[
                  'glass-pill inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-skin-sm px-2.5 text-[11.5px] font-medium transition-colors',
                  active
                    ? 'border-strong bg-active text-primary'
                    : 'text-secondary hover:text-primary',
                ].join(' ')}
              >
                <StatusDot status={peerDotStatus(peer)} label={peer.displayName} />
                <span className="max-w-[160px] truncate">{peer.displayName}</span>
                <span className="font-mono text-[10px] text-muted">
                  {formatPeerPlatform(peer.platform)}
                  {isPeerReachable(peer) && peer.rttMs !== null
                    ? ` · ${formatRtt(peer.rttMs)}`
                    : ''}
                </span>
              </button>
            );
          })}
        </fieldset>
      )}

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <button
          type="button"
          disabled={!selectedPeer || pickingFiles}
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
          disabled={!selectedPeer}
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
          onChange={(e) => {
            const next = e.target.value;
            textDraftRef.current = next;
            draftVersionRef.current += 1;
            setTextDraft(next);
          }}
          onKeyDown={(e) => {
            if (isPeerBeamSendTextKey(e)) {
              e.preventDefault();
              void handleSendText();
            }
          }}
          placeholder={t('peerLink.beamTextPlaceholder')}
          className="w-full resize-none bg-transparent px-3.5 pt-2.5 pb-2 font-mono text-[11.5px] text-primary placeholder:text-muted outline-none"
        />
        <div className="flex items-center justify-end border-t border-subtle/60 bg-sidebar/40 px-3 py-1.5">
          <button
            type="button"
            disabled={!selectedPeer || !textDraft.trim() || sendingText}
            onClick={() => void handleSendText()}
            className="skin-btn-primary inline-flex h-[28px] cursor-pointer items-center gap-2 px-3 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-45"
          >
            <span>{t('peerLink.beamSendTextBtn')}</span>
            <Keycap keys={sendModKeys} />
          </button>
        </div>
      </div>

      {transferList.length > 0 ? (
        <section className="space-y-1.5">
          <div className="flex items-center justify-between px-0.5">
            <h3 className="text-[11px] font-semibold text-muted">
              {t('peerLink.beamTransfersTitle')}
            </h3>
            <Badge mono>{transferList.length}</Badge>
          </div>
          <div className="skin-card-section divide-y divide-subtle/60">
            {transferList.map((tr) => {
              const peerName =
                snapshot.trustedPeers.find((p) => p.nodeId === tr.nodeId)?.displayName ??
                tr.nodeId.slice(0, 8);
              const pct =
                tr.totalBytes > 0
                  ? Math.min(100, Math.round((tr.transferredBytes / tr.totalBytes) * 100))
                  : tr.phase === 'completed'
                    ? 100
                    : 0;
              const fillClass =
                tr.phase === 'failed'
                  ? 'bg-status-deleted'
                  : tr.phase === 'cancelled'
                    ? 'bg-muted'
                    : tr.phase === 'completed'
                      ? 'bg-status-added'
                      : 'bg-accent';
              return (
                <div key={tr.beamId} className="space-y-1.5 px-4 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="max-w-[240px] truncate text-[12px] font-medium text-primary">
                        {tr.title}
                      </span>
                      <span className="truncate text-[10.5px] text-muted">
                        {t(
                          tr.direction === 'outgoing'
                            ? 'peerLink.beamToPeer'
                            : 'peerLink.beamFromPeer',
                          { name: peerName },
                        )}
                      </span>
                      {tr.totalBytes > 0 ? (
                        <Badge mono>
                          {formatBytes(tr.transferredBytes)} / {formatBytes(tr.totalBytes)} · {pct}%
                        </Badge>
                      ) : null}
                    </div>
                    <div className="shrink-0">
                      {tr.phase === 'transferring' ? (
                        <button
                          type="button"
                          onClick={() => void cancelBeam(tr.beamId)}
                          className="glass-pill h-[22px] cursor-pointer rounded-skin-sm px-2 text-[10.5px] text-muted hover:border-strong hover:text-status-deleted"
                        >
                          {t('peerLink.beamCancelBtn')}
                        </button>
                      ) : tr.phase === 'completed' ? (
                        <Badge tone="added">{t('peerLink.beamCompletedLabel')}</Badge>
                      ) : tr.phase === 'cancelled' ? (
                        <Badge tone="neutral">{t('peerLink.beamCancelledLabel')}</Badge>
                      ) : (
                        <Badge tone="deleted">
                          {peerReasonMessage(tr.errorReason, t) ?? t('peerLink.errorGeneric')}
                        </Badge>
                      )}
                    </div>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface">
                    <div
                      className={`h-full rounded-full transition-[width] duration-150 ${fillClass}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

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
              const isExpanded = Boolean(expandedTexts[item.id]);
              const isLoadingText = Boolean(loadingTexts[item.id]);
              const displayText = isExpanded ? (fullTexts[item.id] ?? textBody) : textBody;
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
                          {item.textTruncated ? (
                            <button
                              type="button"
                              disabled={isLoadingText}
                              onClick={() => void handleToggleFullText(item)}
                              className="glass-pill inline-flex h-[24px] cursor-pointer items-center rounded-skin-sm px-2.5 text-[11px] font-medium text-secondary transition-colors hover:border-strong hover:text-primary disabled:opacity-45"
                            >
                              {t(
                                isExpanded
                                  ? 'peerLink.beamCollapseBtn'
                                  : 'peerLink.beamViewFullBtn',
                              )}
                            </button>
                          ) : null}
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
                              onClick={() => void handleCopyText(item, textBody)}
                              className="glass-pill inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-skin-sm px-2.5 text-[11px] font-medium text-secondary transition-colors hover:border-strong hover:text-primary"
                            >
                              <SkinIcon name="copy-path" size={14} packId={packId} />
                              <span>{t('winMenu.copy')}</span>
                            </button>
                          )}
                        </div>
                      </div>
                      <pre
                        className={[
                          'rounded-skin-sm bg-terminal/65 px-3 py-2 font-mono text-[11.5px] whitespace-pre-wrap break-all text-primary',
                          isExpanded
                            ? 'max-h-[240px] overflow-y-auto'
                            : 'line-clamp-3 overflow-hidden',
                        ].join(' ')}
                      >
                        {displayText}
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
