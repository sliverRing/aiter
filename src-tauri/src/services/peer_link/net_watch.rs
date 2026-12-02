//! Sleep/wake and network-change detection without platform FFI (keeps `aiter_lib` unsafe-free).
//!
//! * Wake: a 1s polling thread compares wall-clock and monotonic elapsed time. Monotonic clocks
//!   stop while the machine sleeps on macOS/Linux; on platforms where they keep running the
//!   thread simply observes an oversized tick. Either way a >5s anomaly means "just woke up".
//! * Network change: every 2s the set of local interface addresses is compared.

use std::collections::BTreeSet;
use std::net::IpAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use if_addrs::get_if_addrs;

const TICK: Duration = Duration::from_secs(1);
const JUMP_THRESHOLD: Duration = Duration::from_secs(5);
const ADDR_CHECK_EVERY_TICKS: u32 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum NetEvent {
    Wake,
    NetworkChanged,
}

/// `wall` is `None` when the wall clock went backwards.
pub(crate) fn clock_jumped(wall: Option<Duration>, mono: Duration, tick: Duration) -> bool {
    let limit = tick + JUMP_THRESHOLD;
    let Some(wall) = wall else {
        return true;
    };
    wall > limit || mono > limit || wall.abs_diff(mono) > JUMP_THRESHOLD
}

/// Sorted, de-duplicated non-loopback addresses (IPv6 link-local excluded: it churns per boot).
pub(crate) fn interface_fingerprint() -> BTreeSet<IpAddr> {
    let Ok(ifaces) = get_if_addrs() else {
        return BTreeSet::new();
    };
    ifaces
        .into_iter()
        .filter(super::discovery::is_usable_interface)
        .map(|i| i.ip())
        .filter(|ip| match ip {
            IpAddr::V4(v4) => !v4.is_unspecified(),
            IpAddr::V6(v6) => !v6.is_unspecified() && (v6.segments()[0] & 0xffc0) != 0xfe80,
        })
        .collect()
}

/// Starts the watcher thread. It exits once `stop` is set.
pub(crate) fn spawn_net_watch<F>(stop: Arc<AtomicBool>, on_event: F)
where
    F: Fn(NetEvent) + Send + 'static,
{
    let _ = std::thread::Builder::new()
        .name("aiter-peer-netwatch".into())
        .spawn(move || {
            let mut last_mono = Instant::now();
            let mut last_wall = SystemTime::now();
            let mut last_addrs = interface_fingerprint();
            let mut ticks: u32 = 0;
            while !stop.load(Ordering::Relaxed) {
                std::thread::sleep(TICK);
                if stop.load(Ordering::Relaxed) {
                    break;
                }
                let now_mono = Instant::now();
                let now_wall = SystemTime::now();
                let mono = now_mono.saturating_duration_since(last_mono);
                let wall = now_wall.duration_since(last_wall).ok();
                last_mono = now_mono;
                last_wall = now_wall;
                let woke = clock_jumped(wall, mono, TICK);
                ticks = ticks.wrapping_add(1);
                if woke || ticks.is_multiple_of(ADDR_CHECK_EVERY_TICKS) {
                    let addrs = interface_fingerprint();
                    let changed = addrs != last_addrs;
                    last_addrs = addrs;
                    if woke {
                        on_event(NetEvent::Wake);
                    } else if changed {
                        on_event(NetEvent::NetworkChanged);
                    }
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_sleep_as_wall_clock_jump() {
        let tick = Duration::from_secs(1);
        assert!(!clock_jumped(Some(tick), tick, tick));
        assert!(!clock_jumped(
            Some(Duration::from_millis(1_300)),
            Duration::from_millis(1_250),
            tick
        ));
        // macOS/Linux: monotonic clock paused while asleep, wall clock advanced.
        assert!(clock_jumped(Some(Duration::from_secs(90)), tick, tick));
        // Monotonic clock kept running through sleep.
        assert!(clock_jumped(
            Some(Duration::from_secs(90)),
            Duration::from_secs(90),
            tick
        ));
        // Wall clock set backwards.
        assert!(clock_jumped(None, tick, tick));
    }

    #[test]
    fn fingerprint_has_no_loopback() {
        assert!(interface_fingerprint().iter().all(|ip| !ip.is_loopback()));
    }
}
