use chrono::Utc;

use crate::contracts::{OmniSharedContextEntry, OmniSharedContextResult};

use super::agent_bus::{BusState, OmniAgentBus};

pub const MAX_SHARED_KEYS_PER_WINDOW: usize = 64;
pub const MAX_SHARED_KEY_LEN: usize = 128;
pub const MAX_SHARED_VALUE_BYTES: usize = 16 * 1024;
pub const MAX_SHARED_WINDOW_BYTES: usize = 256 * 1024;
pub const MAX_SHARED_TTL_SECS: u64 = 86_400;

fn validate_shared_key(raw: &str) -> Result<String, String> {
    let key = raw.trim();
    if key.is_empty() {
        return Err("INVALID_INPUT: `key` is required".to_string());
    }
    if key.chars().count() > MAX_SHARED_KEY_LEN {
        return Err(format!(
            "INVALID_INPUT: `key` exceeds {MAX_SHARED_KEY_LEN} characters"
        ));
    }
    if key.chars().any(char::is_control) {
        return Err("INVALID_INPUT: `key` cannot contain control characters".to_string());
    }
    Ok(key.to_string())
}

fn prune_expired_context(state: &mut BusState, window_label: &str, now_ms: i64) {
    if let Some(entries) = state.shared_context.get_mut(window_label) {
        entries.retain(|entry| entry.expires_at_ms.is_none_or(|exp| exp > now_ms));
        if entries.is_empty() {
            state.shared_context.remove(window_label);
        }
    }
}

impl OmniAgentBus {
    pub fn shared_context_set(
        &self,
        window_label: &str,
        key: &str,
        value: String,
        pane_id: &str,
        role: Option<String>,
        ttl_secs: Option<u64>,
    ) -> Result<OmniSharedContextResult, String> {
        let clean_key = validate_shared_key(key)?;
        if value.len() > MAX_SHARED_VALUE_BYTES {
            return Err(format!(
                "INVALID_INPUT: `value` exceeds {MAX_SHARED_VALUE_BYTES} bytes"
            ));
        }

        let mut guard = self
            .state
            .lock()
            .map_err(|_| "INTERNAL_ERROR: Agent bus lock poisoned".to_string())?;
        let now_ms = Utc::now().timestamp_millis();
        prune_expired_context(&mut guard, window_label, now_ms);

        let list = guard
            .shared_context
            .entry(window_label.to_string())
            .or_default();
        let existing_idx = list.iter().position(|e| e.key == clean_key);
        if existing_idx.is_none() && list.len() >= MAX_SHARED_KEYS_PER_WINDOW {
            return Err(format!(
                "LIMIT_EXCEEDED: Shared context in window `{window_label}` reached {MAX_SHARED_KEYS_PER_WINDOW} keys"
            ));
        }

        let other_bytes: usize = list
            .iter()
            .enumerate()
            .filter(|(idx, _)| existing_idx != Some(*idx))
            .map(|(_, entry)| entry.key.len().saturating_add(entry.value.len()))
            .sum();
        let next_bytes = other_bytes
            .saturating_add(clean_key.len())
            .saturating_add(value.len());
        if next_bytes > MAX_SHARED_WINDOW_BYTES {
            return Err(format!(
                "LIMIT_EXCEEDED: Shared context in window `{window_label}` exceeds {MAX_SHARED_WINDOW_BYTES} bytes"
            ));
        }

        let expires_at_ms = ttl_secs.map(|secs| {
            let clamped = secs.clamp(1, MAX_SHARED_TTL_SECS);
            let delta_ms = i64::try_from(clamped)
                .unwrap_or(i64::MAX / 1_000)
                .saturating_mul(1_000);
            now_ms.saturating_add(delta_ms)
        });
        let entry = OmniSharedContextEntry {
            key: clean_key,
            value,
            updated_by_pane_id: pane_id.to_string(),
            updated_by_role: role,
            updated_at_ms: now_ms,
            expires_at_ms,
        };
        if let Some(idx) = existing_idx {
            list[idx] = entry.clone();
        } else {
            list.push(entry.clone());
            list.sort_by(|a, b| a.key.cmp(&b.key));
        }

        Ok(OmniSharedContextResult {
            window_label: window_label.to_string(),
            action: "set".to_string(),
            entry: Some(entry),
            entries: Vec::new(),
            deleted: false,
        })
    }

    pub fn shared_context_get(
        &self,
        window_label: &str,
        key: &str,
    ) -> Result<OmniSharedContextResult, String> {
        let clean_key = validate_shared_key(key)?;
        let mut guard = self
            .state
            .lock()
            .map_err(|_| "INTERNAL_ERROR: Agent bus lock poisoned".to_string())?;
        let now_ms = Utc::now().timestamp_millis();
        prune_expired_context(&mut guard, window_label, now_ms);

        let entry = guard
            .shared_context
            .get(window_label)
            .and_then(|list| list.iter().find(|e| e.key == clean_key))
            .cloned();
        Ok(OmniSharedContextResult {
            window_label: window_label.to_string(),
            action: "get".to_string(),
            entry,
            entries: Vec::new(),
            deleted: false,
        })
    }

    pub fn shared_context_list(
        &self,
        window_label: &str,
        prefix: Option<&str>,
    ) -> Result<OmniSharedContextResult, String> {
        let mut guard = self
            .state
            .lock()
            .map_err(|_| "INTERNAL_ERROR: Agent bus lock poisoned".to_string())?;
        let now_ms = Utc::now().timestamp_millis();
        prune_expired_context(&mut guard, window_label, now_ms);

        let clean_prefix = prefix.map(str::trim).filter(|s| !s.is_empty());
        let mut entries: Vec<OmniSharedContextEntry> = guard
            .shared_context
            .get(window_label)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|e| clean_prefix.is_none_or(|p| e.key.starts_with(p)))
            .collect();
        entries.sort_by(|a, b| a.key.cmp(&b.key));
        Ok(OmniSharedContextResult {
            window_label: window_label.to_string(),
            action: "list".to_string(),
            entry: None,
            entries,
            deleted: false,
        })
    }

    pub fn shared_context_delete(
        &self,
        window_label: &str,
        key: &str,
    ) -> Result<OmniSharedContextResult, String> {
        let clean_key = validate_shared_key(key)?;
        let mut guard = self
            .state
            .lock()
            .map_err(|_| "INTERNAL_ERROR: Agent bus lock poisoned".to_string())?;
        let now_ms = Utc::now().timestamp_millis();
        prune_expired_context(&mut guard, window_label, now_ms);

        let mut deleted = false;
        if let Some(list) = guard.shared_context.get_mut(window_label) {
            let before = list.len();
            list.retain(|e| e.key != clean_key);
            deleted = list.len() < before;
            if list.is_empty() {
                guard.shared_context.remove(window_label);
            }
        }
        Ok(OmniSharedContextResult {
            window_label: window_label.to_string(),
            action: "delete".to_string(),
            entry: None,
            entries: Vec::new(),
            deleted,
        })
    }
}
