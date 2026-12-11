//! Pure link-health rules: KVM RTT hysteresis, ping failure budget, duplicate-connection
//! arbitration, dial backoff and the user-facing connection state.

use std::time::{Duration, Instant};

use crate::contracts::PeerConnectionState;

/// KVM becomes available once the smoothed RTT drops below this.
pub(crate) const KVM_ENTER_RTT_MS: u32 = 50;
/// KVM is withdrawn only after `KVM_EXIT_STREAK` consecutive samples above this.
pub(crate) const KVM_EXIT_RTT_MS: u32 = 120;
/// High-latency / VPN compatibility thresholds when enabled by the user.
pub(crate) const KVM_HIGH_LATENCY_ENTER_RTT_MS: u32 = 120;
pub(crate) const KVM_HIGH_LATENCY_EXIT_RTT_MS: u32 = 250;
pub(crate) const KVM_EXIT_STREAK: u8 = 3;
/// Consecutive application ping failures before the session is torn down.
pub(crate) const PING_FAILURE_LIMIT: u8 = 3;
/// Close code for the losing side of a duplicate connection. Peers must not treat it as offline.
pub(crate) const CLOSE_DUPLICATE: u32 = 0x4450;
/// Close code for a connection found dead after sleep/network change.
pub(crate) const CLOSE_STALE: u32 = 0x5354;
/// Close code after `PING_FAILURE_LIMIT` consecutive ping failures.
pub(crate) const CLOSE_PING_TIMEOUT: u32 = 0x5054;

const BACKOFF_BASE_MS: u64 = 1_000;
const BACKOFF_MAX_MS: u64 = 30_000;
/// The node with the larger id waits this long so the smaller id's dial normally wins.
pub(crate) const PASSIVE_GRACE: Duration = Duration::from_secs(4);
/// A lost peer is shown as reconnecting for this long before falling back to offline.
const RECONNECT_WINDOW: Duration = Duration::from_secs(30);

/// Converts a smoothed RTT to the wire/UI value: whole milliseconds, floored.
/// `0` means "less than 1 ms"; the UI renders it as `<1ms`.
pub(crate) fn duration_to_rtt_ms(rtt: Duration) -> u32 {
    u32::try_from(rtt.as_millis()).unwrap_or(u32::MAX)
}

/// RTT gate for KVM with hysteresis. Never withdraws while KVM is active with the peer.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct KvmHysteresis {
    eligible: bool,
    bad_streak: u8,
}

impl KvmHysteresis {
    pub(crate) const fn eligible(self) -> bool {
        self.eligible
    }

    /// Feeds one smoothed RTT sample; returns `true` when eligibility flipped.
    #[allow(dead_code)]
    pub(crate) fn observe(&mut self, rtt_ms: u32, kvm_active: bool) -> bool {
        self.observe_with_mode(rtt_ms, kvm_active, false)
    }

    /// Feeds one smoothed RTT sample under normal or high-latency VPN thresholds.
    pub(crate) fn observe_with_mode(
        &mut self,
        rtt_ms: u32,
        kvm_active: bool,
        high_latency_mode: bool,
    ) -> bool {
        let enter_ms = if high_latency_mode {
            KVM_HIGH_LATENCY_ENTER_RTT_MS
        } else {
            KVM_ENTER_RTT_MS
        };
        let exit_ms = if high_latency_mode {
            KVM_HIGH_LATENCY_EXIT_RTT_MS
        } else {
            KVM_EXIT_RTT_MS
        };
        if rtt_ms < enter_ms {
            self.bad_streak = 0;
            let flipped = !self.eligible;
            self.eligible = true;
            return flipped;
        }
        if !self.eligible {
            return false;
        }
        if rtt_ms > exit_ms {
            self.bad_streak = self.bad_streak.saturating_add(1);
        } else {
            self.bad_streak = 0;
        }
        if self.bad_streak >= KVM_EXIT_STREAK && !kvm_active {
            self.eligible = false;
            self.bad_streak = 0;
            return true;
        }
        false
    }
}

/// Counts consecutive ping failures; any success clears the budget.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct PingBudget {
    failures: u8,
}

