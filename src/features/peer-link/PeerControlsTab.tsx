import type { KvmCorner, PeerLinkStatusSnapshot } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { getPeerInlineKeycaps, getShortcutKeycaps } from '@/core/shortcuts/registry';
import { Badge, Keycap, SegmentedControl, StatusDot, Switch } from '@/design-system/primitives';
import { captureIssueLabel } from './peerHealth';
import { usePeerLinkStore } from './store';

export interface PeerControlsTabProps {
  snapshot: PeerLinkStatusSnapshot;
}

const CORNERS: ReadonlyArray<KvmCorner> = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];

type DwellPreset = '0' | '40' | '70' | '120';
type ScrollScalePreset = '50' | '100' | '150' | '200';

const DWELL_VALUES: ReadonlyArray<number> = [0, 40, 70, 120];
const SCALE_VALUES: ReadonlyArray<number> = [50, 100, 150, 200];

function nearestPreset(target: number, candidates: ReadonlyArray<number>): string {
  let best = candidates[0] ?? 0;
  let bestDiff = Math.abs(target - best);
  for (const candidate of candidates) {
    const diff = Math.abs(target - candidate);
    if (diff < bestDiff) {
      best = candidate;
      bestDiff = diff;
    }
  }
  return String(best);
}

export function PeerControlsTab({ snapshot }: PeerControlsTabProps) {
  const { t } = useI18n();
  const busy = usePeerLinkStore((s) => s.busy);
  const toggleKvmLock = usePeerLinkStore((s) => s.toggleKvmLock);
  const setProtectedCorner = usePeerLinkStore((s) => s.setProtectedCorner);
  const updateKvmPrefs = usePeerLinkStore((s) => s.updateKvmPrefs);
  const checkAccessibility = usePeerLinkStore((s) => s.checkAccessibility);
  const openInputMonitoringSettings = usePeerLinkStore((s) => s.openInputMonitoringSettings);
  const waitingForAccessibility = usePeerLinkStore((s) => s.waitingForAccessibility);
  const requestedAccessibility = usePeerLinkStore((s) => s.requestedAccessibility);
  const checkingAccessibility = usePeerLinkStore((s) => s.checkingAccessibility);

  const { kvm } = snapshot;
  const activeDwell = nearestPreset(kvm.edgeDwellMs, DWELL_VALUES) as DwellPreset;
  const activeScale = nearestPreset(kvm.scrollScalePercent, SCALE_VALUES) as ScrollScalePreset;
  const accessReady = kvm.accessibilityGranted && kvm.postEventGranted;
  const inputMonitoringOk = kvm.listenEventGranted;
  const hasReachableTrustedPeer = snapshot.trustedPeers.some(
    (p) =>
      p.signatureValid &&
      (p.connected || p.connectionState === 'live' || p.connectionState === 'degraded'),
  );
  const showTransportBadge = snapshot.enabled && kvm.supported && hasReachableTrustedPeer;

  return (
    <div className="space-y-4 text-[12px]">
      {kvm.supported ? (
        <>
          <fieldset
            className="skin-card-section min-w-0 px-4 py-3.5 text-[12px]"
            aria-label={t('peerLink.protectedCorners')}
          >
            <div className="text-[11.5px] font-medium text-secondary">
              {t('peerLink.protectedCorners')}
            </div>
            <div className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2.5">
              {CORNERS.map((corner) => (
                <div
                  key={corner}
                  className="flex items-center justify-between gap-2 text-secondary"
                >
                  <span>{t(`peerLink.corner.${corner}`)}</span>
                  <Switch
                    label={t(`peerLink.corner.${corner}`)}
                    checked={kvm.protectedCorners.includes(corner)}
                    onCheckedChange={(enabled) => void setProtectedCorner(corner, enabled)}
                  />
                </div>
              ))}
            </div>
          </fieldset>

          <section className="skin-card-section space-y-3 px-4 py-3.5 text-[12px]">
            <div className="text-[11.5px] font-medium text-secondary">
              {t('peerLink.controlsBehaviorTitle')}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-secondary">{t('peerLink.controlsEdgeDwellLabel')}</span>
              <SegmentedControl<DwellPreset>
                size="xs"
                value={activeDwell}
                options={[
                  { id: '0', label: t('peerLink.controlsEdgeDwellInstant') },
                  { id: '40', label: '40ms' },
                  { id: '70', label: '70ms' },
                  { id: '120', label: '120ms' },
                ]}
                onChange={(val) => void updateKvmPrefs({ edgeDwellMs: Number(val) })}
              />
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-subtle/50 pt-3">
              <div className="flex min-w-0 items-center gap-2 text-secondary">
                <span>{t('peerLink.kvmLockCursorBtn')}</span>
                <Keycap keys={getShortcutKeycaps('workspace.kvmLockCursor')} />
              </div>
              <Switch
                checked={kvm.cursorLocked}
                disabled={busy || !kvm.enabled}
                label={t('peerLink.kvmLockCursorBtn')}
                onCheckedChange={() => void toggleKvmLock()}
              />
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-subtle/50 pt-3">
              <span className="text-secondary">{t('peerLink.controlsHighLatencyLabel')}</span>
              <Switch
                checked={kvm.highLatencyMode}
                label={t('peerLink.controlsHighLatencyLabel')}
                onCheckedChange={(highLatencyMode) => void updateKvmPrefs({ highLatencyMode })}
              />
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-subtle/50 pt-3">
              <span className="text-secondary">{t('peerLink.controlsScrollReverseLabel')}</span>
              <Switch
                checked={kvm.scrollReverse}
                label={t('peerLink.controlsScrollReverseLabel')}
                onCheckedChange={(scrollReverse) => void updateKvmPrefs({ scrollReverse })}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-subtle/50 pt-3">
              <span className="text-secondary">{t('peerLink.controlsScrollScaleLabel')}</span>
              <SegmentedControl<ScrollScalePreset>
                size="xs"
                value={activeScale}
                options={[
                  { id: '50', label: '50%' },
                  { id: '100', label: '100%' },
                  { id: '150', label: '150%' },
                  { id: '200', label: '200%' },
                ]}
                onChange={(val) => void updateKvmPrefs({ scrollScalePercent: Number(val) })}
              />
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-subtle/50 pt-3">
              <span className="text-secondary">{t('peerLink.kvmEscapeHint')}</span>
              <Keycap keys={getPeerInlineKeycaps('kvmEscapeChord')} />
            </div>
          </section>

          <section className="skin-card-section space-y-3 px-4 py-3.5 text-[12px]">
            <div className="text-[11.5px] font-medium text-secondary">
              {t('peerLink.controlsClipboardTitle')}
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-secondary">{t('peerLink.controlsAutoClipboardLabel')}</span>
              <Switch
                checked={kvm.autoClipboardSync}
                label={t('peerLink.controlsAutoClipboardLabel')}
                onCheckedChange={(autoClipboardSync) => void updateKvmPrefs({ autoClipboardSync })}
              />
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-subtle/50 pt-3">
              <span className="text-secondary">{t('peerLink.controlsClipboardImageLabel')}</span>
              <Switch
                checked={kvm.clipboardIncludeImage}
                disabled={!kvm.autoClipboardSync}
                label={t('peerLink.controlsClipboardImageLabel')}
                onCheckedChange={(clipboardIncludeImage) =>
                  void updateKvmPrefs({ clipboardIncludeImage })
                }
              />
            </div>
          </section>
        </>
      ) : (
        <section className="skin-card-section px-4 py-3.5 text-[12px] text-muted">
          {t('peerLink.controlsUnsupported')}
        </section>
      )}

      <section className="skin-card-section space-y-2.5 px-4 py-3.5 text-[12px]">
        <div className="text-[11.5px] font-medium text-secondary">
          {snapshot.platform === 'macos'
            ? t('peerLink.controlsPermissionTitle')
            : t('peerLink.controlsDiagTitle')}
        </div>
        {snapshot.platform === 'macos' ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2 text-secondary">
                <StatusDot
                  status={accessReady ? 'running' : 'waiting'}
                  label={t('peerLink.controlsPermissionTitle')}
                />
                <span>
                  {t(
                    accessReady
                      ? 'peerLink.kvmAccessGranted'
                      : waitingForAccessibility
                        ? 'peerLink.kvmAccessPending'
                        : 'peerLink.kvmAccessMissing',
                  )}
                </span>
              </div>
              {!accessReady ? (
                <button
                  type="button"
                  disabled={checkingAccessibility}
                  onClick={() =>
                    void checkAccessibility(true, !kvm.postEventGranted || requestedAccessibility)
                  }
                  className="skin-btn-primary h-[26px] shrink-0 cursor-pointer px-3 text-[11px] font-medium disabled:opacity-45"
                >
                  {t(
                    requestedAccessibility || !kvm.postEventGranted
                      ? 'peerLink.kvmOpenSettings'
                      : 'peerLink.kvmGrantAccessBtn',
                  )}
                </button>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-subtle/50 pt-2.5">
              <div className="flex min-w-0 items-center gap-2 text-secondary">
                <StatusDot
                  status={inputMonitoringOk ? 'running' : 'waiting'}
                  label={t('peerLink.controlsPermissionTitle')}
                />
                <span>
                  {t(
                    inputMonitoringOk
                      ? 'peerLink.kvmInputMonitoringGranted'
                      : 'peerLink.kvmInputMonitoringMissing',
                  )}
                </span>
              </div>
              {!inputMonitoringOk ? (
                <button
                  type="button"
                  onClick={() => void openInputMonitoringSettings()}
                  className="skin-btn-primary h-[26px] shrink-0 cursor-pointer px-3 text-[11px] font-medium"
                >
                  {t('peerLink.kvmOpenInputMonitoringBtn')}
                </button>
              ) : null}
            </div>
          </>
        ) : null}
        <div
          className={`flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted ${
            snapshot.platform === 'macos' ? 'border-t border-subtle/50 pt-2.5' : ''
          }`}
        >
          <div className="flex items-center gap-2">
            <span>{t('peerLink.controlsBackendLabel')}:</span>
            <Badge tone="neutral">{kvm.backendKind}</Badge>
          </div>
          {showTransportBadge ? (
            <Badge tone={kvm.datagramFallbackActive ? 'modified' : 'added'}>
              {t(
                kvm.datagramFallbackActive
                  ? 'peerLink.controlsDatagramFallback'
                  : 'peerLink.controlsDatagramOk',
              )}
            </Badge>
          ) : null}
        </div>
        {kvm.captureIssue ? (
          <div className="border-t border-subtle/50 pt-2.5 text-[11px] text-status-modified">
            {captureIssueLabel(kvm.captureIssue, t)}
          </div>
        ) : null}
      </section>
    </div>
  );
}
