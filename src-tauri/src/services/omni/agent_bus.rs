use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use chrono::Utc;
use uuid::Uuid;

use crate::contracts::{
    OmniAgentInboxResult, OmniAgentMessage, OmniAgentMessageKind, OmniAgentProfile, OmniBoardTask,
    OmniBoardTaskStatus, OmniFileLease, OmniFileLeaseConflict, OmniFileLeaseResult,
    OmniSharedContextEntry,
};

pub const MAX_AUTONOMOUS_HOPS: u32 = 6;
pub const DEFAULT_LEASE_TTL_SECS: u64 = 300;
const MIN_LEASE_TTL_SECS: u64 = 15;
const MAX_LEASE_TTL_SECS: u64 = 3_600;
const MAX_MESSAGES_PER_PANE: usize = 200;
const WAIT_SLICE: Duration = Duration::from_millis(50);

#[derive(Default)]
struct HopTracker {
    hop_count: u32,
    last_reset_human_ms: i64,
}

#[derive(Default)]
pub(super) struct BusState {
    profiles: HashMap<String, OmniAgentProfile>,
    inboxes: HashMap<String, Vec<OmniAgentMessage>>,
    seen_by_inbox: HashSet<String>,
    active_inbox_waiters: HashMap<String, usize>,
    deferred_wake_tokens: HashMap<String, u64>,
    boards: HashMap<String, Vec<OmniBoardTask>>,
    leases: HashMap<String, Vec<OmniFileLease>>,
    pub(super) shared_context: HashMap<String, Vec<OmniSharedContextEntry>>,
    hops: HashMap<String, HopTracker>,
}

#[derive(Default)]
pub struct OmniAgentBus {
    pub(super) state: Mutex<BusState>,
    notify: Condvar,
}

pub use super::agent_bus_glob::globs_overlap;
use super::agent_bus_glob::normalize_glob_segments;

fn prune_expired_leases(state: &mut BusState, window_label: &str, now_ms: i64) {
    if let Some(list) = state.leases.get_mut(window_label) {
        list.retain(|lease| lease.expires_at_ms > now_ms);
        if list.is_empty() {
            state.leases.remove(window_label);
        }
    }
}

fn reply_matches(
    msg: &OmniAgentMessage,
    sent_ids: &[String],
    recipients: &[String],
    after_ms: i64,
) -> bool {
    if msg.read_at_ms.is_some() {
        return false;
    }
    if let Some(reply_to) = msg
        .in_reply_to
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
    {
        return sent_ids.iter().any(|id| id == reply_to);
    }
    msg.kind == OmniAgentMessageKind::Reply
        && recipients.contains(&msg.from_pane_id)
        && msg.created_at_ms >= after_ms
}

impl OmniAgentBus {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register_agent(
        &self,
        pane_id: &str,
        window_label: &str,
        role: String,
        capabilities: Vec<String>,
        summary: Option<String>,
    ) -> OmniAgentProfile {
        let profile = OmniAgentProfile {
            pane_id: pane_id.to_string(),
            window_label: window_label.to_string(),
            role,
            capabilities,
            summary,
            registered_at_ms: Utc::now().timestamp_millis(),
        };
        if let Ok(mut guard) = self.state.lock() {
            guard.profiles.insert(pane_id.to_string(), profile.clone());
        }
        profile
    }

    #[must_use]
    pub fn get_profile(&self, pane_id: &str) -> Option<OmniAgentProfile> {
        self.state.lock().ok()?.profiles.get(pane_id).cloned()
    }

    #[must_use]
    pub fn find_panes_by_role(
        &self,
        role: &str,
        window_filter: Option<&str>,
    ) -> Vec<OmniAgentProfile> {
        let Ok(guard) = self.state.lock() else {
            return Vec::new();
        };
        let target = role.trim().to_ascii_lowercase();
        let mut matched: Vec<OmniAgentProfile> = guard
            .profiles
            .values()
            .filter(|p| p.role.to_ascii_lowercase() == target)
            .filter(|p| window_filter.is_none_or(|w| p.window_label == w))
            .cloned()
            .collect();
        matched.sort_by_key(|a| a.registered_at_ms);
        matched
    }

