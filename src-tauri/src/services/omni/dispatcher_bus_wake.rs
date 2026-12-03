use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use chrono::Utc;

use crate::contracts::{AgentAttentionKind, OmniPaneSnapshot, PaneStatus};
use crate::services::omni::agent_bus::MAX_AUTONOMOUS_HOPS;
use crate::services::pty_service::PtyManager;

use super::dispatcher::{
    compute_paste_submit_delay, OmniDispatcher, OmniHostBridge, HUMAN_ACTIVE_MUTEX_MS,
};

const DEFERRED_WAKE_POLL_INTERVAL: Duration = Duration::from_millis(80);

pub(super) struct WakeTarget {
    pub(super) pane_id: String,
    pub(super) pty_id: String,
    pub(super) message: String,
}

pub(super) struct WakePlan {
    pub(super) immediate: Vec<WakeTarget>,
    pub(super) deferred: Vec<WakeTarget>,
    pub(super) current_hops: u32,
}

fn is_pane_wakeable_idle(pane: &OmniPaneSnapshot) -> bool {
    match pane.status {
        PaneStatus::Idle | PaneStatus::Waiting => true,
        PaneStatus::Attention => {
            matches!(
                pane.attention_kind,
                None | Some(AgentAttentionKind::Generic)
            )
        }
        PaneStatus::Running | PaneStatus::Exited => false,
    }
}

pub(super) fn format_wake_payload(sender_label: &str, kind_label: &str) -> String {
    let clean_sender: String = sender_label.chars().filter(|c| !c.is_control()).collect();
    let clean_kind: String = kind_label.chars().filter(|c| !c.is_control()).collect();
    let notice = format!(
        "[Aiter Omni] New {clean_kind} message from {clean_sender}: call omni_agent_inbox to read."
    );
    format!("\x1b[200~{notice}\x1b[201~")
}

fn write_wake_payload(
    pty_manager: &Arc<dyn PtyManager>,
    pty_id: &str,
    payload: &str,
    submit_delay: Duration,
) -> bool {
    if pty_manager.write(pty_id, payload.as_bytes()).is_err() {
        return false;
    }
    let delay = compute_paste_submit_delay(submit_delay, payload.len(), true);
    if !delay.is_zero() {
        thread::sleep(delay);
    }
    pty_manager.write(pty_id, b"\r").is_ok()
}

impl OmniDispatcher {
    pub(super) fn prepare_wake_candidates(
        &self,
        host: &dyn OmniHostBridge,
        hop_window: &str,
        from_pane_id: &str,
        targets: &[(String, OmniPaneSnapshot)],
        message_ids: &[String],
    ) -> Result<WakePlan, String> {
        let now_ms = Utc::now().timestamp_millis();
        let mut immediate = Vec::new();
        let mut deferred = Vec::new();
        for ((_, pane), msg_id) in targets.iter().zip(message_ids.iter()) {
            let Some(pty_id) = pane.pty_id.as_deref().filter(|id| !id.trim().is_empty()) else {
                continue;
            };
            if pane.is_prod_locked
                || self
                    .mirror
                    .is_human_active_in_pane(&pane.pane_id, now_ms, HUMAN_ACTIVE_MUTEX_MS)
                || self.bus.has_active_inbox_waiter(&pane.pane_id)
            {
                continue;
            }
            let target = WakeTarget {
                pane_id: pane.pane_id.clone(),
                pty_id: pty_id.to_string(),
                message: msg_id.clone(),
            };
            if is_pane_wakeable_idle(pane) {
                immediate.push(target);
            } else if pane.status == PaneStatus::Running {
                deferred.push(target);
            }
        }

        let latest_human = self.mirror.latest_window_human_input_ms(hop_window);
        let mut current_hops = self.bus.check_or_reset_hops(hop_window, latest_human);
        if immediate.is_empty() && deferred.is_empty() {
            return Ok(WakePlan {
                immediate,
                deferred,
                current_hops,
            });
        }
        if current_hops >= MAX_AUTONOMOUS_HOPS {
            self.request_hop_continue_confirmation(
                host,
                hop_window,
                Some(from_pane_id),
                current_hops,
            )?;
            self.bus.reset_hops(hop_window, latest_human);
            current_hops = 0;
        }
        Ok(WakePlan {
            immediate,
            deferred,
            current_hops,
        })
    }

