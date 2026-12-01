use std::time::{Duration, Instant};

use crate::contracts::PeerConnectionState;

use super::*;

#[test]
fn hysteresis_enters_below_50_and_survives_single_spikes() {
    let mut h = KvmHysteresis::default();
    assert!(!h.eligible());
    assert!(!h.observe(80, false), "80ms never enables KVM");
    assert!(h.observe(12, false));
    assert!(h.eligible());
    // A 200ms spike, then two more, interrupted by a normal sample: still eligible.
    assert!(!h.observe(200, false));
    assert!(!h.observe(180, false));
    assert!(!h.observe(30, false));
    assert!(!h.observe(150, false));
    assert!(!h.observe(150, false));
    assert!(h.eligible());
    // 50..=120 is the dead band: neither enters nor counts as bad.
    assert!(!h.observe(90, false));
    assert!(h.eligible());
}

#[test]
fn hysteresis_exits_after_three_bad_samples_but_not_while_controlling() {
    let mut h = KvmHysteresis::default();
    h.observe(5, false);
    assert!(!h.observe(130, true));
    assert!(!h.observe(130, true));
    assert!(!h.observe(130, true));
    assert!(
        !h.observe(400, true),
        "never withdraw during an active KVM session"
    );
    assert!(h.eligible());
    assert!(h.observe(400, false), "withdraw once the session ended");
    assert!(!h.eligible());
    assert!(!h.observe(60, false), "re-entry still requires < 50ms");
    assert!(h.observe(49, false));
}

#[test]
fn ping_budget_needs_three_consecutive_failures() {
    let mut b = PingBudget::default();
    assert!(!b.record(false));
    assert!(!b.record(false));
    assert!(!b.record(true));
    assert!(!b.record(false));
    assert!(!b.record(false));
    assert!(b.record(false));
}

#[test]
fn duplicate_arbitration_is_symmetric_and_deterministic() {
    let (a, b) = ("aaaa", "bbbb");
    // A dialed (outbound on A, inbound on B) vs B dialed (inbound on A, outbound on B).
    // On A: existing = own dial, new = B's dial -> keep existing.
    assert!(!new_connection_wins(a, b, true, true, false));
    // On A: existing = B's dial, new = own dial -> replace.
    assert!(new_connection_wins(a, b, false, true, true));
    // On B: existing = own dial, new = A's dial -> replace.
    assert!(new_connection_wins(b, a, true, true, false));
    // On B: existing = A's dial, new = own dial -> keep existing.
    assert!(!new_connection_wins(b, a, false, true, true));
    // Same initiator: newer wins (old one is presumed stale).
    assert!(new_connection_wins(a, b, true, true, true));
    assert!(new_connection_wins(b, a, false, true, false));
    // A dead existing connection always loses.
    assert!(new_connection_wins(a, b, true, false, false));
    assert!(is_preferred_dialer(a, b));
    assert!(!is_preferred_dialer(b, a));
}

#[test]
fn backoff_doubles_to_thirty_seconds_and_passive_waits_for_grace() {
    assert_eq!(backoff_delay(0, false), Duration::ZERO);
    assert_eq!(backoff_delay(1, false), Duration::from_secs(1));
    assert_eq!(backoff_delay(2, false), Duration::from_secs(2));
    assert_eq!(backoff_delay(5, false), Duration::from_secs(16));
    assert_eq!(backoff_delay(6, false), Duration::from_secs(30));
    assert_eq!(backoff_delay(60, false), Duration::from_secs(30));
    assert_eq!(backoff_delay(0, true), PASSIVE_GRACE);
    assert_eq!(backoff_delay(6, true), Duration::from_secs(30));
}

#[test]
fn dial_state_resets_on_beacon_and_reports_reconnecting() {
    let now = Instant::now();
    let mut d = DialState::default();
    assert!(d.ready(now));
    d.in_flight = true;
    assert!(!d.ready(now));
    assert_eq!(
        derive_connection_state(None, Some(&d), now),
        PeerConnectionState::Connecting
    );
    d.on_failure(now, false);
    d.on_failure(now, false);
    assert!(!d.ready(now + Duration::from_millis(1_500)));
    assert!(d.ready(now + Duration::from_secs(2)));
    d.reset();
    assert!(d.ready(now));
    assert_eq!(
        derive_connection_state(None, Some(&d), now),
        PeerConnectionState::Offline
    );
    d.on_lost(now, true);
    assert!(!d.ready(now + Duration::from_secs(1)));
    assert_eq!(
        derive_connection_state(None, Some(&d), now),
        PeerConnectionState::Reconnecting
    );
    assert_eq!(
        derive_connection_state(None, Some(&d), now + Duration::from_secs(31)),
        PeerConnectionState::Offline
    );
}

#[test]
fn live_state_follows_rtt_and_eligibility() {
    let now = Instant::now();
    let facts = |has_rtt, kvm_eligible| {
        Some(LiveLinkFacts {
            has_rtt,
            kvm_eligible,
        })
    };
    assert_eq!(
        derive_connection_state(facts(false, false), None, now),
        PeerConnectionState::Connecting
    );
    assert_eq!(
        derive_connection_state(facts(true, true), None, now),
        PeerConnectionState::Live
    );
    assert_eq!(
        derive_connection_state(facts(true, false), None, now),
        PeerConnectionState::Degraded
    );
    assert_eq!(duration_to_rtt_ms(Duration::from_micros(800)), 0);
    assert_eq!(duration_to_rtt_ms(Duration::from_micros(12_900)), 12);
}

#[test]
fn defer_passive_waits_without_marking_reconnecting() {
    let now = Instant::now();
    let mut d = DialState {
        in_flight: true,
        ..Default::default()
    };
    d.defer_passive(now);
    assert!(!d.ready(now + Duration::from_secs(1)));
    assert!(d.ready(now + PASSIVE_GRACE));
    assert_eq!(
        derive_connection_state(None, Some(&d), now),
        PeerConnectionState::Offline
    );
}