    #[must_use]
    pub fn list_profiles(&self, window_filter: Option<&str>) -> Vec<OmniAgentProfile> {
        let Ok(guard) = self.state.lock() else {
            return Vec::new();
        };
        let mut list: Vec<OmniAgentProfile> = guard
            .profiles
            .values()
            .filter(|p| window_filter.is_none_or(|w| p.window_label == w))
            .cloned()
            .collect();
        list.sort_by(|a, b| a.pane_id.cmp(&b.pane_id));
        list
    }

    pub fn post_messages(&self, messages: Vec<OmniAgentMessage>) {
        if messages.is_empty() {
            return;
        }
        if let Ok(mut guard) = self.state.lock() {
            let mut dropped_ids = Vec::new();
            for msg in messages {
                let queue = guard.inboxes.entry(msg.to_pane_id.clone()).or_default();
                queue.push(msg);
                if queue.len() > MAX_MESSAGES_PER_PANE {
                    let drop_count = queue.len() - MAX_MESSAGES_PER_PANE;
                    dropped_ids.extend(queue.drain(..drop_count).map(|m| m.id));
                }
            }
            for id in dropped_ids {
                guard.seen_by_inbox.remove(&id);
            }
            self.notify.notify_all();
        }
    }

    pub fn notify_waiters(&self) {
        self.notify.notify_all();
    }

    #[must_use]
    pub fn read_inbox(
        &self,
        pane_id: &str,
        unread_only: bool,
        ack_ids: &[String],
        wait_timeout: Duration,
        abort: (&AtomicBool, &AtomicBool),
    ) -> OmniAgentInboxResult {
        let (stop, cancel) = abort;
        let Ok(mut guard) = self.state.lock() else {
            return OmniAgentInboxResult::default();
        };
        if !ack_ids.is_empty() {
            let now_ms = Utc::now().timestamp_millis();
            if let Some(queue) = guard.inboxes.get_mut(pane_id) {
                for msg in queue.iter_mut() {
                    if ack_ids.contains(&msg.id) && msg.read_at_ms.is_none() {
                        msg.read_at_ms = Some(now_ms);
                    }
                }
            }
        }

        let deadline = Instant::now() + wait_timeout;
        loop {
            let matched = guard.inboxes.get(pane_id).map_or_default(|q| {
                q.iter()
                    .filter(|m| !unread_only || m.read_at_ms.is_none())
                    .cloned()
                    .collect::<Vec<_>>()
            });

            let now = Instant::now();
            if !matched.is_empty()
                || wait_timeout.is_zero()
                || now >= deadline
                || stop.load(Ordering::Acquire)
                || cancel.load(Ordering::Acquire)
            {
                for msg in &matched {
                    guard.seen_by_inbox.insert(msg.id.clone());
                }
                let unread_count = guard
                    .inboxes
                    .get(pane_id)
                    .map_or(0, |q| q.iter().filter(|m| m.read_at_ms.is_none()).count());
                return OmniAgentInboxResult {
                    pane_id: pane_id.to_string(),
                    unread_count,
                    timed_out: !wait_timeout.is_zero() && matched.is_empty(),
                    messages: matched,
                };
            }

            let slice = deadline.saturating_duration_since(now).min(WAIT_SLICE);
            *guard
                .active_inbox_waiters
                .entry(pane_id.to_string())
                .or_insert(0) += 1;
            let Ok((mut next_guard, _)) = self.notify.wait_timeout(guard, slice) else {
                return OmniAgentInboxResult::default();
            };
            if let Some(count) = next_guard.active_inbox_waiters.get_mut(pane_id) {
                *count = count.saturating_sub(1);
                if *count == 0 {
                    next_guard.active_inbox_waiters.remove(pane_id);
                }
            }
            guard = next_guard;
        }
    }

    #[must_use]
    pub fn has_active_inbox_waiter(&self, pane_id: &str) -> bool {
        self.state
            .lock()
            .ok()
            .and_then(|g| g.active_inbox_waiters.get(pane_id).copied())
            .is_some_and(|count| count > 0)
    }

    #[must_use]
    pub fn is_message_unseen(&self, pane_id: &str, message_id: &str) -> bool {
        let Ok(guard) = self.state.lock() else {
            return false;
        };
        if guard.seen_by_inbox.contains(message_id) {
            return false;
        }
        guard
            .inboxes
            .get(pane_id)
            .and_then(|q| q.iter().find(|m| m.id == message_id))
            .is_some_and(|m| m.read_at_ms.is_none())
    }