    pub(super) fn deliver_wake_notices(
        &self,
        hop_window: &str,
        payload: &str,
        candidates: Vec<WakeTarget>,
        current_hops: u32,
    ) -> (Vec<String>, u32) {
        if candidates.is_empty() {
            return (Vec::new(), current_hops);
        }
        let mut woken = Vec::new();
        for target in candidates {
            if self.mirror.is_human_active_in_pane(
                &target.pane_id,
                Utc::now().timestamp_millis(),
                HUMAN_ACTIVE_MUTEX_MS,
            ) || self.bus.has_active_inbox_waiter(&target.pane_id)
            {
                continue;
            }
            let still_ready = self
                .find_pane_snapshot(&target.pane_id)
                .is_some_and(|(_, fresh)| {
                    !fresh.is_prod_locked
                        && is_pane_wakeable_idle(&fresh)
                        && fresh.pty_id.as_deref() == Some(target.pty_id.as_str())
                });
            if !still_ready {
                continue;
            }
            if write_wake_payload(
                &self.pty_manager,
                &target.pty_id,
                payload,
                self.submit_delay,
            ) {
                self.bus.cancel_deferred_wake(&target.pane_id, None);
                woken.push(target.pane_id);
            }
        }
        let hop_count = if woken.is_empty() {
            current_hops
        } else {
            self.bus.record_wake_hop(hop_window)
        };
        (woken, hop_count)
    }

    pub(super) fn spawn_deferred_wake_watchers(
        &self,
        hop_window: &str,
        payload: &str,
        targets: Vec<WakeTarget>,
    ) -> Vec<String> {
        if targets.is_empty() || self.deferred_wake_timeout.is_zero() {
            return Vec::new();
        }
        let mut pending = Vec::with_capacity(targets.len());
        for target in targets {
            let token = self.bus.register_deferred_wake(&target.pane_id);
            let pane_id = target.pane_id.clone();
            let pty_id = target.pty_id;
            let message_id = target.message;
            let mirror = Arc::clone(&self.mirror);
            let pty_manager = Arc::clone(&self.pty_manager);
            let ssh_service = Arc::clone(&self.ssh_service);
            let bus = Arc::clone(&self.bus);
            let stop = Arc::clone(&self.stop);
            let submit_delay = self.submit_delay;
            let timeout = self.deferred_wake_timeout;
            let window = hop_window.to_string();
            let wake_payload = payload.to_string();
            let spawned = thread::Builder::new()
                .name("aiter-omni-wake".to_string())
                .spawn(move || {
                    let deadline = Instant::now() + timeout;
                    while !stop.load(Ordering::Acquire) {
                        if !bus.is_deferred_wake_current(&pane_id, token) {
                            return;
                        }
                        if !bus.is_message_unseen(&pane_id, &message_id)
                            || bus.has_active_inbox_waiter(&pane_id)
                            || mirror.is_human_active_in_pane(
                                &pane_id,
                                Utc::now().timestamp_millis(),
                                HUMAN_ACTIVE_MUTEX_MS,
                            )
                        {
                            bus.cancel_deferred_wake(&pane_id, Some(token));
                            return;
                        }
                        let snap = mirror.build_workspace_snapshot(
                            pty_manager.as_ref(),
                            Some(ssh_service.as_ref()),
                            Some(&window),
                            false,
                        );
                        let Some(fresh) = snap
                            .windows
                            .iter()
                            .flat_map(|w| w.panes.iter())
                            .find(|p| p.pane_id == pane_id)
                        else {
                            bus.cancel_deferred_wake(&pane_id, Some(token));
                            return;
                        };
                        if fresh.is_prod_locked
                            || fresh.pty_id.as_deref() != Some(pty_id.as_str())
                            || fresh.status == PaneStatus::Exited
                        {
                            bus.cancel_deferred_wake(&pane_id, Some(token));
                            return;
                        }
                        if is_pane_wakeable_idle(fresh) {
                            let latest_human = mirror.latest_window_human_input_ms(&window);
                            if bus.check_or_reset_hops(&window, latest_human) < MAX_AUTONOMOUS_HOPS
                                && bus.is_message_unseen(&pane_id, &message_id)
                                && !bus.has_active_inbox_waiter(&pane_id)
                                && write_wake_payload(
                                    &pty_manager,
                                    &pty_id,
                                    &wake_payload,
                                    submit_delay,
                                )
                            {
                                bus.record_wake_hop(&window);
                            }
                            bus.cancel_deferred_wake(&pane_id, Some(token));
                            return;
                        }
                        let now = Instant::now();
                        if now >= deadline {
                            break;
                        }
                        thread::sleep(
                            deadline
                                .saturating_duration_since(now)
                                .min(DEFERRED_WAKE_POLL_INTERVAL),
                        );
                    }
                    bus.cancel_deferred_wake(&pane_id, Some(token));
                });
            if spawned.is_ok() {
                pending.push(target.pane_id);
            } else {
                self.bus.cancel_deferred_wake(&target.pane_id, Some(token));
            }
        }
        pending
    }
}