impl PingBudget {
    /// Returns `true` when the session should be closed.
    pub(crate) fn record(&mut self, ok: bool) -> bool {
        if ok {
            self.failures = 0;
            return false;
        }
        self.failures = self.failures.saturating_add(1);
        self.failures >= PING_FAILURE_LIMIT
    }
}

/// Only the lexicographically smaller node id dials eagerly.
pub(crate) fn is_preferred_dialer(local: &str, peer: &str) -> bool {
    local < peer
}

/// Whether a newly established connection replaces the existing one for the same peer.
/// The connection initiated by the smaller node id wins; same initiator means newer wins.
pub(crate) fn new_connection_wins(
    local: &str,
    peer: &str,
    existing_outbound: bool,
    existing_alive: bool,
    new_outbound: bool,
) -> bool {
    if !existing_alive {
        return true;
    }
    let preferred_outbound = is_preferred_dialer(local, peer);
    let existing_preferred = existing_outbound == preferred_outbound;
    let new_preferred = new_outbound == preferred_outbound;
    new_preferred || !existing_preferred
}

/// Exponential dial backoff: 1s, 2s, 4s … capped at 30s. Passive dialers never go below the grace.
pub(crate) fn backoff_delay(failures: u32, passive: bool) -> Duration {
    let active = if failures == 0 {
        Duration::ZERO
    } else {
        let shift = (failures - 1).min(5);
        Duration::from_millis((BACKOFF_BASE_MS << shift).min(BACKOFF_MAX_MS))
    };
    if passive {
        active.max(PASSIVE_GRACE)
    } else {
        active
    }
}

/// Per-peer dial bookkeeping for the auto-reconnect loop.
#[derive(Debug, Clone, Default)]
pub(crate) struct DialState {
    pub(crate) in_flight: bool,
    failures: u32,
    next_at: Option<Instant>,
    lost_at: Option<Instant>,
}

impl DialState {
    pub(crate) fn ready(&self, now: Instant) -> bool {
        !self.in_flight && self.next_at.is_none_or(|at| now >= at)
    }

    pub(crate) fn on_failure(&mut self, now: Instant, passive: bool) {
        self.in_flight = false;
        self.failures = self.failures.saturating_add(1);
        self.next_at = Some(now + backoff_delay(self.failures, passive));
    }

    pub(crate) fn on_success(&mut self) {
        self.in_flight = false;
        self.failures = 0;
        self.next_at = None;
        self.lost_at = None;
    }

    /// Clears backoff so the next tick dials immediately (wake, network change, fresh beacon).
    pub(crate) fn reset(&mut self) {
        self.failures = 0;
        self.next_at = None;
    }

    /// A live session ended. Passive dialers give the preferred side a head start.
    pub(crate) fn on_lost(&mut self, now: Instant, passive: bool) {
        self.failures = 0;
        self.lost_at = Some(now);
        self.next_at = passive.then(|| now + PASSIVE_GRACE);
    }

    /// Defers the next dial after a duplicate connection closed in favor of the peer's link.
    pub(crate) fn defer_passive(&mut self, now: Instant) {
        self.in_flight = false;
        self.failures = 0;
        self.lost_at = None;
        self.next_at = Some(now + PASSIVE_GRACE);
    }

    fn recently_lost(&self, now: Instant) -> bool {
        self.lost_at
            .is_some_and(|at| now.saturating_duration_since(at) < RECONNECT_WINDOW)
    }
}

/// Live link facts used to derive the UI state.
#[derive(Debug, Clone, Copy)]
pub(crate) struct LiveLinkFacts {
    pub(crate) has_rtt: bool,
    pub(crate) kvm_eligible: bool,
}

pub(crate) fn derive_connection_state(
    live: Option<LiveLinkFacts>,
    dial: Option<&DialState>,
    now: Instant,
) -> PeerConnectionState {
    if let Some(facts) = live {
        return if !facts.has_rtt {
            PeerConnectionState::Connecting
        } else if facts.kvm_eligible {
            PeerConnectionState::Live
        } else {
            PeerConnectionState::Degraded
        };
    }
    match dial {
        Some(d) if d.recently_lost(now) => PeerConnectionState::Reconnecting,
        Some(d) if d.in_flight => PeerConnectionState::Connecting,
        _ => PeerConnectionState::Offline,
    }
}

#[cfg(test)]
#[path = "link_health_tests.rs"]
mod tests;