    pub fn register_deferred_wake(&self, pane_id: &str) -> u64 {
        let Ok(mut guard) = self.state.lock() else {
            return 0;
        };
        let entry = guard
            .deferred_wake_tokens
            .entry(pane_id.to_string())
            .or_insert(0);
        *entry = entry.saturating_add(1);
        *entry
    }

    #[must_use]
    pub fn is_deferred_wake_current(&self, pane_id: &str, token: u64) -> bool {
        self.state
            .lock()
            .ok()
            .and_then(|g| g.deferred_wake_tokens.get(pane_id).copied())
            .is_some_and(|cur| cur == token)
    }

    pub fn cancel_deferred_wake(&self, pane_id: &str, only_if_token: Option<u64>) {
        let Ok(mut guard) = self.state.lock() else {
            return;
        };
        if let Some(token) = only_if_token {
            if guard.deferred_wake_tokens.get(pane_id).copied() == Some(token) {
                guard.deferred_wake_tokens.remove(pane_id);
            }
        } else {
            let entry = guard
                .deferred_wake_tokens
                .entry(pane_id.to_string())
                .or_insert(0);
            *entry = entry.saturating_add(1);
        }
    }

    #[must_use]
    pub fn wait_for_reply(
        &self,
        caller_pane_id: &str,
        sent_ids: &[String],
        recipients: &[String],
        after_ms: i64,
        timeout: Duration,
        abort: (&AtomicBool, &AtomicBool),
    ) -> Option<OmniAgentMessage> {
        let (stop, cancel) = abort;
        let Ok(mut guard) = self.state.lock() else {
            return None;
        };
        let deadline = Instant::now() + timeout;
        loop {
            if let Some(queue) = guard.inboxes.get_mut(caller_pane_id) {
                if let Some(msg) = queue
                    .iter_mut()
                    .find(|m| reply_matches(m, sent_ids, recipients, after_ms))
                {
                    msg.read_at_ms = Some(Utc::now().timestamp_millis());
                    return Some(msg.clone());
                }
            }

            let now = Instant::now();
            if timeout.is_zero()
                || now >= deadline
                || stop.load(Ordering::Acquire)
                || cancel.load(Ordering::Acquire)
            {
                return None;
            }
            let slice = deadline.saturating_duration_since(now).min(WAIT_SLICE);
            let Ok((next_guard, _)) = self.notify.wait_timeout(guard, slice) else {
                return None;
            };
            guard = next_guard;
        }
    }

    #[must_use]
    pub fn check_or_reset_hops(&self, window_label: &str, latest_human_ms: Option<i64>) -> u32 {
        let Ok(mut guard) = self.state.lock() else {
            return 0;
        };
        let tracker = guard.hops.entry(window_label.to_string()).or_default();
        if let Some(human_ms) = latest_human_ms {
            if human_ms > tracker.last_reset_human_ms {
                tracker.hop_count = 0;
                tracker.last_reset_human_ms = human_ms;
            }
        }
        tracker.hop_count
    }

    pub fn record_wake_hop(&self, window_label: &str) -> u32 {
        let Ok(mut guard) = self.state.lock() else {
            return 0;
        };
        let tracker = guard.hops.entry(window_label.to_string()).or_default();
        tracker.hop_count = tracker.hop_count.saturating_add(1);
        tracker.hop_count
    }

    pub fn reset_hops(&self, window_label: &str, latest_human_ms: Option<i64>) {
        if let Ok(mut guard) = self.state.lock() {
            let tracker = guard.hops.entry(window_label.to_string()).or_default();
            tracker.hop_count = 0;
            if let Some(human_ms) = latest_human_ms {
                tracker.last_reset_human_ms = tracker.last_reset_human_ms.max(human_ms);
            }
        }
    }

    #[must_use]
    pub fn list_tasks(
        &self,
        window_label: &str,
        status_filter: Option<OmniBoardTaskStatus>,
    ) -> Vec<OmniBoardTask> {
        let Ok(guard) = self.state.lock() else {
            return Vec::new();
        };
        guard.boards.get(window_label).map_or_default(|list| {
            list.iter()
                .filter(|t| status_filter.is_none_or(|s| t.status == s))
                .cloned()
                .collect()
        })
    }

    pub fn post_task(
        &self,
        window_label: &str,
        title: String,
        description: Option<String>,
        created_by_pane_id: String,
    ) -> OmniBoardTask {
        let now_ms = Utc::now().timestamp_millis();
        let task = OmniBoardTask {
            id: format!("task-{}", &Uuid::new_v4().simple().to_string()[..8]),
            window_label: window_label.to_string(),
            title,
            description,
            status: OmniBoardTaskStatus::Todo,
            created_by_pane_id,
            assignee_pane_id: None,
            assignee_role: None,
            result_summary: None,
            changed_files: Vec::new(),
            version: 1,
            created_at_ms: now_ms,
            updated_at_ms: now_ms,
        };
        if let Ok(mut guard) = self.state.lock() {
            const MAX_TASKS_PER_WINDOW: usize = 200;
            let tasks = guard.boards.entry(window_label.to_string()).or_default();
            tasks.push(task.clone());
            while tasks.len() > MAX_TASKS_PER_WINDOW {
                if let Some(pos) = tasks.iter().position(|t| {
                    matches!(
                        t.status,
                        OmniBoardTaskStatus::Done | OmniBoardTaskStatus::Cancelled
                    )
                }) {
                    tasks.remove(pos);
                } else {
                    tasks.remove(0);
                }
            }
        }
        task
    }

    pub fn claim_task(
        &self,
        window_label: &str,
        task_id: &str,
        caller_pane_id: &str,
        caller_role: Option<String>,
    ) -> Result<OmniBoardTask, String> {
        let mut guard = self
            .state
            .lock()
            .map_err(|_| "INTERNAL_ERROR: Agent bus lock poisoned".to_string())?;
        let tasks = guard
            .boards
            .get_mut(window_label)
            .ok_or_else(|| format!("TASK_NOT_FOUND: Task `{task_id}` not found"))?;
        let task = tasks
            .iter_mut()
            .find(|t| t.id == task_id)
            .ok_or_else(|| format!("TASK_NOT_FOUND: Task `{task_id}` not found"))?;

        if matches!(
            task.status,
            OmniBoardTaskStatus::Done
                | OmniBoardTaskStatus::Cancelled
                | OmniBoardTaskStatus::Review
        ) {
            return Err(format!(
                "TASK_CONFLICT: Task `{task_id}` is already {:?}",
                task.status
            ));
        }
        let owned_by_caller = caller_pane_id != "external"
            && task.assignee_pane_id.as_deref() == Some(caller_pane_id);
        if task.status != OmniBoardTaskStatus::Todo && !owned_by_caller {
            return Err(format!(
                "TASK_CONFLICT: Task `{task_id}` is already {:?} by `{}`",
                task.status,
                task.assignee_pane_id.as_deref().unwrap_or("unknown")
            ));
        }
        if task.status == OmniBoardTaskStatus::Todo {
            task.status = OmniBoardTaskStatus::Claimed;
            task.assignee_pane_id = Some(caller_pane_id.to_string());
            task.assignee_role = caller_role;
            task.version = task.version.saturating_add(1);
            task.updated_at_ms = Utc::now().timestamp_millis();
        }
        Ok(task.clone())
    }

    pub fn update_task(
        &self,
        window_label: &str,
        task_id: &str,
        status: Option<OmniBoardTaskStatus>,
        result_summary: Option<String>,
        changed_files: Option<Vec<String>>,
        expected_version: u64,
    ) -> Result<OmniBoardTask, String> {
        let mut guard = self
            .state
            .lock()
            .map_err(|_| "INTERNAL_ERROR: Agent bus lock poisoned".to_string())?;
        let tasks = guard
            .boards
            .get_mut(window_label)
            .ok_or_else(|| format!("TASK_NOT_FOUND: Task `{task_id}` not found"))?;
        let task = tasks
            .iter_mut()
            .find(|t| t.id == task_id)
            .ok_or_else(|| format!("TASK_NOT_FOUND: Task `{task_id}` not found"))?;

        if task.version != expected_version {
            return Err(format!(
                "TASK_CONFLICT: Task `{task_id}` version is {}, expected {expected_version}",
                task.version
            ));
        }
        if let Some(next_status) = status {
            match next_status {
                OmniBoardTaskStatus::Claimed => {
                    return Err("INVALID_INPUT: Use claim to assign a task".to_string())
                }
                OmniBoardTaskStatus::Todo => {
                    task.assignee_pane_id = None;
                    task.assignee_role = None;
                }
                _ => {}
            }
            task.status = next_status;
        }
        if let Some(summary) = result_summary {
            task.result_summary = Some(summary);
        }
        if let Some(files) = changed_files {
            task.changed_files = files;
        }
        task.version = task.version.saturating_add(1);
        task.updated_at_ms = Utc::now().timestamp_millis();
        Ok(task.clone())
    }

    pub fn acquire_lease(
        &self,
        window_label: &str,
        pane_id: &str,
        role: Option<String>,
        globs: Vec<String>,
        ttl_secs: u64,
    ) -> Result<OmniFileLeaseResult, String> {
        let clean_globs: Vec<String> = globs
            .into_iter()
            .map(|g| g.trim().to_string())
            .filter(|g| !g.is_empty() && !normalize_glob_segments(g).is_empty())
            .collect();
        if clean_globs.is_empty() {
            return Err(
                "INVALID_INPUT: `globs` must contain at least one path or glob".to_string(),
            );
        }

        let mut guard = self
            .state
            .lock()
            .map_err(|_| "INTERNAL_ERROR: Agent bus lock poisoned".to_string())?;
        let now_ms = Utc::now().timestamp_millis();
        prune_expired_leases(&mut guard, window_label, now_ms);

        let mut conflicts = Vec::new();
        if let Some(active) = guard.leases.get(window_label) {
            for lease in active.iter().filter(|l| l.pane_id != pane_id) {
                for req_glob in &clean_globs {
                    for held_glob in &lease.globs {
                        if globs_overlap(req_glob, held_glob) {
                            conflicts.push(OmniFileLeaseConflict {
                                requested_glob: req_glob.clone(),
                                held_glob: held_glob.clone(),
                                holder_pane_id: lease.pane_id.clone(),
                                holder_role: lease.role.clone(),
                                lease_id: lease.id.clone(),
                                expires_at_ms: lease.expires_at_ms,
                            });
                        }
                    }
                }
            }
        }

        if !conflicts.is_empty() {
            let active_list = guard.leases.get(window_label).cloned().unwrap_or_default();
            return Ok(OmniFileLeaseResult {
                window_label: window_label.to_string(),
                action: "acquire".to_string(),
                acquired: false,
                lease: None,
                leases: active_list,
                conflicts,
            });
        }

        let clamped_ttl = ttl_secs.clamp(MIN_LEASE_TTL_SECS, MAX_LEASE_TTL_SECS);
        let ttl_ms = i64::try_from(clamped_ttl.saturating_mul(1_000)).unwrap_or(300_000);
        let lease = OmniFileLease {
            id: format!("lease-{}", &Uuid::new_v4().simple().to_string()[..8]),
            window_label: window_label.to_string(),
            pane_id: pane_id.to_string(),
            role,
            globs: clean_globs,
            acquired_at_ms: now_ms,
            expires_at_ms: now_ms.saturating_add(ttl_ms),
        };
        let list = guard.leases.entry(window_label.to_string()).or_default();
        for existing in list.iter_mut().filter(|l| l.pane_id == pane_id) {
            existing.globs.retain(|held| !lease.globs.contains(held));
        }
        list.retain(|existing| existing.pane_id != pane_id || !existing.globs.is_empty());
        list.push(lease.clone());
        let snapshot = list.clone();
        Ok(OmniFileLeaseResult {
            window_label: window_label.to_string(),
            action: "acquire".to_string(),
            acquired: true,
            lease: Some(lease),
            leases: snapshot,
            conflicts: Vec::new(),
        })
    }

    pub fn release_lease(
        &self,
        window_label: &str,
        pane_id: &str,
        lease_id: Option<&str>,
        globs: &[String],
    ) -> Result<OmniFileLeaseResult, String> {
        let mut guard = self
            .state
            .lock()
            .map_err(|_| "INTERNAL_ERROR: Agent bus lock poisoned".to_string())?;
        let now_ms = Utc::now().timestamp_millis();
        prune_expired_leases(&mut guard, window_label, now_ms);

        let release_all_for_pane = lease_id.is_none() && globs.is_empty();
        if let Some(list) = guard.leases.get_mut(window_label) {
            for lease in list.iter_mut().filter(|lease| lease.pane_id == pane_id) {
                if release_all_for_pane || lease_id.is_some_and(|id| lease.id == id) {
                    lease.globs.clear();
                } else {
                    lease
                        .globs
                        .retain(|held| !globs.iter().any(|g| globs_overlap(g, held)));
                }
            }
            list.retain(|lease| lease.pane_id != pane_id || !lease.globs.is_empty());
        }
        let active_list = guard.leases.get(window_label).cloned().unwrap_or_default();
        Ok(OmniFileLeaseResult {
            window_label: window_label.to_string(),
            action: "release".to_string(),
            acquired: false,
            lease: None,
            leases: active_list,
            conflicts: Vec::new(),
        })
    }

    #[must_use]
    pub fn list_leases(&self, window_label: &str) -> Vec<OmniFileLease> {
        let Ok(mut guard) = self.state.lock() else {
            return Vec::new();
        };
        let now_ms = Utc::now().timestamp_millis();
        prune_expired_leases(&mut guard, window_label, now_ms);
        guard.leases.get(window_label).cloned().unwrap_or_default()
    }

    #[must_use]
    pub fn list_pane_lease_globs(&self, pane_id: &str) -> Vec<String> {
        let Ok(mut guard) = self.state.lock() else {
            return Vec::new();
        };
        let now_ms = Utc::now().timestamp_millis();
        let keys: Vec<String> = guard.leases.keys().cloned().collect();
        for key in keys {
            prune_expired_leases(&mut guard, &key, now_ms);
        }
        let mut seen = std::collections::HashSet::new();
        guard
            .leases
            .values()
            .flat_map(|list| list.iter())
            .filter(|lease| lease.pane_id == pane_id)
            .flat_map(|lease| lease.globs.iter())
            .filter(|g| seen.insert((*g).clone()))
            .cloned()
            .collect()
    }

    pub fn remove_pane(&self, pane_id: &str) {
        if let Ok(mut guard) = self.state.lock() {
            guard.profiles.remove(pane_id);
            for task in guard.boards.values_mut().flatten() {
                if task.status == OmniBoardTaskStatus::Claimed
                    && task.assignee_pane_id.as_deref() == Some(pane_id)
                {
                    task.status = OmniBoardTaskStatus::Todo;
                    task.assignee_pane_id = None;
                    task.assignee_role = None;
                    task.version = task.version.saturating_add(1);
                    task.updated_at_ms = Utc::now().timestamp_millis();
                }
            }
            if let Some(removed) = guard.inboxes.remove(pane_id) {
                for msg in removed {
                    guard.seen_by_inbox.remove(&msg.id);
                }
            }
            guard.active_inbox_waiters.remove(pane_id);
            guard.deferred_wake_tokens.remove(pane_id);
            for list in guard.leases.values_mut() {
                list.retain(|lease| lease.pane_id != pane_id);
            }
            guard.leases.retain(|_, list| !list.is_empty());
        }
    }

    pub fn remove_window(&self, window_label: &str) {
        if let Ok(mut guard) = self.state.lock() {
            let pane_ids: Vec<String> = guard
                .profiles
                .values()
                .filter(|p| p.window_label == window_label)
                .map(|p| p.pane_id.clone())
                .collect();
            for pid in &pane_ids {
                guard.profiles.remove(pid);
                guard.active_inbox_waiters.remove(pid);
                guard.deferred_wake_tokens.remove(pid);
            }
            let mut dropped_ids = Vec::new();
            guard.inboxes.retain(|pid, msgs| {
                if pane_ids.contains(pid) {
                    dropped_ids.extend(msgs.iter().map(|m| m.id.clone()));
                    return false;
                }
                msgs.retain(|m| {
                    let keep = m.window_label != window_label;
                    if !keep {
                        dropped_ids.push(m.id.clone());
                    }
                    keep
                });
                !msgs.is_empty()
            });
            for id in dropped_ids {
                guard.seen_by_inbox.remove(&id);
            }
            guard.boards.remove(window_label);
            guard.leases.remove(window_label);
            guard.shared_context.remove(window_label);
            guard.hops.remove(window_label);
        }
    }
}
